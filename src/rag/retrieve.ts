/**
 * Hybrid RAG Dual-Subquery Retrieval & E9 Recall Evaluation (WFDJ-PRD.md v2.1 §7.2).
 *
 * Two separate corpora, never mixed in one ranking:
 *   1. Assets corpus (`retrieveAssets`): `library_assets` + `owned_element_versions`
 *      with two separate `LIMIT $5` vector subqueries (`vec_text`, `vec_audio`) +
 *      multilingual `simple` lexical leg fused via Reciprocal Rank Fusion (`k = 60`).
 *   2. Knowledge corpus (`retrieveKnowledge`): `lessons` (`probation`/`proven`,
 *      ≤ 8 × 300 chars), `playbooks` (≤ 6,000-token budget), and direct `genre_cards`
 *      lookup by genre/lane (never ANN-only).
 *   3. E9 Eval harness (`evaluateE9Recall`): evaluates recall@8 against `tests/rag/e9.jsonl`
 *      (gate ≥ 0.70).
 */

import { readFile } from 'node:fs/promises';
import type pg from 'pg';
import { z } from 'zod';
import {
  resolveCompatibleCamelots,
  type LessonStatus,
  type Queryable,
} from '../shared/index.js';
import {
  GEMINI_QUERY_TASK_PREFIX,
  type GeminiClient,
} from '../worker/clients/gemini.js';
import {
  CANONICAL_EMBEDDING_MODEL_CODE,
  formatVectorLiteral,
} from './embed.js';

export const RRF_K = 60;
export const HNSW_EF_SEARCH_DEFAULT = 100;
export const DEFAULT_RAG_K = 40;
export const DEFAULT_KNOWLEDGE_K = 12;
export const LESSON_MAX_COUNT = 8;
export const LESSON_MAX_CHARS = 300;
export const PLAYBOOK_MAX_TOKENS = 6_000;
export const E9_RECALL_GATE = 0.7;

export type AssetSourceTable = 'library_assets' | 'owned_element_versions';
export type TargetLane = 'L1' | 'L2' | 'L3' | 'L4' | 'other';

export const LANE_TO_GENRE_SLUG: Readonly<Record<TargetLane, string>> = {
  L1: 'bass-house',
  L2: 'dubstep-riddim',
  L3: 'dubstep-riddim',
  L4: 'tech-house',
  other: 'open-format-bass',
};

/**
 * Exact §7.2 Assets hybrid SQL query:
 * - $1: query vector (`vector(1536)` literal string)
 * - $2: websearch text (brief)
 * - $3: gear (1 | 2)
 * - $4: allowed Camelot codes (`text[]` or `NULL` for any)
 * - $5: K (candidate pool limit per leg & final RRF limit, default 40)
 * - $6: audio leg toggle (`boolean`, corresponds to `RAG_AUDIO_LEG`)
 * - $7: embedding model code (default `'gemini-embedding-2-1536'`)
 *
 * Requires `SET LOCAL hnsw.ef_search = 100; SET LOCAL hnsw.iterative_scan = relaxed_order;`
 * inside the surrounding transaction (`retrieveAssets` executes both automatically).
 */
