import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import pg from 'pg';
import { createLogger, loadWatchdogConfig, loadWorkerConfig } from '../../src/shared/index.js';
import { RunPodApiError, StubRunPodClient, StubTailscaleOAuthClient } from '../../src/worker/clients/runpod.js';
import { ensureGpuSession } from '../../src/worker/gpu-session.js';
import { GpuWatchdog } from '../../src/watchdog/gpu-watchdog.js';

const url = process.env.TEST_TRIAL_DATABASE_URL;
test('trial provisioning binds one target and applies watchdog and pod-guard caps', { skip: !url }, async () => {
  const pool = new pg.Pool({ connectionString: url });
  const sessionId = randomUUID();
  try {
    const target = (await pool.query<{id:string}>(`INSERT INTO jobs(job_type,run_on,status)
      VALUES ('deconstruct_track','runpod','pending') RETURNING id`)).rows[0]!.id;
    const runpod = new StubRunPodClient();
    const deps = { pool, runpod, tailscale: new StubTailscaleOAuthClient(),
      cfg: loadWorkerConfig({WFDJ_STUB:'1'}), logger: createLogger('trial-fixture', {level:'error', stream:() => undefined}),
      now: () => new Date('2026-12-01T18:00:00Z'), sleep: async () => undefined,
      generateSessionId: () => sessionId };
    const result = await ensureGpuSession(deps, {actorType:'curator', actorId:'U_TEST'}, 'music_start', {targetJobId:target});
    assert.equal(result.ok, true);
    assert.equal(result.session.id, sessionId);
    assert.equal(result.session.trial_target_job_id, target);
    assert.equal(result.session.hard_cap_minutes, 30);
    assert.equal(new Date(result.session.hard_cap_at!).getTime() - new Date(result.session.started_at).getTime(), 30 * 60_000);
    const env = runpod.getCreatedEnv(result.session.pod_id!)!;
    assert.equal(env.WFDJ_TRIAL_JOB_ID, target);
    assert.equal(env.POD_GUARD_MAX_UPTIME_MIN, '30');
    const replay = await ensureGpuSession(deps, {actorType:'curator', actorId:'U_TEST'}, 'music_start', {targetJobId:target});
    assert.equal(replay.ok, false);
    assert.equal(runpod.getCreateCalls().length, 1);
    const capTime = new Date(result.session.hard_cap_at!);
    await pool.query("UPDATE gpu_sessions SET status='on',pod_heartbeat_at=$2 WHERE id=$1", [sessionId, capTime]);
    const watchdog = new GpuWatchdog({pool, runpod, cfg:loadWatchdogConfig({WFDJ_STUB:'1'}),
      logger:deps.logger, now:() => capTime, sleep:async () => undefined});
    const stop = await watchdog.reconcileActiveSession(capTime);
    assert.equal(stop.action, 'stopping_started');
    assert.equal(stop.stopReason, 'hard_cap');
  } finally {
    await pool.query("UPDATE gpu_sessions SET status='off', pod_id=NULL WHERE id=$1 AND NOT trial_release_safe", [sessionId]);
    await pool.end();
  }
});

test('trial refuses provisioning if its target changes during preflight', {skip: !url}, async () => {
  const pool = new pg.Pool({connectionString: url});
  const sessionId = randomUUID();
  try {
    const target = (await pool.query<{id:string}>(`INSERT INTO jobs(job_type,run_on,status)
      VALUES ('deconstruct_track','runpod','pending') RETURNING id`)).rows[0]!.id;
    const runpod = new StubRunPodClient();
    const result = await ensureGpuSession({pool, runpod,
      tailscale:{mintStudioAuthKey: async () => { await pool.query("UPDATE jobs SET status='cancelled' WHERE id=$1", [target]); return 'fixture'; }},
      cfg:loadWorkerConfig({WFDJ_STUB:'1'}), logger:createLogger('trial-fixture', {level:'error', stream:() => undefined}),
      now:() => new Date('2026-12-01T18:00:00Z'), sleep:async () => undefined, generateSessionId:() => sessionId},
      {actorType:'curator', actorId:'U_TEST'}, 'music_start', {targetJobId:target});
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'session_aborted');
    assert.equal(runpod.getCreateCalls().length, 0);
  } finally {
    await pool.query("UPDATE gpu_sessions SET status='off', pod_id=NULL WHERE id=$1 AND NOT trial_release_safe", [sessionId]);
    await pool.end();
  }
});

