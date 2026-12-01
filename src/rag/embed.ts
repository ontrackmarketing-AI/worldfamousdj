/**
 * Split-TX `embed_entity` job handler (WFDJ-PRD.md §5.8, §6.5, OQ-05):
 *
 * Write order per chunk (NEVER holds a Postgres transaction open across Gemini HTTP):
 *   1. TX1: Upsert `embedding_registry` (`status='pending'`, `content_hash`).
 *      If an identical `ready` row already exists → no-op skip.
 *   2. HTTP (outside TX): Call `GeminiClient.embedText` / `embedAudio` (1,536 dims).
 *      On failure → standalone UPDATE setting `status='failed'` + error, then rethrow.
 *   3. TX2: Insert `embeddings`, mark older registry rows for `(source, modality, chunk_index)`
 *      `status='superseded'` and delete their `embeddings`/`retrieval_documents` rows,
 *      upsert new `retrieval_documents` (`registry_id`), set `status='ready'`, and advance
 *      `songs` `scored → indexed → in_library` in the same transaction once all text
 *      embeddings for the song and its active assets are `ready`.
 *
 * OQ-05 compliance: For SoundCloud songs (`external_platform = 'soundcloud'`), NEVER
 * embeds raw SoundCloud API title/artist strings — embeds only human-typed rubric text,
 * genre, BPM/Camelot, and file-tag metadata.
 */

import type pg from 'pg';
import {
  sha256Hex,
  withTransaction,
  type EmbeddingModality,
  type MediaStore,
  type MixSetup,
  type Queryable,
} from '../shared/index.js';
import type { GeminiClient } from '../worker/clients/gemini.js';
import type { WorkerJobContext, WorkerJobHandler } from '../worker/handlers/progression.js';
import { splitMarkdownIntoChunks } from './sync-playbooks.js';

export const CANONICAL_EMBEDDING_MODEL_CODE = 'gemini-embedding-2-1536';

export type EmbedSourceTable =
  | 'songs'
  | 'library_assets'
  | 'lessons'
  | 'playbooks'
  | 'genre_cards'
  | 'owned_element_versions'
  | 'generations';

export interface EmbedChunk {
  chunkIndex: number;
  title: string;
  body: string;
  metadata?: Record<string, unknown>;
}

export function formatVectorLiteral(vec: readonly number[]): string {
  return `[${vec.map((n) => (Number.isFinite(n) ? Number(n.toFixed(7)) : 0)).join(',')}]`;
}

function renderMixSetupSentence(mixSetup: MixSetup | null | undefined): string {
  if (!mixSetup || typeof mixSetup !== 'object') return '';
  const parts: string[] = [];
  if (mixSetup.entry_bar !== undefined) parts.push(`enter bar ${mixSetup.entry_bar}`);
  if (mixSetup.hpf_hz !== undefined) parts.push(`HPF ${mixSetup.hpf_hz} Hz`);
  if (mixSetup.pitch_semitones !== undefined) {
    parts.push(`pitch ${mixSetup.pitch_semitones >= 0 ? '+' : ''}${mixSetup.pitch_semitones} st`);
  }
  if (mixSetup.target_bpm !== undefined) parts.push(`target ${mixSetup.target_bpm} BPM`);
  if (mixSetup.snap) parts.push(`snap ${mixSetup.snap}`);
  if (mixSetup.notes) parts.push(mixSetup.notes);
  return parts.join(', ');
}

function scoreToWords(label: string, val: number | null): string | null {
  if (val === null || val === undefined) return null;
  const word =
    val >= 5
      ? 'elite'
      : val === 4
        ? 'strong'
        : val === 3
          ? 'solid'
          : val === 2
            ? 'weak'
            : 'poor';
  return `${label} ${word} (${val}/5)`;
}

/**
 * Loads human-typed text chunks for a polymorphic source entity, strictly obeying OQ-05.
 */