export const ASSETS_HYBRID_SQL = `
WITH eligible AS (
  SELECT 'library_assets'::text AS source_table, la.id
  FROM library_assets la
  LEFT JOIN songs s ON s.id = la.song_id
  WHERE la.active
    AND la.audio_ready
    AND (s.id IS NULL OR (s.progression_status IN ('in_library','created_from') AND s.deleted_at IS NULL AND COALESCE((s.metadata->>'do_not_use')::boolean, false) = false))
    AND ($3 = 1 OR la.commercial_track = 'commercial_clear')
    AND ($4::text[] IS NULL
         OR la.kind IN ('drum','fx')
         OR (la.camelot IS NOT NULL AND COALESCE(s.key_confidence, 1.0) >= 0.15 AND la.camelot = ANY($4)))
  UNION ALL
  SELECT 'owned_element_versions'::text AS source_table, oev.id
  FROM owned_element_versions oev
  JOIN owned_elements oe ON oe.id = oev.owned_element_id
  WHERE oev.commercial_track = 'commercial_clear'
    AND oev.originality_attested_by IS NOT NULL
    AND (oev.midi_uri IS NOT NULL OR $4::text[] IS NULL OR oe.camelot = ANY($4))
),
vec_text AS (
  SELECT source_table, source_id, ROW_NUMBER() OVER (ORDER BY dist) AS rnk FROM (
    SELECT DISTINCT ON (r.source_table, r.source_id) r.source_table, r.source_id, e.embedding <=> $1::vector AS dist
    FROM embeddings e
    JOIN embedding_registry r ON r.id = e.registry_id
    JOIN eligible el ON el.source_table = r.source_table AND el.id = r.source_id
    WHERE r.modality = 'text' AND r.status = 'ready'
      AND r.model_id = (SELECT id FROM embedding_models WHERE code = $7)
    ORDER BY r.source_table, r.source_id, e.embedding <=> $1::vector
  ) t ORDER BY dist LIMIT $5
),
vec_audio AS (
  SELECT source_table, source_id, ROW_NUMBER() OVER (ORDER BY dist) AS rnk FROM (
    SELECT DISTINCT ON (r.source_table, r.source_id) r.source_table, r.source_id, e.embedding <=> $1::vector AS dist
    FROM embeddings e
    JOIN embedding_registry r ON r.id = e.registry_id
    JOIN eligible el ON el.source_table = r.source_table AND el.id = r.source_id
    WHERE $6::boolean
      AND r.modality = 'audio' AND r.status = 'ready'
      AND r.model_id = (SELECT id FROM embedding_models WHERE code = $7)
    ORDER BY r.source_table, r.source_id, e.embedding <=> $1::vector
  ) a ORDER BY dist LIMIT $5
),
lex AS (
  SELECT source_table, source_id, ROW_NUMBER() OVER (ORDER BY score DESC) AS rnk FROM (
    SELECT DISTINCT ON (d.source_table, d.source_id) d.source_table, d.source_id,
           ts_rank_cd(d.search_tsv_simple, q) AS score
    FROM retrieval_documents d
    JOIN eligible el ON el.source_table = d.source_table AND el.id = d.source_id,
         websearch_to_tsquery('simple', $2) q
    WHERE d.search_tsv_simple @@ q
    ORDER BY d.source_table, d.source_id, ts_rank_cd(d.search_tsv_simple, q) DESC
  ) l ORDER BY score DESC LIMIT $5
)
SELECT u.source_table,
       u.source_id AS id,
       COALESCE(1.0/(60+vt.rnk),0) + COALESCE(1.0/(60+va.rnk),0) + COALESCE(1.0/(60+lx.rnk),0) AS rrf,
       vt.rnk AS text_rnk,
       va.rnk AS audio_rnk,
       lx.rnk AS lex_rnk
FROM (
  SELECT source_table, source_id FROM vec_text
  UNION SELECT source_table, source_id FROM vec_audio
  UNION SELECT source_table, source_id FROM lex
) u
LEFT JOIN vec_text  vt ON vt.source_table = u.source_table AND vt.source_id = u.source_id
LEFT JOIN vec_audio va ON va.source_table = u.source_table AND va.source_id = u.source_id
LEFT JOIN lex       lx ON lx.source_table = u.source_table AND lx.source_id = u.source_id
ORDER BY rrf DESC
LIMIT $5`;

/**
 * Companion Knowledge corpus SQL — lessons (`probation`/`proven`, scoped to genre or global).
 * - $1: query vector literal
 * - $2: websearch text
 * - $3: genre_id (`uuid` or `NULL`)
 * - $4: K (default 12)
 * - $5: embedding model code
 */
