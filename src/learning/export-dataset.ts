/**
 * Training-pure fine-tune dataset exports (`export_dataset`, WFDJ-PRD.md §11.5):
 * - Single-`v` semver normalization (`v0.1.0` and `0.1.0` both yield `datasets/v0.1.0/`)
 * - Strict training purity: `actor_type IN ('curator', 'collaborator')` NEVER mixed with `'crowd'`
 * - Four checksummed JSONL manifests: `preferences`, `accept_reject`, `audio_pairs`, `lesson_outcomes`
 * - Borrowed audio referenced by URI only (never copied into the dataset)
 * - Uploaded to `r2://wfdj-private/datasets/v{semver}/` + recorded in `dataset_exports` & `taste_snapshots`
 * - Zero top-level side effects on import; clean CLI entrypoint when invoked directly
 */

import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  closePool,
  createDbPool,
  createLogger,
  createMediaStore,
  loadWorkerConfig,
  sha256Hex,
  type ActorType,
  type Logger,
  type MediaStore,
  type Queryable,
} from '../shared/index.js';
import type { JobContext, JobHandler } from '../worker/registry.js';

export const ALLOWED_TRAINING_ACTORS: readonly ActorType[] = ['curator', 'collaborator'];
const ALLOWED_TRAINING_ACTOR_SET = new Set<string>(ALLOWED_TRAINING_ACTORS);

const STRICT_SEMVER_RE =
  /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

export interface NormalizedSemverTag {
  semver: string;
  versionLabel: string;
  r2Prefix: string;
}

/**
 * Normalizes a semver tag to prevent double-`v` paths (`datasets/vv0.1.0/`):
 * Both `'v0.1.0'` and `'0.1.0'` yield:
 * `{ semver: '0.1.0', versionLabel: 'v0.1.0', r2Prefix: 'datasets/v0.1.0/' }`.
 */
export function normalizeSemverTag(input: string): NormalizedSemverTag {
  if (typeof input !== 'string' || !input.trim()) {
    throw new Error('Dataset export version must be a non-empty semver string (e.g. "0.1.0" or "v0.1.0")');
  }
  const trimmed = input.trim();
  const stripped = trimmed.replace(/^[vV]/, '');
  if (!STRICT_SEMVER_RE.test(stripped)) {
    throw new Error(
      `Invalid semver tag '${input}': expected MAJOR.MINOR.PATCH (with optional single leading 'v')`,
    );
  }
  const versionLabel = `v${stripped}`;
  return {
    semver: stripped,
    versionLabel,
    r2Prefix: `datasets/${versionLabel}/`,
  };
}

/**
 * Defense-in-depth training purity filter: retains ONLY `curator` and `collaborator` rows
 * and strictly excludes `crowd`, `system`, and `agent` rows (§11.5, `0004_feedback_experiments.sql`).
 */
export function filterTrainingPureRows<T extends { actor_type?: string | null }>(
  rows: readonly T[],
): T[] {
  return rows.filter(
    (row) => typeof row.actor_type === 'string' && ALLOWED_TRAINING_ACTOR_SET.has(row.actor_type),
  );
}

/**
 * Asserts that every serialized row with an `actor_type` belongs strictly to
 * `['curator', 'collaborator']` and NEVER `'crowd'`.
 */
export function assertTrainingPurity(rows: ReadonlyArray<Record<string, unknown>>): void {
  for (const row of rows) {
    for (const key of ['actor_type', 'chosen_actor_type', 'rejected_actor_type']) {
      const val = row[key];
      if (val !== undefined && val !== null) {
        if (typeof val !== 'string' || !ALLOWED_TRAINING_ACTOR_SET.has(val)) {
          throw new Error(
            `Training purity violation: disallowed ${key}='${String(val)}' in dataset export`,
          );
        }
      }
    }
  }
}