export async function buildEntityEmbedChunks(
  client: Queryable,
  sourceTable: EmbedSourceTable,
  sourceId: string,
): Promise<{ chunks: EmbedChunk[]; relatedSongId: string | null }> {
  if (sourceTable === 'songs') {
    const songRes = await client.query<{
      id: string;
      title: string | null;
      artist: string | null;
      external_platform: string | null;
      bpm: number | null;
      camelot: string | null;
      metadata: Record<string, unknown> | null;
      genre_name: string | null;
    }>(
      `SELECT s.id, s.title, s.artist, s.external_platform, s.bpm, s.camelot, s.metadata,
              g.name AS genre_name
         FROM songs s
         LEFT JOIN genres g ON g.id = s.primary_genre_id
        WHERE s.id = $1`,
      [sourceId],
    );
    const song = songRes.rows[0];
    if (!song) throw new Error(`embed_entity: song '${sourceId}' not found`);

    const fbRes = await client.query<{
      why_picked: string | null;
      hook_strength: number | null;
      dancefloor_energy: number | null;
      brand_fit: number | null;
      overall: number | null;
      reference_use: string | null;
      mix_setup: MixSetup | null;
    }>(
      `SELECT why_picked, hook_strength, dancefloor_energy, brand_fit, overall,
              reference_use, mix_setup
         FROM feedback_events
        WHERE target_type = 'song' AND target_id = $1
        ORDER BY created_at DESC
        LIMIT 4`,
      [sourceId],
    );

    // OQ-05: Never embed raw SoundCloud-returned title/artist strings; embed human-typed
    // rubric text and file-tag metadata only.
    const isSoundCloud = song.external_platform === 'soundcloud';
    const fileTags =
      song.metadata && typeof song.metadata.file_tags === 'object' && song.metadata.file_tags
        ? (song.metadata.file_tags as { title?: string; artist?: string })
        : null;

    const titleText = isSoundCloud
      ? [fileTags?.artist, fileTags?.title].filter(Boolean).join(' — ') ||
        `Library Track ${song.id.slice(0, 8)}`
      : [song.artist, song.title].filter(Boolean).join(' — ') ||
        `Library Track ${song.id.slice(0, 8)}`;

    const parts: string[] = [];
    if (!isSoundCloud && (song.artist || song.title)) {
      parts.push(`Track: ${titleText}`);
    } else if (fileTags?.artist || fileTags?.title) {
      parts.push(`File tags: ${titleText}`);
    }
    if (song.genre_name) parts.push(`Genre: ${song.genre_name}`);
    if (song.bpm) parts.push(`BPM: ${song.bpm}`);
    if (song.camelot) parts.push(`Camelot: ${song.camelot}`);

    for (const fb of fbRes.rows) {
      if (fb.why_picked) parts.push(`Why picked: ${fb.why_picked}`);
      const scoreDesc = [
        scoreToWords('hook', fb.hook_strength),
        scoreToWords('energy', fb.dancefloor_energy),
        scoreToWords('brand fit', fb.brand_fit),
        scoreToWords('overall', fb.overall),
      ].filter(Boolean);
      if (scoreDesc.length > 0) parts.push(`Rubric: ${scoreDesc.join(', ')}`);
      if (fb.reference_use) parts.push(`Intended use: ${fb.reference_use}`);
      const ms = renderMixSetupSentence(fb.mix_setup);
      if (ms) parts.push(`Mix setup: ${ms}`);
    }

    const body = parts.join('. ').trim() || `Scored library song ${song.id}`;
    return {
      chunks: [{ chunkIndex: 0, title: titleText, body, metadata: { oq05_sc_filtered: isSoundCloud } }],
      relatedSongId: song.id,
    };
  }

  if (sourceTable === 'library_assets') {
    const res = await client.query<{
      id: string;
      song_id: string | null;
      kind: string;
      label: string;
      note: string | null;
      why_picked: string | null;
      bpm: number | null;
      camelot: string | null;
      bars: number | null;
      mix_setup: MixSetup | null;
      audio_ready: boolean;
    }>(
      `SELECT id, song_id, kind, label, note, why_picked, bpm, camelot, bars, mix_setup, audio_ready
         FROM library_assets
        WHERE id = $1`,
      [sourceId],
    );
    const asset = res.rows[0];
    if (!asset) throw new Error(`embed_entity: library_asset '${sourceId}' not found`);

    const leadParts: string[] = [];
    if (asset.bpm) leadParts.push(`${asset.bpm} BPM`);
    if (asset.camelot) leadParts.push(asset.camelot);
    leadParts.push(asset.label || asset.kind);
    if (asset.bars) leadParts.push(`${asset.bars} bars`);

    const mixSentence = renderMixSetupSentence(asset.mix_setup);
    const sentences = [
      leadParts.join(' '),
      mixSentence,
      asset.note ?? '',
      asset.why_picked ? `Why picked: ${asset.why_picked}` : '',
    ].filter((s) => s.trim().length > 0);

    return {
      chunks: [
        {
          chunkIndex: 0,
          title: `${asset.kind}: ${asset.label}`.slice(0, 120),
          body: sentences.join(', '),
          metadata: { audio_ready: asset.audio_ready, kind: asset.kind },
        },
      ],
      relatedSongId: asset.song_id,
    };
  }

  if (sourceTable === 'lessons') {
    const res = await client.query<{
      id: string;
      statement: string;
      scope: string | null;
      status: string;
    }>(`SELECT id, statement, scope, status FROM lessons WHERE id = $1`, [sourceId]);
    const lesson = res.rows[0];
    if (!lesson) throw new Error(`embed_entity: lesson '${sourceId}' not found`);

    const title = lesson.scope ? `Lesson (${lesson.scope})` : 'Lesson';
    const body = `${lesson.statement}${lesson.scope ? ` [scope: ${lesson.scope}]` : ''}`;
    return {
      chunks: [{ chunkIndex: 0, title, body, metadata: { status: lesson.status } }],
      relatedSongId: null,
    };
  }

  if (sourceTable === 'playbooks') {
    const res = await client.query<{
      id: string;
      code: string;
      title: string;
      body: string;
      source_path: string | null;
    }>(`SELECT id, code, title, body, source_path FROM playbooks WHERE id = $1`, [sourceId]);
    const pb = res.rows[0];
    if (!pb) throw new Error(`embed_entity: playbook '${sourceId}' not found`);

    const mdChunks = splitMarkdownIntoChunks(pb.body, 1800);
    return {
      chunks: mdChunks.map((c, idx) => ({
        chunkIndex: idx,
        title: c.heading ? `${pb.title} — ${c.heading}` : pb.title,
        body: c.content,
        metadata: { code: pb.code, source_path: pb.source_path },
      })),
      relatedSongId: null,
    };
  }

  if (sourceTable === 'genre_cards') {
    const res = await client.query<{
      id: string;
      genre_name: string;
      slug: string;
      tempo_bpm_min: number | null;
      tempo_bpm_max: number | null;
      tempo_bpm_typical: number | null;
      structure_notes: string | null;
      vocal_style: string | null;
      hook_placement: string | null;
      template_rpp: string | null;
    }>(
      `SELECT gc.id, g.name AS genre_name, g.slug, gc.tempo_bpm_min, gc.tempo_bpm_max,
              gc.tempo_bpm_typical, gc.structure_notes, gc.vocal_style, gc.hook_placement,
              gc.template_rpp
         FROM genre_cards gc
         JOIN genres g ON g.id = gc.genre_id
        WHERE gc.id = $1`,
      [sourceId],
    );
    const gc = res.rows[0];
    if (!gc) throw new Error(`embed_entity: genre_card '${sourceId}' not found`);

    const parts = [
      `Genre card: ${gc.genre_name} (${gc.slug})`,
      gc.tempo_bpm_typical
        ? `Typical BPM: ${gc.tempo_bpm_typical}`
        : gc.tempo_bpm_min && gc.tempo_bpm_max
          ? `BPM range: ${gc.tempo_bpm_min}-${gc.tempo_bpm_max}`
          : '',
      gc.template_rpp ? `Template: ${gc.template_rpp}` : '',
      gc.structure_notes ? `Structure: ${gc.structure_notes}` : '',
      gc.vocal_style ? `Vocal style: ${gc.vocal_style}` : '',
      gc.hook_placement ? `Hook placement: ${gc.hook_placement}` : '',
    ].filter(Boolean);

    return {
      chunks: [{ chunkIndex: 0, title: `Genre Card: ${gc.genre_name}`, body: parts.join('. ') }],
      relatedSongId: null,
    };
  }

  if (sourceTable === 'owned_element_versions') {
    const res = await client.query<{
      id: string;
      version: number;
      notes: string | null;
      name: string;
      kind: string;
      bpm: number | null;
      camelot: string | null;
    }>(
      `SELECT oev.id, oev.version, oev.notes, oe.name, oe.kind, oe.bpm, oe.camelot
         FROM owned_element_versions oev
         JOIN owned_elements oe ON oe.id = oev.owned_element_id
        WHERE oev.id = $1`,
      [sourceId],
    );
    const oev = res.rows[0];
    if (!oev) throw new Error(`embed_entity: owned_element_version '${sourceId}' not found`);

    const parts = [
      `Owned ${oev.kind}: ${oev.name} v${oev.version}`,
      oev.bpm ? `${oev.bpm} BPM` : '',
      oev.camelot ?? '',
      oev.notes ?? '',
    ].filter(Boolean);

    return {
      chunks: [
        { chunkIndex: 0, title: `${oev.name} v${oev.version}`, body: parts.join(', ') },
      ],
      relatedSongId: null,
    };
  }

  // generations
  const genRes = await client.query<{
    id: string;
    bpm: number | null;
    camelot: string | null;
    bars: number | null;
    hook_text: string | null;
    caption_text: string | null;
  }>(
    `SELECT id, bpm, camelot, bars, hook_text, caption_text FROM generations WHERE id = $1`,
    [sourceId],
  );
  const gen = genRes.rows[0];
  if (!gen) throw new Error(`embed_entity: generation '${sourceId}' not found`);

  const parts = [
    gen.bpm ? `${gen.bpm} BPM` : '',
    gen.camelot ?? '',
    gen.bars ? `${gen.bars} bars` : '',
    gen.hook_text ?? '',
    gen.caption_text ?? '',
  ].filter(Boolean);

  return {
    chunks: [{ chunkIndex: 0, title: `Generation ${gen.id.slice(0, 8)}`, body: parts.join(' · ') || gen.id }],
    relatedSongId: null,
  };
}

