import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import pg from 'pg';
import { z } from 'zod';
import { CANONICAL_EMBEDDING_MODEL_CODE } from '../src/rag/embed.js';
import { retrieveAssets } from '../src/rag/retrieve.js';
import { sha256Hex } from '../src/shared/crypto.js';
import { createMediaStore, parseMediaUri, type MediaStore } from '../src/shared/media-store.js';

const STEM_TYPES = ['bass', 'drums', 'instrumental', 'other', 'vocals'];

interface MediaRow {
  id: string;
  label: string;
  uri: string;
  sha256: string | null;
  bytes: string | null;
}

async function checkAudio(store: MediaStore, row: MediaRow) {
  const size = Number(row.bytes);
  assert(Number.isSafeInteger(size) && size > 0, `${row.label}: missing registered byte count`);
  assert(row.sha256 && /^[\da-f]{64}$/i.test(row.sha256), `${row.label}: missing registered digest`);
  const data = await store.getBounded(row.uri, size);
  assert.equal(data.length, size, `${row.label}: byte count`);
  assert.equal(sha256Hex(data), row.sha256, `${row.label}: SHA-256`);

  const result = spawnSync('ffmpeg', ['-v', 'error', '-xerror', '-i', 'pipe:0', '-map', '0:a:0', '-f', 'null', '-'], {
    input: data,
    encoding: 'utf8',
    timeout: 60_000,
    windowsHide: true,
  });
  assert.equal(result.status, 0, `${row.label}: FFmpeg decode failed (${result.error?.message ?? result.stderr})`);
  console.log(JSON.stringify({ check: 'r2_audio', id: row.id, label: row.label, bytes: size, sha256: row.sha256 }));
}