function toJsonl(rows: ReadonlyArray<Record<string, unknown>>): string {
  assertTrainingPurity(rows);
  if (rows.length === 0) return '';
  return `${rows.map((r) => JSON.stringify(r)).join('\n')}\n`;
}

export interface DatasetFileManifest {
  uri: string;
  sha256: string;
  rows: number;
  bytes: number;
}

export interface DatasetExportResult {
  exportId: string;
  versionLabel: string;
  r2BaseUri: string;
  manifestUri: string;
  checksum: string;
  actorFilter: readonly ActorType[];
  manifests: {
    preferences: DatasetFileManifest;
    accept_reject: DatasetFileManifest;
    audio_pairs: DatasetFileManifest;
    lesson_outcomes: DatasetFileManifest;
  };
  rowCounts: {
    preferences: number;
    accept_reject: number;
    audio_pairs: number;
    lesson_outcomes: number;
  };
}

export interface DatasetExportDeps {
  pool: Queryable;
  mediaStore: MediaStore;
  logger: Logger;
  privateBucket?: string;
  gitRevision?: string;
  createdBy?: string;
  now?: () => Date;
}

interface PreferenceGradeRow {
  generation_id: string;
  brief_family: string;
  actor_type: string;
  actor_id: string;
  overall: number | string;
  decision: string | null;
  master_club_uri: string | null;
  master_stream_uri: string | null;
  template_rpp: string | null;
  bpm: number | string | null;
  camelot: string | null;
  commercial_track: string;
  created_at: Date | string;
}

interface AcceptRejectRow {
  feedback_event_id: string;
  target_type: string;
  target_id: string;
  actor_type: string;
  actor_id: string;
  hook_strength: number | null;
  dancefloor_energy: number | null;
  brand_fit: number | null;
  release_ready: boolean | null;
  overall: number | null;
  decision: string | null;
  note: string | null;
  bpm: number | string | null;
  camelot: string | null;
  commercial_track: string | null;
  audio_uri: string | null;
  created_at: Date | string;
}

interface AudioPairRow {
  library_asset_id: string;
  kind: string;
  storage_uri: string;
  inst_storage_uri: string | null;
  bpm: number | string | null;
  camelot: string | null;
  bars: number | null;
  commercial_track: string;
  actor_type: string;
  actor_id: string;
  descriptor_text: string;
}

interface LessonOutcomeRow {
  lesson_id: string;
  statement: string;
  scope: string | null;
  status: string;
  confidence: number | string;
  supporting_post_count: number;
  distinct_weeks_confirmed: number;
  application_id: string | null;
  outcome_success: boolean | null;
  applied_at: Date | string | null;
  outcome_linked_at: Date | string | null;
}

/**
 * Builds pairwise preference rows from generation grades within the same brief family
 * where `chosen.overall > rejected.overall`. Strictly excludes non-human / `crowd` actors.
 */