export interface EmbedEntityDeps {
  gemini: GeminiClient;
  mediaStore?: MediaStore;
  modelCode?: string;
}

export interface EmbedEntityResult {
  source_table: EmbedSourceTable;
  source_id: string;
  modality: EmbeddingModality;
  chunks_embedded: number;
  chunks_skipped: number;
  song_advanced_to_in_library: boolean;
}

/**
 * Core split-TX embedding runner for a single `embed_entity` job.
 * Guarantees ZERO DB transaction is open while `gemini.embedText` / `embedAudio` runs.
 */
export async function runEmbedEntity(
  pool: pg.Pool,
  deps: EmbedEntityDeps,
  params: {
    sourceTable: EmbedSourceTable;
    sourceId: string;
    modality?: EmbeddingModality;
    audioUri?: string | null;
    sliceSha256?: string | null;
  },
  progress?: (note: string) => Promise<void>,
): Promise<EmbedEntityResult> {
  const modality: EmbeddingModality = params.modality ?? 'text';
  const modelCode = deps.modelCode ?? CANONICAL_EMBEDDING_MODEL_CODE;

  // Read model id & source entity text outside any open transaction.
  const modelRes = await pool.query<{ id: string; dimensions: number }>(
    `SELECT id, dimensions FROM embedding_models WHERE code = $1 LIMIT 1`,
    [modelCode],
  );
  const modelRow = modelRes.rows[0];
  if (!modelRow) {
    throw new Error(`Embedding model '${modelCode}' not found in embedding_models`);
  }

  let chunksEmbedded = 0;
  let chunksSkipped = 0;
  let songAdvancedToInLibrary = false;

  if (modality === 'audio') {
    let resolvedAudioUri = params.audioUri ?? null;
    let resolvedSliceSha = params.sliceSha256 ?? null;

    if (!resolvedAudioUri && params.sourceTable === 'library_assets') {
      const laRes = await pool.query<{ storage_uri: string | null; sha256: string | null }>(
        `SELECT la.storage_uri, mo.sha256
           FROM library_assets la
           LEFT JOIN media_objects mo ON mo.uri = la.storage_uri AND mo.deleted_at IS NULL
          WHERE la.id = $1
          LIMIT 1`,
        [params.sourceId],
      );
      resolvedAudioUri = laRes.rows[0]?.storage_uri ?? null;
      resolvedSliceSha = resolvedSliceSha ?? laRes.rows[0]?.sha256 ?? null;
    }

    if (!deps.mediaStore || !resolvedAudioUri) {
      throw new Error('Audio embed_entity requires mediaStore and audioUri');
    }
    const audioBuf = await deps.mediaStore.get(resolvedAudioUri);
    const sliceHash = resolvedSliceSha ?? sha256Hex(audioBuf);
    const contentHash = sha256Hex(`${modelCode}:audio:${sliceHash}`);

    // TX1: upsert pending or skip if already ready.
    const tx1 = await withTransaction(pool, async (client) => {
      const existing = await client.query<{ id: string; status: string }>(
        `SELECT id, status
           FROM embedding_registry
          WHERE model_id = $1 AND source_table = $2 AND source_id = $3
            AND modality = 'audio' AND chunk_index = 0 AND content_hash = $4`,
        [modelRow.id, params.sourceTable, params.sourceId, contentHash],
      );
      if (existing.rows[0]?.status === 'ready') {
        return { skipped: true as const, registryId: existing.rows[0].id };
      }

      const up = await client.query<{ id: string }>(
        `INSERT INTO embedding_registry (
           model_id, modality, source_table, source_id, chunk_index,
           content_hash, dimensions, status, metadata
         )
         VALUES ($1, 'audio', $2, $3, 0, $4, $5, 'pending', $6::jsonb)
         ON CONFLICT (model_id, source_table, source_id, modality, chunk_index, content_hash)
         DO UPDATE SET status = 'pending', error = NULL
         RETURNING id`,
        [
          modelRow.id,
          params.sourceTable,
          params.sourceId,
          contentHash,
          modelRow.dimensions,
          JSON.stringify({ audio_uri: resolvedAudioUri, slice_sha256: sliceHash }),
        ],
      );
      return { skipped: false as const, registryId: up.rows[0]!.id };
    });

    if (tx1.skipped) {
      return {
        source_table: params.sourceTable,
        source_id: params.sourceId,
        modality,
        chunks_embedded: 0,
        chunks_skipped: 1,
        song_advanced_to_in_library: false,
      };
    }

    // HTTP (STRICTLY OUTSIDE ANY DB TRANSACTION!)
    let vector: number[];
    try {
      await progress?.('calling_gemini_embed_audio');
      vector = await deps.gemini.embedAudio(audioBuf);
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      await pool.query(
        `UPDATE embedding_registry SET status = 'failed', error = $2 WHERE id = $1`,
        [tx1.registryId, errMsg.slice(0, 500)],
      );
      throw err;
    }

    // TX2: insert vector, supersede old rows, mark ready.
    await withTransaction(pool, async (client) => {
      await client.query(
        `INSERT INTO embeddings (registry_id, embedding)
         VALUES ($1, $2::vector)
         ON CONFLICT (registry_id) DO UPDATE SET embedding = EXCLUDED.embedding`,
        [tx1.registryId, formatVectorLiteral(vector)],
      );

      const oldRows = await client.query<{ id: string }>(
        `UPDATE embedding_registry
            SET status = 'superseded', superseded_by = $1
          WHERE model_id = $2 AND source_table = $3 AND source_id = $4
            AND modality = 'audio' AND chunk_index = 0
            AND id <> $1 AND status <> 'superseded'
          RETURNING id`,
        [tx1.registryId, modelRow.id, params.sourceTable, params.sourceId],
      );
      if (oldRows.rows.length > 0) {
        const oldIds = oldRows.rows.map((r) => r.id);
        await client.query(`DELETE FROM embeddings WHERE registry_id = ANY($1::uuid[])`, [oldIds]);
      }

      await client.query(
        `UPDATE embedding_registry SET status = 'ready', error = NULL WHERE id = $1`,
        [tx1.registryId],
      );
    });

    return {
      source_table: params.sourceTable,
      source_id: params.sourceId,
      modality,
      chunks_embedded: 1,
      chunks_skipped: 0,
      song_advanced_to_in_library: false,
    };
  }

  // --- Text modality ---
  const { chunks, relatedSongId } = await buildEntityEmbedChunks(
    pool,
    params.sourceTable,
    params.sourceId,
  );

  for (const chunk of chunks) {
    const contentHash = sha256Hex(`${modelCode}:${chunk.title}\n${chunk.body}`);

    // TX1: upsert pending (or skip if identical ready row already exists).
    const tx1 = await withTransaction(pool, async (client) => {
      const existing = await client.query<{ id: string; status: string }>(
        `SELECT id, status
           FROM embedding_registry
          WHERE model_id = $1 AND source_table = $2 AND source_id = $3
            AND modality = 'text' AND chunk_index = $4 AND content_hash = $5`,
        [modelRow.id, params.sourceTable, params.sourceId, chunk.chunkIndex, contentHash],
      );
      if (existing.rows[0]?.status === 'ready') {
        return { skipped: true as const, registryId: existing.rows[0].id };
      }

      const up = await client.query<{ id: string }>(
        `INSERT INTO embedding_registry (
           model_id, modality, source_table, source_id, chunk_index,
           content_hash, dimensions, status, metadata
         )
         VALUES ($1, 'text', $2, $3, $4, $5, $6, 'pending', $7::jsonb)
         ON CONFLICT (model_id, source_table, source_id, modality, chunk_index, content_hash)
         DO UPDATE SET status = 'pending', error = NULL
         RETURNING id`,
        [
          modelRow.id,
          params.sourceTable,
          params.sourceId,
          chunk.chunkIndex,
          contentHash,
          modelRow.dimensions,
          JSON.stringify(chunk.metadata ?? {}),
        ],
      );
      return { skipped: false as const, registryId: up.rows[0]!.id };
    });

    if (tx1.skipped) {
      chunksSkipped += 1;
      continue;
    }

    // HTTP (STRICTLY OUTSIDE ANY DB TRANSACTION!)
    let vector: number[];
    try {
      await progress?.(`embedding_chunk_${chunk.chunkIndex}`);
      vector = await deps.gemini.embedText(`${chunk.title}\n${chunk.body}`);
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      await pool.query(
        `UPDATE embedding_registry SET status = 'failed', error = $2 WHERE id = $1`,
        [tx1.registryId, errMsg.slice(0, 500)],
      );
      throw err;
    }

    // TX2: insert vector, supersede old chunks, upsert retrieval_documents, mark ready,
    // and advance songs scored -> indexed -> in_library if complete.
    const advanced = await withTransaction(pool, async (client) => {
      await client.query(
        `INSERT INTO embeddings (registry_id, embedding)
         VALUES ($1, $2::vector)
         ON CONFLICT (registry_id) DO UPDATE SET embedding = EXCLUDED.embedding`,
        [tx1.registryId, formatVectorLiteral(vector)],
      );

      const oldRows = await client.query<{ id: string }>(
        `UPDATE embedding_registry
            SET status = 'superseded', superseded_by = $1
          WHERE model_id = $2 AND source_table = $3 AND source_id = $4
            AND modality = 'text' AND chunk_index = $5
            AND id <> $1 AND status <> 'superseded'
          RETURNING id`,
        [tx1.registryId, modelRow.id, params.sourceTable, params.sourceId, chunk.chunkIndex],
      );
      if (oldRows.rows.length > 0) {
        const oldIds = oldRows.rows.map((r) => r.id);
        await client.query(`DELETE FROM embeddings WHERE registry_id = ANY($1::uuid[])`, [oldIds]);
        await client.query(
          `DELETE FROM retrieval_documents WHERE registry_id = ANY($1::uuid[])`,
          [oldIds],
        );
      }

      await client.query(
        `INSERT INTO retrieval_documents (
           source_table, source_id, chunk_index, title, body, registry_id, metadata
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
         ON CONFLICT (source_table, source_id, chunk_index)
         DO UPDATE SET
           title = EXCLUDED.title,
           body = EXCLUDED.body,
           registry_id = EXCLUDED.registry_id,
           metadata = EXCLUDED.metadata`,
        [
          params.sourceTable,
          params.sourceId,
          chunk.chunkIndex,
          chunk.title,
          chunk.body,
          tx1.registryId,
          JSON.stringify(chunk.metadata ?? {}),
        ],
      );

      await client.query(
        `UPDATE embedding_registry SET status = 'ready', error = NULL WHERE id = $1`,
        [tx1.registryId],
      );

      // Advance song progression_status: scored -> indexed -> in_library in same TX2 (§5.8).
      if (relatedSongId) {
        const checkRes = await client.query<{
          progression_status: string;
          song_ready: boolean;
          pending_assets: number;
        }>(
          `SELECT s.progression_status,
                  EXISTS (
                    SELECT 1 FROM embedding_registry er
                     WHERE er.source_table = 'songs'
                       AND er.source_id = s.id
                       AND er.modality = 'text'
                       AND er.status = 'ready'
                  ) AS song_ready,
                  (
                    SELECT count(*)::int
                      FROM library_assets la
                     WHERE la.song_id = s.id
                       AND la.active = true
                       AND NOT EXISTS (
                         SELECT 1 FROM embedding_registry er
                          WHERE er.source_table = 'library_assets'
                            AND er.source_id = la.id
                            AND er.modality = 'text'
                            AND er.status = 'ready'
                       )
                  ) AS pending_assets
             FROM songs s
            WHERE s.id = $1
            FOR UPDATE`,
          [relatedSongId],
        );
        const st = checkRes.rows[0];
        if (st && st.progression_status === 'scored' && st.song_ready && st.pending_assets === 0) {
          // Explicit transition scored -> indexed -> in_library inside the same transaction (§5.8).
          await client.query(
            `UPDATE songs SET progression_status = 'indexed', indexed_at = now(), updated_at = now() WHERE id = $1`,
            [relatedSongId],
          );
          await client.query(
            `UPDATE songs SET progression_status = 'in_library', updated_at = now() WHERE id = $1`,
            [relatedSongId],
          );
          return true;
        }
      }

      return false;
    });

    chunksEmbedded += 1;
    if (advanced) songAdvancedToInLibrary = true;
  }

  return {
    source_table: params.sourceTable,
    source_id: params.sourceId,
    modality,
    chunks_embedded: chunksEmbedded,
    chunks_skipped: chunksSkipped,
    song_advanced_to_in_library: songAdvancedToInLibrary,
  };
}