export const KNOWLEDGE_LESSONS_HYBRID_SQL = `
WITH eligible_lessons AS (
  SELECT l.id, l.statement, l.scope, l.scope_genre_id, l.status, l.confidence, l.search_tsv
  FROM lessons l
  WHERE l.status IN ('probation', 'proven')
    AND l.deleted_at IS NULL
    AND (l.scope_genre_id IS NULL OR l.scope_genre_id = $3::uuid)
),
vec_text AS (
  SELECT source_id, ROW_NUMBER() OVER (ORDER BY dist) AS rnk FROM (
    SELECT DISTINCT ON (r.source_id) r.source_id, e.embedding <=> $1::vector AS dist
    FROM embeddings e
    JOIN embedding_registry r ON r.id = e.registry_id
    JOIN eligible_lessons el ON el.id = r.source_id
    WHERE r.source_table = 'lessons'
      AND r.modality = 'text'
      AND r.status = 'ready'
      AND r.model_id = (SELECT id FROM embedding_models WHERE code = $5)
    ORDER BY r.source_id, e.embedding <=> $1::vector
  ) t ORDER BY dist LIMIT $4
),
lex AS (
  SELECT id AS source_id, ROW_NUMBER() OVER (ORDER BY score DESC) AS rnk FROM (
    SELECT el.id, ts_rank_cd(el.search_tsv, q) AS score
    FROM eligible_lessons el,
         websearch_to_tsquery('english', $2) q
    WHERE el.search_tsv @@ q
    ORDER BY score DESC
    LIMIT $4
  ) l
),
fused AS (
  SELECT u.source_id AS id,
         COALESCE(1.0/(60+vt.rnk),0) + COALESCE(1.0/(60+lx.rnk),0) AS rrf
  FROM (
    SELECT source_id FROM vec_text
    UNION SELECT source_id FROM lex
  ) u
  LEFT JOIN vec_text vt ON vt.source_id = u.source_id
  LEFT JOIN lex      lx ON lx.source_id = u.source_id
)
SELECT el.id,
       el.statement,
       el.scope,
       el.scope_genre_id,
       el.status,
       el.confidence,
       COALESCE(f.rrf, 0) AS rrf
FROM eligible_lessons el
LEFT JOIN fused f ON f.id = el.id
ORDER BY COALESCE(f.rrf, 0) DESC, el.status DESC, el.confidence DESC
LIMIT 8`;

/**
 * Companion Knowledge corpus SQL — playbooks (`active = true`, chunked via `retrieval_documents`).
 * - $1: query vector literal
 * - $2: websearch text
 * - $3: K (default 12)
 * - $4: embedding model code
 */
export const KNOWLEDGE_PLAYBOOKS_HYBRID_SQL = `
WITH active_playbooks AS (
  SELECT p.id, p.code, p.title
  FROM playbooks p
  WHERE p.active = true
),
vec_text AS (
  SELECT r.source_id, r.chunk_index, ROW_NUMBER() OVER (ORDER BY e.embedding <=> $1::vector) AS rnk
  FROM embeddings e
  JOIN embedding_registry r ON r.id = e.registry_id
  JOIN active_playbooks ap ON ap.id = r.source_id
  WHERE r.source_table = 'playbooks'
    AND r.modality = 'text'
    AND r.status = 'ready'
    AND r.model_id = (SELECT id FROM embedding_models WHERE code = $4)
  ORDER BY e.embedding <=> $1::vector
  LIMIT $3
),
lex AS (
  SELECT d.source_id, d.chunk_index, ROW_NUMBER() OVER (ORDER BY ts_rank_cd(d.search_tsv, q) DESC) AS rnk
  FROM retrieval_documents d
  JOIN active_playbooks ap ON ap.id = d.source_id,
       websearch_to_tsquery('english', $2) q
  WHERE d.source_table = 'playbooks'
    AND d.search_tsv @@ q
  ORDER BY ts_rank_cd(d.search_tsv, q) DESC
  LIMIT $3
)
SELECT ap.id AS playbook_id,
       ap.code,
       ap.title,
       d.chunk_index,
       COALESCE(d.title, ap.title) AS chunk_title,
       d.body,
       COALESCE(1.0/(60+vt.rnk),0) + COALESCE(1.0/(60+lx.rnk),0) AS rrf
FROM (
  SELECT source_id, chunk_index FROM vec_text
  UNION SELECT source_id, chunk_index FROM lex
) u
JOIN active_playbooks ap ON ap.id = u.source_id
JOIN retrieval_documents d
  ON d.source_table = 'playbooks'
 AND d.source_id = u.source_id
 AND d.chunk_index = u.chunk_index
LEFT JOIN vec_text vt ON vt.source_id = u.source_id AND vt.chunk_index = u.chunk_index
LEFT JOIN lex      lx ON lx.source_id = u.source_id AND lx.chunk_index = u.chunk_index
ORDER BY rrf DESC
LIMIT $3`;