export function buildPreferencePairs(
  rawRows: readonly PreferenceGradeRow[],
): Array<Record<string, unknown>> {
  const pureRows = filterTrainingPureRows(rawRows);
  const byFamily = new Map<string, PreferenceGradeRow[]>();
  for (const row of pureRows) {
    const fam = row.brief_family || 'default';
    const arr = byFamily.get(fam) ?? [];
    arr.push(row);
    byFamily.set(fam, arr);
  }

  const pairs: Array<Record<string, unknown>> = [];
  for (const [family, group] of byFamily.entries()) {
    // Keep highest-priority human grade per generation (curator over collaborator)
    const byGen = new Map<string, PreferenceGradeRow>();
    for (const r of group) {
      const existing = byGen.get(r.generation_id);
      if (
        !existing ||
        (r.actor_type === 'curator' && existing.actor_type !== 'curator')
      ) {
        byGen.set(r.generation_id, r);
      }
    }
    const gens = Array.from(byGen.values()).sort((a, b) =>
      a.generation_id.localeCompare(b.generation_id),
    );
    for (let i = 0; i < gens.length; i += 1) {
      for (let j = i + 1; j < gens.length; j += 1) {
        const a = gens[i]!;
        const b = gens[j]!;
        const scoreA = Number(a.overall);
        const scoreB = Number(b.overall);
        if (!Number.isFinite(scoreA) || !Number.isFinite(scoreB) || scoreA === scoreB) {
          continue;
        }
        const chosen = scoreA > scoreB ? a : b;
        const rejected = scoreA > scoreB ? b : a;
        pairs.push({
          brief_family: family,
          chosen_generation_id: chosen.generation_id,
          chosen_overall: Number(chosen.overall),
          chosen_actor_type: chosen.actor_type,
          chosen_audio_uri: chosen.master_club_uri ?? chosen.master_stream_uri,
          chosen_template_rpp: chosen.template_rpp,
          chosen_bpm: chosen.bpm !== null ? Number(chosen.bpm) : null,
          chosen_camelot: chosen.camelot,
          rejected_generation_id: rejected.generation_id,
          rejected_overall: Number(rejected.overall),
          rejected_actor_type: rejected.actor_type,
          rejected_audio_uri: rejected.master_club_uri ?? rejected.master_stream_uri,
          rejected_template_rpp: rejected.template_rpp,
          rejected_bpm: rejected.bpm !== null ? Number(rejected.bpm) : null,
          rejected_camelot: rejected.camelot,
          margin: Math.abs(scoreA - scoreB),
        });
      }
    }
  }
  return pairs;
}

/**
 * Exports all 4 training-pure JSONL files + SHA-256 `manifest.json` to
 * `r2://wfdj-private/datasets/v{semver}/`, records `dataset_exports`, `taste_snapshots`,
 * and `learning_events`. Never holds a Postgres transaction open across R2 uploads.
 */