test('only a definite stockout releases a trial reservation; ambiguous create remains locked', {skip: !url}, async () => {
  const pool = new pg.Pool({connectionString:url});
  const ids = [randomUUID(), randomUUID(), randomUUID()];
  try {
    const target = (await pool.query<{id:string}>("INSERT INTO jobs(job_type,run_on,status) VALUES ('deconstruct_track','runpod','pending') RETURNING id")).rows[0]!.id;
    const cfg = loadWorkerConfig({WFDJ_STUB:'1', RUNPOD_STOCK_RETRY_MAX:'0'});
    const logger = createLogger('trial-fixture', {level:'error', stream:() => undefined});
    const base = {pool, cfg, logger, tailscale:new StubTailscaleOAuthClient(),
      now:() => new Date('2026-12-01T18:00:00Z'), sleep:async () => undefined};
    const actor = {actorType:'curator' as const, actorId:'U_TEST'};
    const soldOut = new StubRunPodClient({stockoutCount:1});
    const first = await ensureGpuSession({...base, runpod:soldOut, generateSessionId:() => ids[0]!}, actor, 'music_start', {targetJobId:target});
    assert.equal(first.ok, false);
    assert.equal(first.reason, 'stockout');
    const saved = await pool.query<{trial_release_safe:boolean}>('SELECT trial_release_safe FROM gpu_sessions WHERE id=$1', [ids[0]]);
    assert.equal(saved.rows[0]!.trial_release_safe, true);
    const available = new StubRunPodClient();
    const second = await ensureGpuSession({...base, runpod:available, generateSessionId:() => ids[1]!}, actor, 'music_start', {targetJobId:target});
    assert.equal(second.ok, true);
    assert.ok([...soldOut.getCreateCalls(), ...available.getCreateCalls()].every(call =>
      call.gpuTypeId === 'NVIDIA RTX PRO 6000 Blackwell Server Edition'));
    await pool.query("UPDATE gpu_sessions SET status='off',pod_id=NULL WHERE id=$1", [ids[1]]);

    const uncertainTarget = (await pool.query<{id:string}>("INSERT INTO jobs(job_type,run_on,status) VALUES ('deconstruct_track','runpod','pending') RETURNING id")).rows[0]!.id;
    const ambiguous = new StubRunPodClient({onBeforeCreate:() => { throw new RunPodApiError('conflict', {status:409, body:'conflict'}); }});
    const unknown = await ensureGpuSession({...base, runpod:ambiguous, generateSessionId:() => ids[2]!}, actor, 'music_start', {targetJobId:uncertainTarget});
    assert.equal(unknown.ok, false);
    const held = await pool.query<{status:string;trial_release_safe:boolean}>('SELECT status,trial_release_safe FROM gpu_sessions WHERE id=$1', [ids[2]]);
    assert.deepEqual(held.rows[0], {status:'starting', trial_release_safe:false});
    const retry = await ensureGpuSession({...base, runpod:ambiguous}, actor, 'music_start', {targetJobId:uncertainTarget});
    assert.equal(retry.ok, false);
    assert.equal(ambiguous.getCreateCalls().length, 1);
  } finally {
    await pool.query("UPDATE gpu_sessions SET status='off',pod_id=NULL WHERE id=ANY($1::uuid[]) AND NOT trial_release_safe", [ids]);
    await pool.end();
  }
});
