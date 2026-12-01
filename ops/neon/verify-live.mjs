// WFDJ ops script (saved from 2026-12-01 live setup session). Run from repo root: node ops/neon/verify-live.mjs
// Reads secrets from the gitignored repo-root .env. Never commit .env.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(`${process.cwd()}/package.json`);
const { config: parseDotenv } = require('dotenv');
const pg = require('pg');

const parsed = parseDotenv({ path: `${process.cwd()}/.env` }).parsed ?? {};
// Run against an EPHEMERAL Neon branch (never production): neon branches create --name verify-rls --parent production
// then export VERIFY_DIRECT_HOST / VERIFY_POOLED_HOST from that branch's endpoint and delete the branch afterwards.
const VERIFY_DIRECT_HOST = process.env.VERIFY_DIRECT_HOST;
const VERIFY_POOLED_HOST = process.env.VERIFY_POOLED_HOST;
if (!VERIFY_DIRECT_HOST || !VERIFY_POOLED_HOST) {
  throw new Error('Set VERIFY_DIRECT_HOST and VERIFY_POOLED_HOST to an ephemeral verification branch endpoint');
}

function rehost(urlStr, newHost) {
  const u = new URL(urlStr);
  u.hostname = newHost;
  return u.toString();
}

const ownerDirectUrl = rehost(parsed.DATABASE_URL_DIRECT, VERIFY_DIRECT_HOST);
const appPooledUrl = rehost(parsed.DATABASE_URL, VERIFY_POOLED_HOST);
const musicPooledUrl = rehost(parsed.DATABASE_URL_MUSIC, VERIFY_POOLED_HOST);
const readonlyPooledUrl = rehost(parsed.DATABASE_URL_READONLY, VERIFY_POOLED_HOST);

async function expectError(fn, label, expectedCode) {
  let threw = false;
  try {
    await fn();
  } catch (err) {
    threw = true;
    if (expectedCode && err.code !== expectedCode) {
      throw new Error(`${label}: expected SQLSTATE ${expectedCode}, got ${err.code} (${err.message})`);
    }
    console.log(`  PASS [denied as expected]: ${label} (SQLSTATE ${err.code})`);
  }
  if (!threw) throw new Error(`${label}: EXPECTED FAILURE BUT SUCCEEDED!`);
}

const owner = new pg.Client({ connectionString: ownerDirectUrl });
const app = new pg.Pool({ connectionString: appPooledUrl, max: 4 });
const music = new pg.Client({ connectionString: musicPooledUrl });
const ro = new pg.Client({ connectionString: readonlyPooledUrl });

await owner.connect();
await music.connect();
await ro.connect();

