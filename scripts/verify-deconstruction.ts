import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import pg from 'pg';
import { z } from 'zod';
import { CANONICAL_EMBEDDING_MODEL_CODE } from '../src/rag/embed.js';
import { retrieveAssets } from '../src/rag/retrieve.js';
import { sha256Hex } from '../src/shared/crypto.js';
import { createMediaStore, parseMediaUri, type MediaStore } from '../src/shared/media-store.js';

const STEM_TYPES = ['bass', 'drums', 'instrumental', 'other', 'vocals'];
const MASTER_SOURCE = z.enum(['beatport', 'bandcamp', 'dj_pool', 'own_recording', 'other']);
const WITHOUT_COMPANION = new Set(['vocal', 'vocal_chop', 'drum']);

interface MediaRow {
  id: string;
  label: string;
  uri: string;
  sha256: string | null;
  bytes: string | null;
}

async function checkAudio(store: MediaStore, row: MediaRow, expectStudioFlac = false) {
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
  const inspected = spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'a:0', '-show_entries',
    'stream=codec_name,sample_rate,channels,bits_per_raw_sample', '-of', 'json', 'pipe:0'], {
    input: data,
    encoding: 'utf8',
    timeout: 60_000,
    windowsHide: true,
  });
  assert.equal(inspected.status, 0, `${row.label}: FFprobe failed (${inspected.error?.message ?? inspected.stderr})`);
  const format = JSON.parse(inspected.stdout).streams?.[0];
  assert(format, `${row.label}: a playable audio stream is required`);
  if (expectStudioFlac) {
    assert.equal(format.codec_name, 'flac', `${row.label}: output codec`);
    assert.equal(Number(format.sample_rate), 44_100, `${row.label}: sample rate`);
    assert.equal(format.channels, 2, `${row.label}: stereo output`);
    assert.equal(Number(format.bits_per_raw_sample), 24, `${row.label}: sample bit depth`);
  }
  console.log(JSON.stringify({ check: 'r2_audio', id: row.id, label: row.label, bytes: size, sha256: row.sha256, format }));
}