export async function runDatasetExport(
  deps: DatasetExportDeps,
  versionInput: string,
): Promise<DatasetExportResult> {
  const tag = normalizeSemverTag(versionInput);
  const privateBucket = deps.privateBucket ?? 'wfdj-private';
  const now = (deps.now ?? (() => new Date()))();
  const gitRevision = deps.gitRevision ?? process.env.GIT_SHA ?? 'unknown';
  const createdBy = deps.createdBy ?? 'wfdj-worker';

  // 1. Query all 4 datasets with SQL-level training purity (`curator`, `collaborator` ONLY)
  const [prefRes, arRes, audioRes, lessonRes] = await Promise.all([
    deps.pool.query<PreferenceGradeRow>(
      `SELECT g.id AS generation_id,
              COALESCE(ps.goal, g.template_rpp, 'default') AS brief_family,
              fe.actor_type::text AS actor_type,
              fe.actor_id,
              fe.overall,
              fe.decision::text AS decision,
              g.master_club_uri,
              g.master_stream_uri,
              g.template_rpp,
              g.bpm,
              g.camelot,
              g.commercial_track::text AS commercial_track,
              fe.created_at
         FROM feedback_events fe
         JOIN generations g ON g.id = fe.generation_id
         LEFT JOIN planning_sessions ps ON ps.id = g.planning_session_id
        WHERE fe.target_type = 'generation'
          AND fe.actor_type IN ('curator', 'collaborator')
          AND fe.overall IS NOT NULL
          AND g.deleted_at IS NULL
        ORDER BY fe.created_at ASC`,
    ),
    deps.pool.query<AcceptRejectRow>(
      `SELECT fe.id AS feedback_event_id,
              fe.target_type,
              fe.target_id,
              fe.actor_type::text AS actor_type,
              fe.actor_id,
              fe.hook_strength,
              fe.dancefloor_energy,
              fe.brand_fit,
              fe.release_ready,
              fe.overall,
              fe.decision::text AS decision,
              fe.note,
              COALESCE(g.bpm, s.bpm) AS bpm,
              COALESCE(g.camelot, s.camelot) AS camelot,
              COALESCE(g.commercial_track::text, s.commercial_track::text) AS commercial_track,
              COALESCE(g.master_club_uri, s.master_uri, s.drive_path) AS audio_uri,
              fe.created_at
         FROM feedback_events fe
         LEFT JOIN songs s ON s.id = fe.song_id
         LEFT JOIN generations g ON g.id = fe.generation_id
        WHERE fe.target_type IN ('song', 'generation')
          AND fe.actor_type IN ('curator', 'collaborator')
        ORDER BY fe.created_at ASC`,
    ),
    deps.pool.query<AudioPairRow>(
      `SELECT la.id AS library_asset_id,
              la.kind::text AS kind,
              la.storage_uri,
              la.inst_storage_uri,
              la.bpm,
              la.camelot,
              la.bars,
              la.commercial_track::text AS commercial_track,
              la.actor_type::text AS actor_type,
              la.actor_id,
              COALESCE(la.note, la.why_picked, la.label, '') AS descriptor_text
         FROM library_assets la
        WHERE la.active = true
          AND la.storage_uri IS NOT NULL
          AND la.actor_type IN ('curator', 'collaborator')
        ORDER BY la.created_at ASC`,
    ),
    deps.pool.query<LessonOutcomeRow>(
      `SELECT l.id AS lesson_id,
              l.statement,
              l.scope,
              l.status::text AS status,
              l.confidence,
              l.supporting_post_count,
              l.distinct_weeks_confirmed,
              la.id AS application_id,
              la.outcome_success,
              la.applied_at,
              la.outcome_linked_at
         FROM lessons l
         LEFT JOIN lesson_applications la ON la.lesson_id = l.id
        WHERE l.deleted_at IS NULL
        ORDER BY l.created_at ASC, la.applied_at ASC NULLS LAST`,
    ),
  ]);

  // 2. Apply defense-in-depth JS training purity filter & format JSONL
  const preferenceRows = buildPreferencePairs(prefRes.rows);

  const acceptRejectRows: Array<Record<string, unknown>> = filterTrainingPureRows(arRes.rows).map(
    (r) => ({
      feedback_event_id: r.feedback_event_id,
      target_type: r.target_type,
      target_id: r.target_id,
      actor_type: r.actor_type,
      actor_id: r.actor_id,
      hook_strength: r.hook_strength,
      dancefloor_energy: r.dancefloor_energy,
      brand_fit: r.brand_fit,
      release_ready: r.release_ready,
      overall: r.overall,
      decision: r.decision,
      note: r.note,
      bpm: r.bpm !== null ? Number(r.bpm) : null,
      camelot: r.camelot,
      commercial_track: r.commercial_track,
      audio_uri: r.audio_uri,
      created_at: r.created_at instanceof Date ? r.created_at.toISOString() : r.created_at,
    }),
  );

  const audioPairRows: Array<Record<string, unknown>> = filterTrainingPureRows(audioRes.rows).map(
    (r) => ({
      library_asset_id: r.library_asset_id,
      kind: r.kind,
      storage_uri: r.storage_uri,
      inst_storage_uri: r.inst_storage_uri,
      bpm: r.bpm !== null ? Number(r.bpm) : null,
      camelot: r.camelot,
      bars: r.bars,
      commercial_track: r.commercial_track,
      actor_type: r.actor_type,
      actor_id: r.actor_id,
      descriptor_text: r.descriptor_text,
    }),
  );

  const lessonOutcomeRows: Array<Record<string, unknown>> = lessonRes.rows.map((r) => ({
    lesson_id: r.lesson_id,
    statement: r.statement,
    scope: r.scope,
    status: r.status,
    confidence: Number(r.confidence),
    supporting_post_count: r.supporting_post_count,
    distinct_weeks_confirmed: r.distinct_weeks_confirmed,
    application_id: r.application_id,
    outcome_success: r.outcome_success,
    applied_at: r.applied_at instanceof Date ? r.applied_at.toISOString() : r.applied_at,
    outcome_linked_at:
      r.outcome_linked_at instanceof Date
        ? r.outcome_linked_at.toISOString()
        : r.outcome_linked_at,
  }));

  // 3. Upload 4 JSONL files + manifest.json to R2 private bucket (no open Postgres TX)
  const uploadJsonl = async (
    filename: string,
    rows: ReadonlyArray<Record<string, unknown>>,
  ): Promise<DatasetFileManifest> => {
    const content = toJsonl(rows);
    const uri = deps.mediaStore.formatUri(privateBucket, `${tag.r2Prefix}${filename}`);
    const putRes = await deps.mediaStore.put(uri, content, {
      contentType: 'application/x-ndjson',
      metadata: { version: tag.versionLabel, rows: String(rows.length) },
    });
    return {
      uri: putRes.uri,
      sha256: putRes.sha256,
      rows: rows.length,
      bytes: putRes.size,
    };
  };

  const [preferences, accept_reject, audio_pairs, lesson_outcomes] = await Promise.all([
    uploadJsonl('preferences.jsonl', preferenceRows),
    uploadJsonl('accept_reject.jsonl', acceptRejectRows),
    uploadJsonl('audio_pairs.jsonl', audioPairRows),
    uploadJsonl('lesson_outcomes.jsonl', lessonOutcomeRows),
  ]);

  const manifests = {
    preferences,
    accept_reject,
    audio_pairs,
    lesson_outcomes,
  };
  const rowCounts = {
    preferences: preferences.rows,
    accept_reject: accept_reject.rows,
    audio_pairs: audio_pairs.rows,
    lesson_outcomes: lesson_outcomes.rows,
  };

  const checksum = sha256Hex(
    [
      `accept_reject:${accept_reject.sha256}`,
      `audio_pairs:${audio_pairs.sha256}`,
      `lesson_outcomes:${lesson_outcomes.sha256}`,
      `preferences:${preferences.sha256}`,
    ].join('\n'),
  );

  const manifestDoc = {
    version_label: tag.versionLabel,
    semver: tag.semver,
    exported_at: now.toISOString(),
    git_revision: gitRevision,
    actor_filter: ALLOWED_TRAINING_ACTORS,
    checksum,
    files: manifests,
    row_counts: rowCounts,
  };

  const manifestUri = deps.mediaStore.formatUri(privateBucket, `${tag.r2Prefix}manifest.json`);
  const manifestPut = await deps.mediaStore.put(
    manifestUri,
    `${JSON.stringify(manifestDoc, null, 2)}\n`,
    { contentType: 'application/json' },
  );

  const r2BaseUri = `r2://${privateBucket}/${tag.r2Prefix}`;

  // 4. Record dataset_exports, taste_snapshots, media_objects, and learning_events
  const exportRes = await deps.pool.query<{ id: string }>(
    `INSERT INTO dataset_exports (
       version_label, drive_path, actor_filter, manifests, checksum, row_counts, created_by
     )
     VALUES ($1, $2, $3::actor_type[], $4::jsonb, $5, $6::jsonb, $7)
     RETURNING id`,
    [
      tag.versionLabel,
      r2BaseUri,
      ALLOWED_TRAINING_ACTORS,
      JSON.stringify({ ...manifests, manifest_uri: manifestUri, git_revision: gitRevision }),
      checksum,
      JSON.stringify(rowCounts),
      createdBy,
    ],
  );
  const exportId = exportRes.rows[0]?.id;
  if (!exportId) {
    throw new Error('Failed to insert dataset_exports row');
  }

  await deps.pool.query(
    `INSERT INTO taste_snapshots (notes, dataset_export_id, drive_path, metadata)
     VALUES ($1, $2, $3, $4::jsonb)`,
    [
      `Training-pure export ${tag.versionLabel} (${ALLOWED_TRAINING_ACTORS.join(',')} only)`,
      exportId,
      r2BaseUri,
      JSON.stringify({ checksum, row_counts: rowCounts, git_revision: gitRevision }),
    ],
  );

  await deps.pool.query(
    `INSERT INTO media_objects (uri, sha256, bytes, kind, owner_table, owner_id, uploaded_by, metadata)
     VALUES ($1, $2, $3, 'dataset', 'dataset_exports', $4, $5, $6::jsonb)
     ON CONFLICT (uri) DO UPDATE SET sha256 = EXCLUDED.sha256, bytes = EXCLUDED.bytes`,
    [
      manifestUri,
      manifestPut.sha256,
      manifestPut.size,
      exportId,
      createdBy,
      JSON.stringify({ version_label: tag.versionLabel, checksum }),
    ],
  );

  await deps.pool.query(
    `INSERT INTO learning_events (kind, summary, actor_type, actor_id, payload)
     VALUES ('taste_snapshot', $1, 'system', $2, $3::jsonb)`,
    [
      `Exported training-pure dataset ${tag.versionLabel} to ${r2BaseUri}`,
      createdBy,
      JSON.stringify({ dataset_export_id: exportId, checksum, row_counts: rowCounts }),
    ],
  );

  deps.logger.info('dataset_export_completed', {
    exportId,
    versionLabel: tag.versionLabel,
    r2BaseUri,
    checksum,
    rowCounts,
  });

  return {
    exportId,
    versionLabel: tag.versionLabel,
    r2BaseUri,
    manifestUri,
    checksum,
    actorFilter: ALLOWED_TRAINING_ACTORS,
    manifests,
    rowCounts,
  };
}