try {
  console.log('=== 1. Schema, Extensions & Seed Verification ===');
  const migCount = await owner.query('SELECT count(*)::int AS c FROM schema_migrations');
  assert.equal(migCount.rows[0].c, 18);
  const ext = await owner.query(`SELECT extname, extversion FROM pg_extension WHERE extname IN ('vector','pgcrypto','pg_trgm') ORDER BY extname`);
  console.log('  Extensions installed:', JSON.stringify(ext.rows));
  const vecRow = ext.rows.find((r) => r.extname === 'vector');
  assert.ok(vecRow && Number(vecRow.extversion.split('.')[1]) >= 8, 'pgvector >= 0.8 required');

  const tableCount = await owner.query(`SELECT count(*)::int AS c FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE'`);
  const cards = await owner.query('SELECT count(*)::int AS c FROM genre_cards');
  const rules = await owner.query('SELECT count(*)::int AS c FROM rules');
  console.log(`  PASS: ${tableCount.rows[0].c} tables, ${migCount.rows[0].c} migrations, ${cards.rows[0].c} genre_cards, ${rules.rows[0].c} rules`);
  assert.ok(cards.rows[0].c >= 4);
  assert.ok(rules.rows[0].c >= 15);

  console.log('=== 2. AC7 (wfdj_music denials) ===');
  await expectError(() => music.query('CREATE TABLE should_fail (id int)'), 'wfdj_music cannot DDL', '42501');
  await expectError(
    () => music.query(`INSERT INTO jobs (job_type, run_on, payload) VALUES ('sc_poll','ttt-ci','{}')`),
    'wfdj_music cannot INSERT jobs',
    '42501',
  );
  await expectError(() => music.query('SELECT * FROM oauth_tokens LIMIT 1'), 'wfdj_music cannot read oauth_tokens', '42501');
  await expectError(() => music.query('SELECT * FROM slack_messages LIMIT 1'), 'wfdj_music cannot read slack_messages', '42501');
  await expectError(() => music.query('SELECT * FROM embeddings LIMIT 1'), 'wfdj_music cannot read embeddings', '42501');

  console.log('=== 3. AC11 (wfdj_readonly denials & reads) ===');
  await expectError(() => ro.query('SELECT * FROM oauth_tokens LIMIT 1'), 'wfdj_readonly cannot read oauth_tokens', '42501');
  await expectError(() => ro.query('SELECT * FROM soundcloud_accounts LIMIT 1'), 'wfdj_readonly cannot read soundcloud_accounts', '42501');
  await expectError(() => ro.query('SELECT * FROM embeddings LIMIT 1'), 'wfdj_readonly cannot read embeddings', '42501');
  const roSongs = await ro.query('SELECT count(*)::int AS c FROM songs');
  console.log(`  PASS: wfdj_readonly read songs (${roSongs.rows[0].c} rows)`);

  console.log('=== 4. AC12 (Append-only triggers on all 6 tables) ===');
  for (const tbl of ['feedback_events', 'decision_log', 'post_stat_snapshots', 'provenance_events', 'learning_events', 'collab_events']) {
    await expectError(() => owner.query(`DELETE FROM ${tbl}`), `DELETE blocked on ${tbl}`, '55000');
  }

  console.log('=== 5. AC13 & AC14 (wfdj_music RLS on jobs & column grants on songs) ===');
  const tttJob = await app.query(
    `INSERT INTO jobs (job_type, run_on, payload, actor_type, actor_id) VALUES ('sc_poll','ttt-ci','{}','system','wfdj-watchdog') RETURNING id`,
  );
  const podJob = await app.query(
    `INSERT INTO jobs (job_type, run_on, payload, actor_type, actor_id) VALUES ('deconstruct_track','runpod','{}','system','wfdj-worker') RETURNING id`,
  );
  const rlsBlock = await music.query(`UPDATE jobs SET status='claimed' WHERE id=$1 RETURNING id`, [tttJob.rows[0].id]);
  assert.equal(rlsBlock.rowCount, 0, 'AC13: wfdj_music must NOT update run_on=ttt-ci jobs');
  console.log('  PASS [AC13]: wfdj_music blocked by RLS from updating run_on=ttt-ci job (0 rows affected)');

  const rlsAllow = await music.query(`UPDATE jobs SET status='claimed', claimed_by='pod-test' WHERE id=$1 RETURNING id`, [podJob.rows[0].id]);
  assert.equal(rlsAllow.rowCount, 1, 'wfdj_music must update run_on=runpod jobs');
  console.log('  PASS [AC13]: wfdj_music updated run_on=runpod job cleanly');

  const song = await app.query(`INSERT INTO songs (title, artist) VALUES ('Test Bass', 'WFDJ') RETURNING id`);
  await expectError(
    () => music.query(`UPDATE songs SET progression_status='in_library' WHERE id=$1`, [song.rows[0].id]),
    'AC14: wfdj_music cannot update songs.progression_status',
    '42501',
  );
  const hydOk = await music.query(`UPDATE songs SET hydration_status='hydrated' WHERE id=$1 RETURNING id`, [song.rows[0].id]);
  assert.equal(hydOk.rowCount, 1);
  console.log('  PASS [AC14]: wfdj_music updated songs.hydration_status cleanly');

  console.log('=== 6. B1 (Single-active GPU session lock) & B8 (commercial_track CHECK) ===');
  await owner.query(`UPDATE gpu_sessions SET status='off' WHERE status IN ('starting','on','draining','stopping')`);
  await app.query(`INSERT INTO gpu_sessions (status, pod_name, started_by_actor_type, started_by_actor_id) VALUES ('starting','wfdj-studio-test1','curator','U1')`);
  await expectError(
    () => app.query(`INSERT INTO gpu_sessions (status, pod_name, started_by_actor_type, started_by_actor_id) VALUES ('starting','wfdj-studio-test2','curator','U2')`),
    'B1: second active gpu_sessions row blocked',
    '23505',
  );
  const ps = await app.query(`INSERT INTO planning_sessions (goal, actor_type, actor_id, status) VALUES ('test bass drop','curator','U1','planned') RETURNING id`);
  await expectError(
    () => app.query(`INSERT INTO generations (planning_session_id, status, commercial_track, actor_type, actor_id) VALUES ($1,'succeeded','unknown','agent','qwen_dsh')`, [ps.rows[0].id]),
    'B8: generations status=succeeded with commercial_track=unknown blocked',
    '23514',
  );

  console.log('=== 7. A-16 (pgvector hnsw.iterative_scan + 200-job concurrent SKIP LOCKED over Neon pooler) ===');
  const vecZero = '[' + new Array(1536).fill(0).join(',') + ']';
  const ragClient = await app.connect();
  try {
    await ragClient.query('BEGIN');
    await ragClient.query('SET LOCAL hnsw.ef_search = 100');
    await ragClient.query('SET LOCAL hnsw.iterative_scan = relaxed_order');
    const ragRes = await ragClient.query(
      `SELECT e.id FROM embeddings e ORDER BY e.embedding <=> $1::vector LIMIT 5`,
      [vecZero],
    );
    await ragClient.query('COMMIT');
    console.log(`  PASS [A-16 pgvector]: hnsw.iterative_scan=relaxed_order executed cleanly (${ragRes.rowCount} rows)`);
  } finally {
    ragClient.release();
  }

  // Insert 200 pending jobs and claim concurrently with 2 parallel worker loops over Neon pooler
  const N = 200;
  await app.query(
    `INSERT INTO jobs (job_type, run_on, priority, payload, actor_type, actor_id)
     SELECT 'ingest_track', 'ttt-ci', 100, jsonb_build_object('seq', g), 'system', 'test'
     FROM generate_series(1, $1) g`,
    [N],
  );
  const claimSql = `
    UPDATE jobs j
    SET status = 'claimed', claimed_by = $1, claimed_at = now(), heartbeat_at = now(), progress_at = now(),
        lease_expires_at = now() + interval '120 seconds',
        deadline_at = now() + make_interval(secs => max_runtime_sec(j.job_type)),
        attempts = attempts + 1, updated_at = now()
    WHERE j.id = (
      SELECT id FROM jobs
      WHERE run_on = 'ttt-ci' AND status = 'pending' AND run_after <= now() AND job_type = 'ingest_track'
      ORDER BY priority ASC, created_at ASC
      FOR UPDATE SKIP LOCKED
      LIMIT 1
    )
    RETURNING id`;

  async function drainWorker(workerName) {
    const claimed = [];
    while (true) {
      const r = await app.query(claimSql, [workerName]);
      if (r.rowCount === 0) break;
      claimed.push(r.rows[0].id);
    }
    return claimed;
  }

  const [c1, c2] = await Promise.all([drainWorker('w1'), drainWorker('w2')]);
  const all = [...c1, ...c2];
  const unique = new Set(all);
  assert.equal(all.length, N, `Expected ${N} claims, got ${all.length}`);
  assert.equal(unique.size, N, `DOUBLE CLAIM DETECTED! ${all.length} vs ${unique.size}`);
  console.log(`  PASS [A-16 SKIP LOCKED]: w1=${c1.length}, w2=${c2.length}, total=${all.length}, unique=${unique.size} (0 double claims over Neon pooler!)`);

  console.log('\nALL LIVE NEON POSTGRES 18.7 ACCEPTANCE TESTS PASSED!');
} finally {
  await owner.end();
  await app.end();
  await music.end();
  await ro.end();
}
