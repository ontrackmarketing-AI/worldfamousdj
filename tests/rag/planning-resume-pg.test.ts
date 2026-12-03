import assert from 'node:assert/strict';
import { test } from 'node:test';
import pg from 'pg';
import { claimPlanningResume, transitionPlanningResume } from '../../src/worker/handlers/make-plan.js';
import { withTransaction } from '../../src/shared/db.js';

const url = process.env.TEST_APP_DATABASE_URL_DIRECT;
test('Postgres claims once, preserves decisions through retry, and creates one generation', {skip: !url}, async () => {
  const pool = new pg.Pool({connectionString: url, max: 5});
  try {
    const jobs = await pool.query<{id:string}>(`INSERT INTO jobs (job_type, status, run_on, actor_type, actor_id)
      VALUES ('make_plan', 'running', 'ttt-ci', 'curator', 'U_TEST'),
             ('make_plan', 'running', 'ttt-ci', 'curator', 'U_TEST') RETURNING id`);
    const [jobA, jobB] = jobs.rows.map(row => row.id);
    const session = await pool.query<{id:string}>(`INSERT INTO planning_sessions
      (goal, actor_type, actor_id, status, context) VALUES ('fixture', 'curator', 'U_TEST', 'awaiting_confirm', '{"keptAssets":["fixture"]}'::jsonb) RETURNING id`);
    const sessionId = session.rows[0]!.id;
    await pool.query(`INSERT INTO decision_log (planning_session_id, decision_type, summary, actor_type, actor_id)
      VALUES ($1, 'plan', 'original decision', 'curator', 'U_TEST')`, [sessionId]);
    const base = {sessionId, actorId:'U_TEST', kind:'jev_degraded' as const,
      previousStatus:'awaiting_confirm' as const, jevDegraded:true};
    const results = await Promise.all([claimPlanningResume(pool,{...base,jobId:jobA!}),claimPlanningResume(pool,{...base,jobId:jobB!})]);
    assert.equal(results.filter(Boolean).length, 1);
    const winner = results[0] ? jobA! : jobB!;
    assert.equal(await claimPlanningResume(pool,{...base,jobId:winner}), true);
    const entries = await pool.query<{summary:string;actor_id:string}>('SELECT summary, actor_id FROM decision_log WHERE planning_session_id=$1 ORDER BY created_at', [sessionId]);
    assert.equal(entries.rowCount, 2);
    assert.equal(entries.rows.filter(row => row.summary === 'original decision').length, 1);
    assert.ok(entries.rows.some(row => row.summary.includes('Curator override') && row.actor_id === 'U_TEST'));
    const complete = () => withTransaction(pool, async client => {
      const won = await transitionPlanningResume(client, [sessionId, '{}', false, null, null, [], [], null, true, winner]);
      if (won) await client.query(`INSERT INTO generations (planning_session_id, actor_type, actor_id) VALUES ($1, 'curator', 'U_TEST')`, [sessionId]);
      return won;
    });
    const completed = await Promise.all([complete(), complete()]);
    assert.equal(completed.filter(Boolean).length, 1);
    const generationCount = await pool.query<{n:number}>('SELECT count(*)::int AS n FROM generations WHERE planning_session_id=$1', [sessionId]);
    assert.equal(generationCount.rows[0]!.n, 1);
    assert.equal(await claimPlanningResume(pool,{...base,jobId:winner}), false);
  } finally { await pool.end(); }
});