/**
 * Direct `genre_cards` lookup by genre ID or slug (never solely via ANN).
 */
export const GENRE_CARD_DIRECT_SQL = `
SELECT gc.id,
       gc.genre_id,
       g.slug AS genre_slug,
       g.name AS genre_name,
       gc.version,
       gc.tempo_bpm_min,
       gc.tempo_bpm_max,
       gc.tempo_bpm_typical,
       gc.typical_keys,
       gc.template_rpp,
       gc.reference_uri,
       gc.structure_notes,
       gc.chord_habits,
       gc.drum_patterns,
       gc.vocal_style,
       gc.mix_targets,
       gc.hook_placement,
       gc.confidence,
       gc.sample_size,
       gc.source
FROM genre_cards gc
JOIN genres g ON g.id = gc.genre_id
WHERE g.deleted_at IS NULL
  AND (($1::uuid IS NOT NULL AND gc.genre_id = $1::uuid)
    OR ($1::uuid IS NULL AND $2::text IS NOT NULL AND g.slug = $2::text))
ORDER BY gc.version DESC
LIMIT 1`;

/** Reciprocal Rank Fusion over ranked id lists (k = 60). */
export function rrfFuse(
  rankedLists: readonly (readonly string[])[],
  k: number = RRF_K,
): Map<string, number> {
  const scores = new Map<string, number>();
  for (const list of rankedLists) {
    list.forEach((id, index) => {
      const add = 1 / (k + index + 1);
      scores.set(id, (scores.get(id) ?? 0) + add);
    });
  }
  return scores;
}

/** Conservative token estimator (4 chars/token) for context budgets. */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.ceil(text.length / 4);
}

/** Helper to check if a Queryable is a pg.Pool supporting `connect()`. */
function isPool(client: Queryable): client is pg.Pool {
  return typeof (client as Partial<pg.Pool>).connect === 'function';
}

/**
 * Executes a query callback with `SET LOCAL hnsw.ef_search` and
 * `SET LOCAL hnsw.iterative_scan = relaxed_order` scoped to a transaction when
 * given a `pg.Pool`, or directly on a `PoolClient` / stub `Queryable`.
 */
async function runWithHnswSettings<T>(
  client: Queryable,
  efSearch: number,
  fn: (q: Queryable) => Promise<T>,
): Promise<T> {
  const safeEf = Math.max(1, Math.min(1000, Math.floor(efSearch)));
  const setEfSql = `SET LOCAL hnsw.ef_search = ${safeEf}`;
  const setIterSql = `SET LOCAL hnsw.iterative_scan = relaxed_order`;

  if (isPool(client)) {
    const conn = await client.connect();
    try {
      await conn.query('BEGIN');
      await conn.query(setEfSql);
      await conn.query(setIterSql);
      const res = await fn(conn);
      await conn.query('COMMIT');
      return res;
    } catch (err) {
      try {
        await conn.query('ROLLBACK');
      } catch {
        // Ignore rollback failures on broken connections.
      }
      throw err;
    } finally {
      conn.release();
    }
  }

  await client.query(setEfSql);
  await client.query(setIterSql);
  return fn(client);
}

export interface RetrieveAssetsParams {
  brief: string;
  queryVector?: readonly number[];
  gemini?: GeminiClient;
  gear: 1 | 2;
  /** Explicit Camelot allowlist (`null` = any key). Takes precedence over `targetCamelot`. */
  allowedCamelots?: readonly string[] | null;
  /** Optional target Camelot code expanded via `resolveCompatibleCamelots`. */
  targetCamelot?: string | null;
  maxPitchShiftSt?: number;
  /** Candidate pool K per leg & RRF output cap (default 40). */
  k?: number;
  /** Enables the cross-modal `vec_audio` leg (default `true`; mirrors `RAG_AUDIO_LEG`). */
  ragAudioLeg?: boolean;
  /** HNSW `ef_search` (default 100). */
  efSearch?: number;
  /** Embedding model code filter (default `'gemini-embedding-2-1536'`). */
  modelCode?: string;
}