/**
 * Creates the `export_dataset` worker job handler.
 */
export function createExportDatasetHandler(deps: DatasetExportDeps): JobHandler {
  return async (ctx: JobContext): Promise<Record<string, unknown>> => {
    const rawVersion = ctx.job.payload?.version ?? ctx.job.payload?.version_label;
    if (typeof rawVersion !== 'string' || !rawVersion.trim()) {
      throw new Error('export_dataset job requires payload.version (e.g. "0.1.0" or "v0.1.0")');
    }
    await ctx.progress(`exporting_dataset_${rawVersion}`);
    const result = await runDatasetExport(deps, rawVersion);
    return { ...result };
  };
}

// ---------------------------------------------------------------------------
// Clean CLI entrypoint (zero top-level side effects when imported)
// ---------------------------------------------------------------------------

function isDirectCliInvocation(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return fileURLToPath(import.meta.url) === fileURLToPath(pathToFileURL(entry).href);
  } catch {
    return false;
  }
}

export async function runExportDatasetCli(argv: readonly string[] = process.argv.slice(2)): Promise<void> {
  const versionArg = argv.find((a) => !a.startsWith('-'));
  if (!versionArg) {
    throw new Error('Usage: npm run job:export -- <semver> (e.g. v0.1.0 or 0.1.0)');
  }
  const cfg = loadWorkerConfig();
  const logger = createLogger('wfdj-export-dataset', { level: cfg.LOG_LEVEL });
  const pool = createDbPool(cfg.DATABASE_URL, logger, {
    applicationName: 'wfdj-export-dataset',
    stub: cfg.WFDJ_STUB,
  });
  const mediaStore = createMediaStore(cfg);

  try {
    const result = await runDatasetExport(
      {
        pool,
        mediaStore,
        logger,
        privateBucket: cfg.R2_BUCKET_PRIVATE,
        createdBy: 'cli:export_dataset',
      },
      versionArg,
    );
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } finally {
    await closePool(pool, logger);
  }
}

if (isDirectCliInvocation()) {
  runExportDatasetCli().catch((err) => {
    process.stderr.write(`export_dataset failed: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 1;
  });
}
