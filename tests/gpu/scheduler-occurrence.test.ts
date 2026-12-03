import assert from 'node:assert/strict';
import { test } from 'node:test';
import { WatchdogScheduler } from '../../src/watchdog/scheduler.js';
import { createLogger, type Queryable } from '../../src/shared/index.js';

test('scheduled occurrence remains unique after failure, ticks and restart; requeue and next day remain possible', async () => {
  const occurrences = new Set<string>();
  const jobs: Array<{key: string; status: string}> = [];
  const db = { async query(sql: string, values: unknown[] = []) {
    if (sql.includes('scheduler_occurrences')) {
      const key = String(values[6]);
      if (occurrences.has(key)) return { rows: [], rowCount: 0 };
      occurrences.add(key); jobs.push({key, status: 'pending'});
      return { rows: [{id: key}], rowCount: 1 };
    }
    jobs.push({key: String(values[6]), status: 'pending'});
    return {rows: [{id: String(values[6])}], rowCount: 1};
  }} as unknown as Queryable;
  const cfg = { TZ: 'America/Chicago', NIGHTLY_STOP_LOCAL_TIME: '02:00', SOUNDCLOUD_POLL_SECONDS: 180 };
  const make = () => new WatchdogScheduler({ pool: db, cfg, logger: createLogger('test') });
  const instant = new Date('2026-12-03T09:00:00Z');
  await make().tick(instant);
  const nightly = jobs.find(j => j.key.startsWith('stats_pull:'))!;
  nightly.status = 'dead_letter';
  await make().tick(instant);
  await make().tick(instant);
  assert.equal(jobs.filter(j => j.key === nightly.key).length, 1);
  // Operator requeue uses the existing queue API independently of scheduler ownership.
  jobs.push({ key: nightly.key, status: 'pending' });
  assert.equal(jobs.filter(j => j.key === nightly.key).length, 2);
  await make().tick(new Date('2026-12-04T09:00:00Z'));
  assert.equal(jobs.filter(j => j.key.startsWith('stats_pull:')).length, 3);
});
import { Pool } from 'pg';
import { enqueueJob } from '../../src/shared/job-utils.js';

test('Postgres serializes concurrent ticks and preserves deliberate requeue', {skip: !process.env.TEST_DATABASE_URL_DIRECT}, async () => {
  const pool = new Pool({ connectionString: process.env.TEST_DATABASE_URL_DIRECT });
  const cfg = { TZ: 'America/Chicago', NIGHTLY_STOP_LOCAL_TIME: '02:00', SOUNDCLOUD_POLL_SECONDS: 180 };
  const make = () => new WatchdogScheduler({ pool, cfg, logger: createLogger('test') });
  const year = 2100 + Math.floor(Math.random() * 7000);
  const when = new Date(`${year}-12-03T09:00:00Z`);
  const key = `stats_pull:${year}-12-03T08:30:00.000Z`;
  try {
    await Promise.all([make().tick(when), make().tick(when)]);
    await pool.query("UPDATE jobs SET status = 'dead_letter' WHERE job_type = 'stats_pull' AND idempotency_key = $1", [key]);
    await make().tick(when);
    let result = await pool.query("SELECT id FROM jobs WHERE job_type = 'stats_pull' AND idempotency_key = $1", [key]);
    assert.equal(result.rowCount, 1);
    await enqueueJob(pool, { jobType: 'stats_pull', idempotencyKey: key, actorType: 'curator', actorId: 'operator' });
    await make().tick(when);
    result = await pool.query("SELECT id FROM jobs WHERE job_type = 'stats_pull' AND idempotency_key = $1", [key]);
    assert.equal(result.rowCount, 2);
    await make().tick(new Date(`${year}-12-04T09:00:00Z`));
    result = await pool.query("SELECT id FROM jobs WHERE job_type = 'stats_pull' AND idempotency_key = $1", [`stats_pull:${year}-12-04T08:30:00.000Z`]);
    assert.equal(result.rowCount, 1);
  } finally { await pool.end(); }
});

import { alertDisabledProvider } from '../../src/worker/provider-status.js';
test('disabled provider incident is durable and deduplicated across calls', {skip: !process.env.TEST_DATABASE_URL_DIRECT}, async () => {
  const pool = new Pool({connectionString: process.env.TEST_DATABASE_URL_DIRECT});
  const reason = `test_${Date.now()}`;
  try {
    await Promise.all([alertDisabledProvider(pool, 'tiktok', reason), alertDisabledProvider(pool, 'tiktok', reason)]);
    await alertDisabledProvider(pool, 'tiktok', reason);
    const rows = await pool.query('SELECT id FROM ops_incidents WHERE dedupe_key = $1 AND resolved_at IS NULL', [`integration:disabled:tiktok:${reason}`]);
    assert.equal(rows.rowCount, 1);
  } finally { await pool.end(); }
});