export interface AssetRetrievalHit {
  sourceTable: AssetSourceTable;
  id: string;
  rrf: number;
  textRank: number | null;
  audioRank: number | null;
  lexRank: number | null;
}

/**
 * Runs the §7.2 Hybrid RAG Assets retrieval query.
 * Embeds the brief OUTSIDE any Postgres transaction when `queryVector` is not pre-supplied.
 */
export async function retrieveAssets(
  client: Queryable,
  params: RetrieveAssetsParams,
): Promise<AssetRetrievalHit[]> {
  let vec: readonly number[];
  if (params.queryVector && params.queryVector.length > 0) {
    vec = params.queryVector;
  } else if (params.gemini) {
    vec = await params.gemini.embedText(params.brief, GEMINI_QUERY_TASK_PREFIX);
  } else {
    throw new Error('retrieveAssets requires either queryVector or gemini client');
  }

  let allowedCamelots: string[] | null = null;
  if (params.allowedCamelots !== undefined) {
    allowedCamelots = params.allowedCamelots ? [...params.allowedCamelots] : null;
  } else if (params.targetCamelot) {
    allowedCamelots = resolveCompatibleCamelots(
      params.targetCamelot,
      params.maxPitchShiftSt ?? 2,
    );
  }

  const k = Math.max(1, Math.floor(params.k ?? DEFAULT_RAG_K));
  const ragAudioLeg = params.ragAudioLeg ?? true;
  const efSearch = params.efSearch ?? HNSW_EF_SEARCH_DEFAULT;
  const modelCode = params.modelCode ?? CANONICAL_EMBEDDING_MODEL_CODE;
  const vectorLiteral = formatVectorLiteral(vec);

  const rows = await runWithHnswSettings(client, efSearch, async (q) => {
    const res = await q.query<{
      source_table: AssetSourceTable;
      id: string;
      rrf: number | string;
      text_rnk: number | string | null;
      audio_rnk: number | string | null;
      lex_rnk: number | string | null;
    }>(ASSETS_HYBRID_SQL, [
      vectorLiteral,
      params.brief,
      params.gear,
      allowedCamelots,
      k,
      ragAudioLeg,
      modelCode,
    ]);
    return res.rows;
  });

  return rows.map((row) => ({
    sourceTable: row.source_table,
    id: row.id,
    rrf: Number(row.rrf) || 0,
    textRank: row.text_rnk !== null && row.text_rnk !== undefined ? Number(row.text_rnk) : null,
    audioRank:
      row.audio_rnk !== null && row.audio_rnk !== undefined ? Number(row.audio_rnk) : null,
    lexRank: row.lex_rnk !== null && row.lex_rnk !== undefined ? Number(row.lex_rnk) : null,
  }));
}

export interface RetrieveKnowledgeParams {
  brief: string;
  queryVector?: readonly number[];
  gemini?: GeminiClient;
  genreId?: string | null;
  genreSlug?: string | null;
  lane?: TargetLane | null;
  k?: number;
  playbookTokenBudget?: number;
  efSearch?: number;
  modelCode?: string;
}

export interface RetrievedLesson {
  id: string;
  statement: string;
  scope: string | null;
  scopeGenreId: string | null;
  status: Extract<LessonStatus, 'probation' | 'proven'>;
  confidence: number;
  rrf: number;
}

export interface RetrievedPlaybookChunk {
  playbookId: string;
  code: string;
  title: string;
  chunkIndex: number;
  chunkTitle: string;
  body: string;
  estimatedTokens: number;
  rrf: number;
}

export interface RetrievedGenreCard {
  id: string;
  genreId: string;
  genreSlug: string;
  genreName: string;
  version: number;
  tempoBpmMin: number | null;
  tempoBpmMax: number | null;
  tempoBpmTypical: number | null;
  typicalKeys: string[];
  templateRpp: string | null;
  referenceUri: string | null;
  structureNotes: string | null;
  chordHabits: Record<string, unknown>;
  drumPatterns: Record<string, unknown>;
  vocalStyle: string | null;
  mixTargets: Record<string, unknown>;
  hookPlacement: string | null;
  confidence: number;
  sampleSize: number;
  source: string;
}