async function main() {
  const [rawJobId, search, releaseSha, imageDigest] = process.argv.slice(2);
  const jobId = z.uuid().safeParse(rawJobId);
  assert(jobId.success && search?.trim() && /^[\da-f]{40}$/.test(releaseSha ?? '') && /^sha256:[\da-f]{64}$/.test(imageDigest ?? ''),
    'Usage: npx tsx scripts/verify-deconstruction.ts <job-uuid> <search-phrase> <release-sha> <image-digest>');
  assert(/^(0|false|no|off)?$/i.test(process.env.WFDJ_STUB?.trim() ?? ''), 'Disable WFDJ_STUB for production verification');
  assert(process.env.DATABASE_URL, 'DATABASE_URL is required with app-role read access to indexed vectors');

  const client = new pg.Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 8000, statement_timeout: 15_000 });
  await client.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const snapshot = await client.query<{
      status: string; attempts: number; song_id: string | null; gpu_session_id: string | null; pod_id: string | null;
      elapsed_sec: string | null; progress_note: string | null; stems_written: string | null;
      assets_sliced: string | null; hydration_status: string; master_source: string | null;
      duration_ms: number | null; musical_key: string | null; key_confidence: string | null;
      beat_count: number | null; downbeat_count: number | null; drop_count: number;
      release_matches: boolean;
    }>(`
      SELECT j.status, j.attempts, s.id AS song_id, j.gpu_session_id, g.pod_id,
             extract(epoch FROM j.finished_at - j.claimed_at) AS elapsed_sec,
             j.progress_note, j.result->>'stems_written' AS stems_written,
             j.result->>'assets_sliced' AS assets_sliced,
             s.hydration_status, s.master_source, s.duration_ms, s.musical_key, s.key_confidence,
             cardinality(b.beats_ms) AS beat_count, cardinality(b.downbeats_ms) AS downbeat_count,
             (SELECT count(*)::int FROM song_sections x WHERE x.song_id = s.id
               AND x.label = 'drop' AND x.source IN ('drop_heuristic','human')) AS drop_count,
             (SELECT count(*) = 3 FROM service_heartbeats
               WHERE service IN ('wfdj-bot','wfdj-worker','wfdj-watchdog')
                 AND detail->>'release_sha' = $2 AND at > now() - interval '90 seconds') AS release_matches
        FROM jobs j
        LEFT JOIN songs s ON s.id::text = coalesce(j.payload->>'song_id', j.payload->>'songId')
        LEFT JOIN song_beatgrids b ON b.song_id = s.id
        LEFT JOIN gpu_sessions g ON g.id = j.gpu_session_id
       WHERE j.id = $1 AND j.job_type = 'deconstruct_track'`, [jobId.data, releaseSha]);
    const job = snapshot.rows[0];
    assert(job, 'The requested deconstruction job was not found');
    console.log(JSON.stringify({ check: 'deconstruction_job', job_id: jobId.data, expected_release_sha: releaseSha,
      operator_reported_image_digest: imageDigest, ...job }));
    assert.equal(job.status, 'succeeded', 'Deconstruction job');
    assert(job.release_matches, 'Three fresh production heartbeats must match the expected release');
    assert(job.song_id && job.gpu_session_id && job.pod_id, 'Song, GPU session and provider pod must correlate');
    assert.equal(job.hydration_status, 'hydrated');
    assert(job.master_source && Number(job.duration_ms) > 0, 'The fixture must have recorded master provenance and duration');
    assert.equal(job.progress_note, 'dx:11/11');
    assert.equal(Number(job.stems_written), STEM_TYPES.length);
    assert(Number(job.assets_sliced) > 0, 'The tested job must emit slices');
    assert(Number(job.beat_count) > 0 && Number(job.downbeat_count) > 0, 'Beat grid and downbeats were not recorded');
    assert(job.musical_key && Number(job.key_confidence) > 0, 'Musical key confidence was not recorded');
    assert(job.drop_count > 0, 'The full-length fixture requires a heuristic or human drop');

    const stems = await client.query<MediaRow & { stem_sha256: string }>(`
      SELECT st.id, st.stem_type AS label, st.storage_uri AS uri, st.sha256 AS stem_sha256, m.sha256, m.bytes
        FROM song_stems st
        LEFT JOIN media_objects m ON m.uri = st.storage_uri AND m.deleted_at IS NULL
         AND m.kind = 'stem' AND m.owner_table = 'songs' AND m.owner_id = st.song_id
       WHERE st.song_id = $1 ORDER BY st.stem_type`, [job.song_id]);
    assert.deepEqual(stems.rows.map(row => row.label), STEM_TYPES, 'Five stem types');
    for (const stem of stems.rows) assert.equal(stem.sha256, stem.stem_sha256, `${stem.label}: stem and media digests differ`);

    const slices = await client.query<MediaRow & { companion: boolean }>(`
      SELECT a.id, coalesce(a.label, a.kind::text) AS label, object.uri,
             object.companion, m.sha256, m.bytes
        FROM library_assets a
        CROSS JOIN LATERAL (VALUES (a.storage_uri, false), (a.inst_storage_uri, true)) object(uri, companion)
        LEFT JOIN media_objects m ON m.uri = object.uri AND m.deleted_at IS NULL
         AND m.kind = 'slice' AND m.owner_table = 'library_assets' AND m.owner_id = a.id
       WHERE a.song_id = $1 AND a.active AND a.audio_ready AND a.storage_uri LIKE $2
         AND (object.uri IS NOT NULL OR NOT object.companion)
       ORDER BY a.id, object.companion`, [job.song_id, `r2://%/media/deconstruct/${jobId.data}/${job.attempts}/slices/%`]);
    const primarySlices = slices.rows.filter(row => !row.companion);
    assert.equal(primarySlices.length, Number(job.assets_sliced), 'Audio-ready slices from the tested attempt');
    const sliceIds = new Set(primarySlices.map(row => row.id));
    const store = createMediaStore({
      WFDJ_STUB: false,
      R2_ACCOUNT_ID: process.env.R2_ACCOUNT_ID,
      R2_ACCESS_KEY_ID: process.env.R2_ACCESS_KEY_ID,
      R2_SECRET_ACCESS_KEY: process.env.R2_SECRET_ACCESS_KEY,
    });
    for (const row of [...stems.rows, ...slices.rows]) {
      assert(parseMediaUri(row.uri).key.startsWith(`media/deconstruct/${jobId.data}/${job.attempts}/`),
        `${row.label}: object does not belong to the tested job attempt`);
      await checkAudio(store, row);
    }

    const index = await client.query<{ source_id: string; content_hash: string; vector: string }>(`
      SELECT r.source_id, r.content_hash, e.embedding::text AS vector
        FROM embedding_registry r
        JOIN embedding_models m ON m.id = r.model_id
        JOIN embeddings e ON e.registry_id = r.id
       WHERE r.source_table = 'library_assets' AND r.source_id = ANY($1::uuid[])
         AND r.modality = 'audio' AND r.status = 'ready' AND m.code = $2`, [[...sliceIds], CANONICAL_EMBEDDING_MODEL_CODE]);
    const currentAudioIndex = index.rows.find(row => primarySlices.some(slice => slice.id === row.source_id
      && row.content_hash === sha256Hex(`${CANONICAL_EMBEDDING_MODEL_CODE}:audio:${slice.sha256}`)));
    assert(currentAudioIndex, 'No ready audio index for the current slice bytes');
    const hits = await retrieveAssets({ query: client.query.bind(client) }, {
      brief: search, gear: 1, ragAudioLeg: true, queryVector: JSON.parse(currentAudioIndex.vector) as number[],
    });
    const matching = hits.filter(hit => hit.sourceTable === 'library_assets' && sliceIds.has(hit.id));
    assert(matching.some(hit => hit.lexRank !== null), 'Lexical search did not return any slice of the tested track');
    assert(matching.some(hit => hit.id === currentAudioIndex.source_id && hit.audioRank !== null), 'Audio index self-query did not return the current slice');
    console.log(JSON.stringify({ check: 'slice_search', query: search, audio_probe: 'indexed_slice_self_query', hits: matching }));
  } finally {
    await client.end();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'Deconstruction verification failed');
  process.exitCode = 1;
});