interface EmbedEntityPayloadLike {
  source_table?: EmbedSourceTable;
  sourceTable?: EmbedSourceTable;
  source_id?: string;
  sourceId?: string;
  modality?: EmbeddingModality;
  audio_uri?: string;
  audioUri?: string;
  storage_uri?: string;
  storageUri?: string;
  slice_sha256?: string;
  sliceSha256?: string;
  content_hash?: string;
  expected_content_hash?: string;
}

/**
 * Factory producing the worker handler for `embed_entity` jobs.
 */
export function createEmbedEntityHandler(deps: EmbedEntityDeps): WorkerJobHandler {
  return async (ctx: WorkerJobContext) => {
    const payload = ctx.job.payload as EmbedEntityPayloadLike;

    const sourceTable = payload.source_table ?? payload.sourceTable;
    const sourceId = payload.source_id ?? payload.sourceId;
    if (!sourceTable || !sourceId) {
      throw new Error('embed_entity payload requires source_table and source_id');
    }

    const res = await runEmbedEntity(
      ctx.pool,
      deps,
      {
        sourceTable,
        sourceId,
        modality: payload.modality ?? 'text',
        audioUri: payload.audio_uri ?? payload.audioUri ?? payload.storage_uri ?? payload.storageUri ?? null,
        sliceSha256:
          payload.slice_sha256 ??
          payload.sliceSha256 ??
          payload.content_hash ??
          payload.expected_content_hash ??
          null,
      },
      ctx.progress,
    );
    return { ...res };
  };
}

/**
 * Convenience handler export when callers pass `{ gemini, mediaStore }` directly.
 */
export async function embedEntityHandler(
  ctx: WorkerJobContext,
  deps: EmbedEntityDeps,
): Promise<EmbedEntityResult> {
  const payload = ctx.job.payload as EmbedEntityPayloadLike;
  const sourceTable = payload.source_table ?? payload.sourceTable;
  const sourceId = payload.source_id ?? payload.sourceId;
  if (!sourceTable || !sourceId) {
    throw new Error('embed_entity payload requires source_table and source_id');
  }

  return runEmbedEntity(
    ctx.pool,
    deps,
    {
      sourceTable,
      sourceId,
      modality: payload.modality ?? 'text',
      audioUri: payload.audio_uri ?? payload.audioUri ?? payload.storage_uri ?? payload.storageUri ?? null,
      sliceSha256:
        payload.slice_sha256 ??
        payload.sliceSha256 ??
        payload.content_hash ??
        payload.expected_content_hash ??
        null,
    },
    ctx.progress,
  );
}