export interface RetrieveKnowledgeResult {
  lessons: RetrievedLesson[];
  playbooks: RetrievedPlaybookChunk[];
  playbookCodes: string[];
  playbookTokensEstimate: number;
  genreCard: RetrievedGenreCard | null;
}

function truncateLessonStatement(statement: string): string {
  const clean = statement.trim();
  if (clean.length <= LESSON_MAX_CHARS) return clean;
  return `${clean.slice(0, LESSON_MAX_CHARS - 1).trimEnd()}…`;
}

/**
 * Runs the §7.2 companion Knowledge corpus retrieval:
 * 1. Direct `genre_cards` lookup by `genreId` or `genreSlug`/`lane`.
 * 2. Hybrid `lessons` (`probation`/`proven`, global or matching `genreId`, ≤ 8 × 300 chars).
 * 3. Hybrid `playbooks` chunks capped strictly to the 6,000-token budget.
 */
export async function retrieveKnowledge(
  client: Queryable,
  params: RetrieveKnowledgeParams,
): Promise<RetrieveKnowledgeResult> {
  let vec: readonly number[];
  if (params.queryVector && params.queryVector.length > 0) {
    vec = params.queryVector;
  } else if (params.gemini) {
    vec = await params.gemini.embedText(params.brief, GEMINI_QUERY_TASK_PREFIX);
  } else {
    throw new Error('retrieveKnowledge requires either queryVector or gemini client');
  }

  const k = Math.max(1, Math.floor(params.k ?? DEFAULT_KNOWLEDGE_K));
  const playbookBudget = Math.max(256, Math.floor(params.playbookTokenBudget ?? PLAYBOOK_MAX_TOKENS));
  const efSearch = params.efSearch ?? HNSW_EF_SEARCH_DEFAULT;
  const modelCode = params.modelCode ?? CANONICAL_EMBEDDING_MODEL_CODE;
  const vectorLiteral = formatVectorLiteral(vec);

  const resolvedSlug =
    params.genreSlug ?? (params.lane ? LANE_TO_GENRE_SLUG[params.lane] : 'open-format-bass');

  // 1. Direct genre_card lookup first so we have canonical `genre_id` for lesson scoping.
  const gcRes = await client.query<{
    id: string;
    genre_id: string;
    genre_slug: string;
    genre_name: string;
    version: number;
    tempo_bpm_min: number | string | null;
    tempo_bpm_max: number | string | null;
    tempo_bpm_typical: number | string | null;
    typical_keys: string[] | null;
    template_rpp: string | null;
    reference_uri: string | null;
    structure_notes: string | null;
    chord_habits: Record<string, unknown> | null;
    drum_patterns: Record<string, unknown> | null;
    vocal_style: string | null;
    mix_targets: Record<string, unknown> | null;
    hook_placement: string | null;
    confidence: number | string;
    sample_size: number;
    source: string;
  }>(GENRE_CARD_DIRECT_SQL, [params.genreId ?? null, resolvedSlug]);

  const gcRow = gcRes.rows[0];
  const genreCard: RetrievedGenreCard | null = gcRow
    ? {
        id: gcRow.id,
        genreId: gcRow.genre_id,
        genreSlug: gcRow.genre_slug,
        genreName: gcRow.genre_name,
        version: Number(gcRow.version) || 1,
        tempoBpmMin: gcRow.tempo_bpm_min !== null ? Number(gcRow.tempo_bpm_min) : null,
        tempoBpmMax: gcRow.tempo_bpm_max !== null ? Number(gcRow.tempo_bpm_max) : null,
        tempoBpmTypical:
          gcRow.tempo_bpm_typical !== null ? Number(gcRow.tempo_bpm_typical) : null,
        typicalKeys: Array.isArray(gcRow.typical_keys) ? gcRow.typical_keys : [],
        templateRpp: gcRow.template_rpp ?? null,
        referenceUri: gcRow.reference_uri ?? null,
        structureNotes: gcRow.structure_notes ?? null,
        chordHabits: gcRow.chord_habits ?? {},
        drumPatterns: gcRow.drum_patterns ?? {},
        vocalStyle: gcRow.vocal_style ?? null,
        mixTargets: gcRow.mix_targets ?? {},
        hookPlacement: gcRow.hook_placement ?? null,
        confidence: Number(gcRow.confidence) || 0,
        sampleSize: Number(gcRow.sample_size) || 0,
        source: gcRow.source,
      }
    : null;

  const effectiveGenreId = params.genreId ?? genreCard?.genreId ?? null;

  // 2 & 3. Hybrid lessons + playbooks under HNSW settings.
  const { lessonRows, playbookRows } = await runWithHnswSettings(client, efSearch, async (q) => {
    const lRes = await q.query<{
      id: string;
      statement: string;
      scope: string | null;
      scope_genre_id: string | null;
      status: Extract<LessonStatus, 'probation' | 'proven'>;
      confidence: number | string;
      rrf: number | string;
    }>(KNOWLEDGE_LESSONS_HYBRID_SQL, [
      vectorLiteral,
      params.brief,
      effectiveGenreId,
      k,
      modelCode,
    ]);

    const pRes = await q.query<{
      playbook_id: string;
      code: string;
      title: string;
      chunk_index: number;
      chunk_title: string;
      body: string;
      rrf: number | string;
    }>(KNOWLEDGE_PLAYBOOKS_HYBRID_SQL, [vectorLiteral, params.brief, k, modelCode]);

    return { lessonRows: lRes.rows, playbookRows: pRes.rows };
  });

  // Enforce ≤ 8 lessons, each ≤ 300 chars.
  const lessons: RetrievedLesson[] = lessonRows
    .filter((r) => r.status === 'probation' || r.status === 'proven')
    .slice(0, LESSON_MAX_COUNT)
    .map((r) => ({
      id: r.id,
      statement: truncateLessonStatement(r.statement),
      scope: r.scope ?? null,
      scopeGenreId: r.scope_genre_id ?? null,
      status: r.status,
      confidence: Number(r.confidence) || 0,
      rrf: Number(r.rrf) || 0,
    }));

  // Enforce ≤ 6,000-token playbook budget.
  const playbooks: RetrievedPlaybookChunk[] = [];
  const playbookCodeSet = new Set<string>();
  let usedTokens = 0;

  for (const row of playbookRows) {
    const chunkTokens = estimateTokens(`${row.chunk_title}\n${row.body}`);
    if (usedTokens + chunkTokens > playbookBudget) {
      continue;
    }
    usedTokens += chunkTokens;
    playbookCodeSet.add(row.code);
    playbooks.push({
      playbookId: row.playbook_id,
      code: row.code,
      title: row.title,
      chunkIndex: Number(row.chunk_index) || 0,
      chunkTitle: row.chunk_title,
      body: row.body,
      estimatedTokens: chunkTokens,
      rrf: Number(row.rrf) || 0,
    });
  }

  return {
    lessons,
    playbooks,
    playbookCodes: [...playbookCodeSet],
    playbookTokensEstimate: usedTokens,
    genreCard,
  };
}