async function main() {
  const [rawJobId, search, releaseSha, imageDigest, masterDigest, rawMasterSource] = process.argv.slice(2);
  const jobId = z.uuid().safeParse(rawJobId);
  const masterSource = MASTER_SOURCE.safeParse(rawMasterSource);
  assert(jobId.success && search?.trim() && /^[\da-f]{40}$/.test(releaseSha ?? '')
    && /^sha256:[\da-f]{64}$/.test(imageDigest ?? '') && masterDigest && /^[\da-f]{64}$/.test(masterDigest) && masterSource.success,
    'Usage: npx tsx scripts/verify-deconstruction.ts <job-uuid> <search-phrase> <release-sha> <image-digest> <approved-master-sha256> <approved-master-source>');
  assert(/^(0|false|no|off)?$/i.test(process.env.WFDJ_STUB?.trim() ?? ''), 'Disable WFDJ_STUB for production verification');
  assert(process.env.DATABASE_URL, 'DATABASE_URL is required with app-role read access to indexed vectors');
  const mediaBucket = process.env.R2_BUCKET_MEDIA ?? 'wfdj-media';

  const client = new pg.Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 8000, statement_timeout: 15_000 });
  await client.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const snapshot = await client.query<{
      status: string; attempts: number; song_id: string | null; gpu_session_id: string | null; pod_id: string | null;
      elapsed_sec: string | null; progress_note: string | null; stems_written: string | null;
      assets_sliced: string | null; hydration_status: string; master_source: string | null;
      master_uri: string | null; master_sha256: string | null; master_bytes: string | null;
      job_master_uri: string | null; job_master_sha256: string | null; registered_master_sha256: string | null;
      duration_ms: number | null; musical_key: string | null; key_confidence: string | null;
      beat_count: number | null; downbeat_count: number | null;
      heuristic_drop_count: number; human_drop_count: number;
      release_matches: boolean; beatgrid_matches_attempt: boolean | null; key_matches_attempt: boolean | null;
      analysis_gaps: unknown; claimed_at: Date | null; finished_at: Date | null;
      session_status: string | null; stopped_at: Date | null; hard_cap_minutes: number | null;
      estimated_cost_usd: string | null;
    }>(`
      SELECT j.status, j.attempts, s.id AS song_id, j.gpu_session_id, g.pod_id,
             j.claimed_at, j.finished_at, g.status AS session_status, g.stopped_at, g.hard_cap_minutes, g.estimated_cost_usd,
             extract(epoch FROM j.finished_at - j.claimed_at) AS elapsed_sec,
             j.progress_note, j.result->>'stems_written' AS stems_written,
             j.result->>'assets_sliced' AS assets_sliced, j.result->'analysis_gaps' AS analysis_gaps,
             s.hydration_status, s.master_source, s.master_uri, s.master_sha256, s.duration_ms, s.musical_key, s.key_confidence,
             j.payload->>'master_uri' AS job_master_uri, j.payload->>'master_sha256' AS job_master_sha256,
             m.sha256 AS registered_master_sha256, m.bytes AS master_bytes,
             cardinality(b.beats_ms) AS beat_count, cardinality(b.downbeats_ms) AS downbeat_count,
             b.updated_at BETWEEN j.claimed_at AND j.finished_at AS beatgrid_matches_attempt,
             (s.key_confidence = (j.result->>'key_confidence')::numeric
               AND s.camelot = (j.result->>'camelot')) AS key_matches_attempt,
             (SELECT count(*)::int FROM song_sections x WHERE x.song_id = s.id
               AND x.label = 'drop' AND x.source = 'drop_heuristic'
               AND x.created_at BETWEEN j.claimed_at AND j.finished_at) AS heuristic_drop_count,
             (SELECT count(DISTINCT x.id)::int
                FROM song_sections x
                JOIN song_highlights h ON h.id::text = x.metadata->>'song_highlight_id'
                 AND h.song_id = x.song_id AND h.start_ms = x.start_ms AND h.end_ms = x.end_ms
                JOIN library_assets a ON a.song_highlight_id = h.id AND a.song_id = h.song_id
                 AND a.actor_type = h.actor_type AND a.actor_id = h.actor_id
               WHERE x.song_id = s.id AND x.label = 'drop' AND x.source = 'human'
                 AND x.metadata->>'origin' = 'song_highlight'
                 AND h.label = 'drop' AND h.actor_type IN ('curator', 'collaborator') AND h.created_at <= j.finished_at
                 AND a.kind = 'drop' AND a.active AND a.created_at <= j.finished_at) AS human_drop_count,
             (SELECT count(*) = 3 FROM service_heartbeats
               WHERE service IN ('wfdj-bot','wfdj-worker','wfdj-watchdog')
                 AND detail->>'release_sha' = $2 AND at > now() - interval '90 seconds') AS release_matches
        FROM jobs j
        LEFT JOIN songs s ON s.id::text = coalesce(j.payload->>'song_id', j.payload->>'songId')
        LEFT JOIN media_objects m ON m.uri = s.master_uri AND m.kind = 'master'
         AND m.owner_table = 'songs' AND m.owner_id = s.id AND m.deleted_at IS NULL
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
    assert.equal(job.master_source, masterSource.data, 'The recorded master source does not match the approved source');
    assert(job.master_uri && Number(job.duration_ms) > 0, 'The fixture must have a master URI and duration');
    assert.equal(job.job_master_uri, job.master_uri, 'Queued and registered master URIs differ');
    for (const digest of [job.master_sha256, job.job_master_sha256, job.registered_master_sha256]) {
      assert.equal(digest, masterDigest, 'Job, song and master media digests must match the approved digest');
    }
    const masterLocation = parseMediaUri(job.master_uri);
    assert.equal(masterLocation.bucket, mediaBucket, 'Unexpected master R2 bucket');
    assert(masterLocation.key.startsWith(`media/masters/${job.song_id}/${masterDigest.slice(0, 12)}.`),
      'Master is outside the immutable song namespace');
    assert.equal(job.progress_note, 'dx:11/11');
    assert.equal(Number(job.stems_written), STEM_TYPES.length);
    assert(Number(job.assets_sliced) > 0, 'The tested job must emit slices');
    assert(job.beatgrid_matches_attempt && Number(job.beat_count) > 0 && Number(job.downbeat_count) > 0,
      'Beat grid and downbeats must come from the tested attempt');
    assert(job.key_matches_attempt && job.musical_key && Number(job.key_confidence) >= 0.15,
      'The musical key must match the attempt and meet the confidence threshold');
    assert(job.heuristic_drop_count > 0 || job.human_drop_count > 0,
      'The full-length fixture requires a heuristic or verified human-marked drop');

    const stems = await client.query<MediaRow & { stem_sha256: string }>(`
      SELECT st.id, st.stem_type AS label, st.storage_uri AS uri, st.sha256 AS stem_sha256, m.sha256, m.bytes
        FROM song_stems st
        LEFT JOIN media_objects m ON m.uri = st.storage_uri AND m.deleted_at IS NULL
         AND m.kind = 'stem' AND m.owner_table = 'songs' AND m.owner_id = st.song_id
       WHERE st.song_id = $1 ORDER BY st.stem_type`, [job.song_id]);
    assert.deepEqual(stems.rows.map(row => row.label), STEM_TYPES, 'Five stem types');
    for (const stem of stems.rows) assert.equal(stem.sha256, stem.stem_sha256, `${stem.label}: stem and media digests differ`);

    const attemptPrefix = `media/deconstruct/${jobId.data}/${job.attempts}`;
    const slices = await client.query<MediaRow & { companion: boolean; kind: string }>(`
      SELECT a.id, coalesce(a.label, a.kind::text) AS label, object.uri,
             object.companion, a.kind, m.sha256, m.bytes
        FROM library_assets a
        CROSS JOIN LATERAL (VALUES (a.storage_uri, false), (a.inst_storage_uri, true)) object(uri, companion)
        LEFT JOIN media_objects m ON m.uri = object.uri AND m.deleted_at IS NULL
         AND m.kind = 'slice' AND m.owner_table = 'library_assets' AND m.owner_id = a.id
       WHERE a.song_id = $1 AND a.active AND a.audio_ready AND a.storage_uri LIKE $2
         AND (object.uri IS NOT NULL OR NOT object.companion)
       ORDER BY a.id, object.companion`, [job.song_id, `r2://${mediaBucket}/${attemptPrefix}/slices/%`]);
    const primarySlices = slices.rows.filter(row => !row.companion);
    assert.equal(primarySlices.length, Number(job.assets_sliced), 'Audio-ready slices from the tested attempt');
    const sliceIds = new Set(primarySlices.map(row => row.id));
    const companions = new Set(slices.rows.filter(row => row.companion).map(row => row.id));
    for (const slice of primarySlices) {
      assert.equal(companions.has(slice.id), !WITHOUT_COMPANION.has(slice.kind), `${slice.label}: companion slice inventory`);
    }
    const store = createMediaStore({
      WFDJ_STUB: false,
      R2_ACCOUNT_ID: process.env.R2_ACCOUNT_ID,
      R2_ACCESS_KEY_ID: process.env.R2_ACCESS_KEY_ID,
      R2_SECRET_ACCESS_KEY: process.env.R2_SECRET_ACCESS_KEY,
    });
    await checkAudio(store, { id: job.song_id, label: 'approved master', uri: job.master_uri,
      sha256: job.registered_master_sha256, bytes: job.master_bytes });
    const baseUri = `r2://${mediaBucket}/${attemptPrefix}`;
    for (const stem of stems.rows) {
      assert.equal(stem.uri, `${baseUri}/stems/${stem.label}.flac`, `${stem.label}: unexpected stem object URI`);
      await checkAudio(store, stem, true);
    }
    for (const slice of slices.rows) {
      const suffix = slice.companion ? '_inst' : '';
      assert.equal(slice.uri, `${baseUri}/slices/${slice.id}${suffix}.flac`, `${slice.label}: unexpected slice object URI`);
      await checkAudio(store, slice, true);
    }

    const index = await client.query<{ source_id: string; content_hash: string; vector: string }>(`
      SELECT r.source_id, r.content_hash, e.embedding::text AS vector
        FROM embedding_registry r
        JOIN embedding_models m ON m.id = r.model_id
        JOIN embeddings e ON e.registry_id = r.id
       WHERE r.source_table = 'library_assets' AND r.source_id = ANY($1::uuid[])
         AND r.modality = 'audio' AND r.status = 'ready' AND m.code = $2`, [[...sliceIds], CANONICAL_EMBEDDING_MODEL_CODE]);
    const currentAudioRows = index.rows.filter(row => primarySlices.some(slice => slice.id === row.source_id
      && row.content_hash === sha256Hex(`${CANONICAL_EMBEDDING_MODEL_CODE}:audio:${slice.sha256}`)));
    assert.equal(new Set(currentAudioRows.map(row => row.source_id)).size, sliceIds.size,
      'Every primary slice must have a ready audio index for its current bytes');
    const currentAudioIndex = currentAudioRows[0];
    assert(currentAudioIndex, 'No indexed slice to query');
    const hits = await retrieveAssets({ query: client.query.bind(client) }, {
      brief: search, gear: 1, ragAudioLeg: true, queryVector: JSON.parse(currentAudioIndex.vector) as number[],
    });
    const matching = hits.filter(hit => hit.sourceTable === 'library_assets' && sliceIds.has(hit.id));
    assert(matching.some(hit => hit.lexRank !== null), 'Lexical search did not return any slice of the tested track');
    assert(matching.some(hit => hit.id === currentAudioIndex.source_id && hit.audioRank !== null), 'Audio index self-query did not return the current slice');
    console.log(JSON.stringify({ check: 'slice_search', query: search, audio_probe: 'indexed_slice_self_query', hits: matching }));
    const elapsed = Number(job.elapsed_sec);
    assert(job.claimed_at && job.finished_at && Number.isFinite(elapsed) && elapsed >= 0 && elapsed <= 180,
      'The tested attempt must finish within 180 seconds');
  } finally {
    await client.end();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'Deconstruction verification failed');
  process.exitCode = 1;
});