// ---------------------------------------------------------------------------
// E9 Retrieval Eval Harness (§7.2, gate recall@8 >= 0.70)
// ---------------------------------------------------------------------------

export const e9DatasetEntrySchema = z.object({
  id: z.string().min(1),
  lane: z.enum(['L1', 'L2', 'L3', 'L4', 'other']),
  brief: z.string().min(1).max(500),
  gear: z.union([z.literal(1), z.literal(2)]).default(1),
  target_bpm: z.number().min(60).max(200),
  target_camelot: z.string().regex(/^([1-9]|1[0-2])[AB]$/),
  relevant_asset_ids: z.array(z.string().min(1)).min(1),
  notes: z.string().optional(),
});

export type E9DatasetEntry = z.infer<typeof e9DatasetEntrySchema>;

export type E9RetrievalInput = Omit<E9DatasetEntry, 'relevant_asset_ids' | 'notes'>;

export type E9RetrieverFn = (
  entry: E9RetrievalInput,
) => Promise<readonly string[]> | readonly string[];

export interface E9EntryResult {
  id: string;
  lane: TargetLane;
  relevantCount: number;
  hitsInTopK: number;
  recallAtK: number;
  precisionAtK: number;
  reciprocalRank: number;
  retrievedTopK: string[];
  missedIds: string[];
}

export interface E9EvalReport {
  datasetPath: string;
  k: number;
  gate: number;
  totalBriefs: number;
  meanRecallAt8: number;
  meanPrecisionAt8: number;
  mrr: number;
  passed: boolean;
  perLaneRecall: Record<string, number>;
  entries: E9EntryResult[];
}

export interface EvaluateE9Options {
  k?: number;
  gate?: number;
}

/**
 * Evaluates a retriever function against `tests/rag/e9.jsonl` (WFDJ-PRD.md §7.2).
 * Gate: mean recall@8 >= 0.70.
 */
export async function evaluateE9Recall(
  datasetPath: string,
  retrieverFn: E9RetrieverFn,
  options: EvaluateE9Options = {},
): Promise<E9EvalReport> {
  const k = Math.max(1, Math.floor(options.k ?? 8));
  const gate = options.gate ?? E9_RECALL_GATE;

  const raw = await readFile(datasetPath, 'utf8');
  const lines = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'));

  if (lines.length === 0) {
    throw new Error(`E9 eval dataset at '${datasetPath}' is empty`);
  }

  const parsedEntries: E9DatasetEntry[] = lines.map((line, idx) => {
    let json: unknown;
    try {
      json = JSON.parse(line);
    } catch (err) {
      throw new Error(
        `Invalid JSON on line ${idx + 1} of ${datasetPath}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    return e9DatasetEntrySchema.parse(json);
  });

  const results: E9EntryResult[] = [];
  const laneSums = new Map<string, { sum: number; count: number }>();

  let recallSum = 0;
  let precisionSum = 0;
  let rrSum = 0;

  for (const entry of parsedEntries) {
    const { relevant_asset_ids: _labels, notes: _notes, ...retrievalInput } = entry;
    const rawRetrieved = await retrieverFn(retrievalInput);
    // Deduplicate while preserving rank order, then slice to top-k.
    const seen = new Set<string>();
    const topK: string[] = [];
    for (const id of rawRetrieved) {
      if (!seen.has(id)) {
        seen.add(id);
        topK.push(id);
        if (topK.length >= k) break;
      }
    }

    const relevantSet = new Set(entry.relevant_asset_ids);
    let hits = 0;
    let firstHitRank = 0;

    topK.forEach((id, idx) => {
      if (relevantSet.has(id)) {
        hits += 1;
        if (firstHitRank === 0) {
          firstHitRank = idx + 1;
        }
      }
    });

    const recallAtK = hits / relevantSet.size;
    const precisionAtK = topK.length > 0 ? hits / topK.length : 0;
    const reciprocalRank = firstHitRank > 0 ? 1 / firstHitRank : 0;
    const missedIds = [...relevantSet].filter((id) => !seen.has(id));

    recallSum += recallAtK;
    precisionSum += precisionAtK;
    rrSum += reciprocalRank;

    const laneBucket = laneSums.get(entry.lane) ?? { sum: 0, count: 0 };
    laneBucket.sum += recallAtK;
    laneBucket.count += 1;
    laneSums.set(entry.lane, laneBucket);

    results.push({
      id: entry.id,
      lane: entry.lane,
      relevantCount: relevantSet.size,
      hitsInTopK: hits,
      recallAtK,
      precisionAtK,
      reciprocalRank,
      retrievedTopK: topK,
      missedIds,
    });
  }

  const totalBriefs = results.length;
  const meanRecallAt8 = recallSum / totalBriefs;
  const meanPrecisionAt8 = precisionSum / totalBriefs;
  const mrr = rrSum / totalBriefs;

  const perLaneRecall: Record<string, number> = {};
  for (const [lane, { sum, count }] of laneSums.entries()) {
    perLaneRecall[lane] = count > 0 ? sum / count : 0;
  }

  return {
    datasetPath,
    k,
    gate,
    totalBriefs,
    meanRecallAt8,
    meanPrecisionAt8,
    mrr,
    passed: meanRecallAt8 >= gate,
    perLaneRecall,
    entries: results,
  };
}
