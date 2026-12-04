import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import pg from 'pg';
import { createLogger, loadWatchdogConfig, loadWorkerConfig } from '../../src/shared/index.js';
import { RunPodApiError, StubRunPodClient, StubTailscaleOAuthClient } from '../../src/worker/clients/runpod.js';
import { ensureGpuSession } from '../../src/worker/gpu-session.js';
import { GpuWatchdog } from '../../src/watchdog/gpu-watchdog.js';
import { APPROVED_TRIAL_MASTER_SHA256 } from '../../src/worker/trial-preflight.js';
import { DeconstructTransferLoop } from '../../src/worker/deconstruct-transfer.js';
import type { MediaStore } from '../../src/shared/index.js';

const url = process.env.TEST_TRIAL_DATABASE_URL;
async function fixture(pool:pg.Pool) {
  const uri = `r2://fixture/${randomUUID()}.wav`;
  const song = (await pool.query<{id:string}>(`INSERT INTO songs(title,master_uri,master_sha256,master_source)
    VALUES ('trial provision fixture',$1,$2,'own_recording') RETURNING id`, [uri,APPROVED_TRIAL_MASTER_SHA256])).rows[0]!.id;
  const source = (await pool.query<{id:string}>(`INSERT INTO source_events(source_kind,actor_type,actor_id,song_id,payload)
    VALUES ('slack_file','curator','U_TEST',$1,'{"file_id":"fixture"}'::jsonb) RETURNING id`, [song])).rows[0]!.id;
  await pool.query(`INSERT INTO media_objects(uri,sha256,bytes,kind,owner_table,owner_id,uploaded_by)
    VALUES ($1,$2,1,'master','songs',$3,'fixture')`, [uri,APPROVED_TRIAL_MASTER_SHA256,song]);
  const job = async () => (await pool.query<{id:string}>(`INSERT INTO jobs(job_type,run_on,status,payload)
    VALUES ('deconstruct_track','runpod','pending',$1::jsonb) RETURNING id`,
    [JSON.stringify({song_id:song,master_uri:uri,master_sha256:APPROVED_TRIAL_MASTER_SHA256})])).rows[0]!.id;
  const binding = (targetJobId:string, approvalRefSha256:string = randomUUID().replaceAll('-','').repeat(2)) =>
    ({targetJobId,masterSha256:APPROVED_TRIAL_MASTER_SHA256,sourceEventId:source,approvalRefSha256, imageRef:`ghcr.io/ontrackmarketing-ai/wfdj-pro6000-qwen-dsh@sha256:${'b'.repeat(64)}`, imageBytes:42_780_704_256, diskGb:60, diskHourlyUsd:0.01});
  return {song,job,binding};
}
test('trial provisioning binds one target and applies watchdog and pod-guard caps', { skip: !url }, async () => {
  const pool = new pg.Pool({ connectionString: url });
  const sessionId = randomUUID();
  let song: string | undefined;
  try {
    const f = await fixture(pool); song=f.song; const target=await f.job(); const trial=f.binding(target);
    const runpod = new StubRunPodClient();
    const deps = { pool, runpod, tailscale: new StubTailscaleOAuthClient(),
      cfg: loadWorkerConfig({WFDJ_STUB:'1'}), logger: createLogger('trial-fixture', {level:'error', stream:() => undefined}),
      now: () => new Date(), sleep: async () => undefined,
      generateSessionId: () => sessionId };
    const missing = await ensureGpuSession({...deps, cfg:{...deps.cfg, WFDJ_VITAL_ARCHIVE_SHA256:undefined}}, {actorType:'curator', actorId:'U_TEST'}, 'music_start', trial);
    assert.equal(missing.ok, false);
    assert.equal(runpod.getCreateCalls().length, 0);
    const result = await ensureGpuSession(deps, {actorType:'curator', actorId:'U_TEST'}, 'music_start', trial);
    assert.equal(result.ok, true);
    assert.equal(result.session.id, sessionId);
    assert.equal(result.session.trial_target_job_id, target);
    assert.equal(result.session.hard_cap_minutes, 30);
    assert.equal(new Date(result.session.hard_cap_at!).getTime() - new Date(result.session.started_at).getTime(), 30 * 60_000);
    const env = runpod.getCreatedEnv(result.session.pod_id!)!;
    assert.equal(env.WFDJ_TRIAL_JOB_ID, target);
    assert.equal(env.WFDJ_VITAL_ARCHIVE_SHA256, 'a'.repeat(64));
    assert.equal(env.POD_GUARD_MAX_UPTIME_MIN, '25');
    const replay = await ensureGpuSession(deps, {actorType:'curator', actorId:'U_TEST'}, 'music_start', trial);
    assert.equal(replay.ok, false);
    const otherTarget = await f.job();
    const reusedApproval = await ensureGpuSession(deps, {actorType:'curator', actorId:'U_TEST'}, 'music_start',
      {...trial, targetJobId:otherTarget});
    assert.equal(reusedApproval.ok, false);
    assert.equal(runpod.getCreateCalls().length, 1);
    const capTime = new Date(new Date(result.session.hard_cap_at!).getTime() - 5 * 60_000);
    await pool.query("UPDATE gpu_sessions SET status='starting',pod_heartbeat_at=$2 WHERE id=$1", [sessionId, capTime]);
    const watchdog = new GpuWatchdog({pool, runpod, cfg:loadWatchdogConfig({WFDJ_STUB:'1'}),
      logger:deps.logger, now:() => capTime, sleep:async () => undefined});
    const stop = await watchdog.reconcileActiveSession(capTime);
    assert.equal(stop.action, 'stopping_started');
    assert.equal(stop.stopReason, 'hard_cap');
    assert.equal((await pool.query('SELECT status FROM gpu_sessions WHERE id=$1',[sessionId])).rows[0].status,'stopping');
    assert.equal((await watchdog.reconcileActiveSession(capTime)).action,'stopped_verified');
    assert.equal(await runpod.getPod(result.session.pod_id!),null);
  } finally {
    await pool.query("UPDATE gpu_sessions SET status='off', pod_id=NULL WHERE id=$1 AND NOT trial_release_safe", [sessionId]);
    if (song) await pool.query('UPDATE songs SET deleted_at=now() WHERE id=$1',[song]);
    await pool.end();
  }
});

test('trial refuses provisioning if its target changes during preflight', {skip: !url}, async () => {
  const pool = new pg.Pool({connectionString: url});
  const sessionId = randomUUID();
  let song: string | undefined;
  try {
    const f=await fixture(pool); song=f.song; const target=await f.job();
    const runpod = new StubRunPodClient();
    const result = await ensureGpuSession({pool, runpod,
      tailscale:{mintStudioAuthKey: async () => { await pool.query("UPDATE jobs SET status='cancelled' WHERE id=$1", [target]); return 'fixture'; }},
      cfg:loadWorkerConfig({WFDJ_STUB:'1'}), logger:createLogger('trial-fixture', {level:'error', stream:() => undefined}),
      now:() => new Date(), sleep:async () => undefined, generateSessionId:() => sessionId},
      {actorType:'curator', actorId:'U_TEST'}, 'music_start', f.binding(target));
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'session_aborted');
    assert.equal(runpod.getCreateCalls().length, 0);
  } finally {
    await pool.query("UPDATE gpu_sessions SET status='off', pod_id=NULL WHERE id=$1 AND NOT trial_release_safe", [sessionId]);
    if (song) await pool.query('UPDATE songs SET deleted_at=now() WHERE id=$1',[song]);
    await pool.end();
  }
});

test('only a definite stockout releases a trial reservation; ambiguous create remains locked', {skip: !url}, async () => {
  const pool = new pg.Pool({connectionString:url});
  const ids = [randomUUID(), randomUUID(), randomUUID()];
  let song: string | undefined;
  try {
    const f=await fixture(pool); song=f.song; const target=await f.job(); const trial=f.binding(target);
    const cfg = loadWorkerConfig({WFDJ_STUB:'1', RUNPOD_STOCK_RETRY_MAX:'0'});
    const logger = createLogger('trial-fixture', {level:'error', stream:() => undefined});
    const base = {pool, cfg, logger, tailscale:new StubTailscaleOAuthClient(),
      now:() => new Date(), sleep:async () => undefined};
    const actor = {actorType:'curator' as const, actorId:'U_TEST'};
    const soldOut = new StubRunPodClient({stockoutCount:1});
    const first = await ensureGpuSession({...base, runpod:soldOut, generateSessionId:() => ids[0]!}, actor, 'music_start', trial);
    assert.equal(first.ok, false);
    assert.equal(first.reason, 'stockout');
    const saved = await pool.query<{trial_release_safe:boolean}>('SELECT trial_release_safe FROM gpu_sessions WHERE id=$1', [ids[0]]);
    assert.equal(saved.rows[0]!.trial_release_safe, true);
    const available = new StubRunPodClient();
    const second = await ensureGpuSession({...base, runpod:available, generateSessionId:() => ids[1]!}, actor, 'music_start', trial);
    assert.equal(second.ok, true);
    assert.ok([...soldOut.getCreateCalls(), ...available.getCreateCalls()].every(call =>
      call.gpuTypeId === 'NVIDIA RTX PRO 6000 Blackwell Server Edition'));
    await pool.query("UPDATE gpu_sessions SET status='off',pod_id=NULL WHERE id=$1", [ids[1]]);

    const uncertainTarget = await f.job(); const uncertainTrial=f.binding(uncertainTarget);
    const ambiguous = new StubRunPodClient({onBeforeCreate:() => { throw new RunPodApiError('conflict', {status:409, body:'conflict'}); }});
    const unknown = await ensureGpuSession({...base, runpod:ambiguous, generateSessionId:() => ids[2]!}, actor, 'music_start', uncertainTrial);
    assert.equal(unknown.ok, false);
    const held = await pool.query<{status:string;trial_release_safe:boolean}>('SELECT status,trial_release_safe FROM gpu_sessions WHERE id=$1', [ids[2]]);
    assert.deepEqual(held.rows[0], {status:'starting', trial_release_safe:false});
    const retry = await ensureGpuSession({...base, runpod:ambiguous}, actor, 'music_start', uncertainTrial);
    assert.equal(retry.ok, false);
    assert.equal(ambiguous.getCreateCalls().length, 1);
    const now = new Date();
    await pool.query('UPDATE gpu_sessions SET stop_requested_at=$2 WHERE id=$1', [ids[2], now]);
    const watchdog = new GpuWatchdog({pool, runpod:ambiguous, cfg:loadWatchdogConfig({WFDJ_STUB:'1'}),
      logger, now:() => now, sleep:async () => undefined});
    assert.equal((await watchdog.reconcileActiveSession(now)).action, 'stopping_started');
    assert.equal((await watchdog.reconcileActiveSession(now)).action, 'stop_unverified');
    const stillHeld = (await pool.query('SELECT status,stop_verified_at FROM gpu_sessions WHERE id=$1',[ids[2]])).rows[0];
    assert.deepEqual(stillHeld,{status:'stopping',stop_verified_at:null});

    const lateProvider = new StubRunPodClient();
    const latePod = await lateProvider.createPod(ambiguous.getCreateCalls()[0]!);
    const lateWatchdog = new GpuWatchdog({pool,runpod:lateProvider,cfg:loadWatchdogConfig({WFDJ_STUB:'1'}),
      logger,now:() => now,sleep:async () => undefined});
    assert.equal((await lateWatchdog.reconcileActiveSession(now)).action,'stopped_verified');
    assert.equal(await lateProvider.getPod(latePod.id),null);
  } finally {
    await pool.query("UPDATE gpu_sessions SET status='off',pod_id=NULL WHERE id=ANY($1::uuid[]) AND NOT trial_release_safe", [ids]);
    if (song) await pool.query('UPDATE songs SET deleted_at=now() WHERE id=$1',[song]);
    await pool.end();
  }
});

test('manual stop during provider lookup prevents dedicated allocation', {skip: !url}, async () => {
  const pool = new pg.Pool({connectionString:url});
  const sessionId = randomUUID();
  let song: string | undefined;
  try {
    const f = await fixture(pool); song = f.song;
    const runpod = new StubRunPodClient();
    runpod.listPods = async () => {
      await pool.query('UPDATE gpu_sessions SET stop_requested_at=now() WHERE id=$1',[sessionId]);
      return [];
    };
    const result = await ensureGpuSession({pool,runpod,tailscale:new StubTailscaleOAuthClient(),
      cfg:loadWorkerConfig({WFDJ_STUB:'1'}), logger:createLogger('trial-fixture',{level:'error',stream:() => undefined}),
      now:() => new Date(), generateSessionId:() => sessionId},
    {actorType:'curator',actorId:'U_TEST'}, 'music_start', f.binding(await f.job()));
    assert.equal(result.ok,false);
    assert.equal(runpod.getCreateCalls().length,0);
  } finally {
    await pool.query("UPDATE gpu_sessions SET status='off' WHERE id=$1 AND NOT trial_release_safe",[sessionId]);
    if (song) await pool.query('UPDATE songs SET deleted_at=now() WHERE id=$1',[song]);
    await pool.end();
  }
});

test('provider response above the approved rate is terminated and held for verification', {skip: !url}, async () => {
  const pool = new pg.Pool({connectionString:url});
  const sessionId = randomUUID();
  let song: string | undefined;
  try {
    const f=await fixture(pool); song=f.song; const target=await f.job();
    const runpod = new StubRunPodClient();
    const get = runpod.getPod.bind(runpod);
    runpod.getPod = async id => { const pod=await get(id); return pod ? {...pod, costPerHr:3} : null; };
    const result = await ensureGpuSession({pool,runpod,tailscale:new StubTailscaleOAuthClient(),
      cfg:loadWorkerConfig({WFDJ_STUB:'1'}),logger:createLogger('trial-fixture',{level:'error',stream:() => undefined}),
      now:() => new Date(),sleep:async () => undefined,generateSessionId:() => sessionId},
      {actorType:'curator',actorId:'U_TEST'},'music_start',f.binding(target));
    assert.equal(result.ok,false);
    assert.equal(result.reason,'session_aborted');
    assert.equal(runpod.getTerminateCalls().length,1);
    const row = await pool.query<{status:string;trial_release_safe:boolean}>('SELECT status,trial_release_safe FROM gpu_sessions WHERE id=$1',[sessionId]);
    assert.deepEqual(row.rows[0],{status:'stopping',trial_release_safe:false});
  } finally {
    await pool.query("UPDATE gpu_sessions SET status='off',pod_id=NULL WHERE id=$1 AND NOT trial_release_safe",[sessionId]);
    if (song) await pool.query('UPDATE songs SET deleted_at=now() WHERE id=$1',[song]);
    await pool.end();
  }
});

test('transfer signer withholds URLs if the trial source is revoked after claim', {skip: !url}, async () => {
  const pool = new pg.Pool({connectionString:url});
  let song: string | undefined;
  let session: string | undefined;
  try {
    const f=await fixture(pool); song=f.song; const target=await f.job(); const trial=f.binding(target);
    session=(await pool.query<{id:string}>(`INSERT INTO gpu_sessions(status,trial_target_job_id,trial_master_sha256,
      trial_source_event_id,trial_approval_ref_sha256,trial_image_ref,trial_image_bytes,trial_disk_gb,trial_disk_hourly_usd,trial_scope_verified_at,hard_cap_minutes,hard_cap_at)
      VALUES ('starting',$1,$2,$3,$4,$5,$6,$7,$8,now(),30,now()+interval '30 minutes') RETURNING id`,
      [target,trial.masterSha256,trial.sourceEventId,trial.approvalRefSha256,trial.imageRef,trial.imageBytes,trial.diskGb,trial.diskHourlyUsd])).rows[0]!.id;
    await pool.query(`UPDATE jobs SET status='running',claimed_by='fixture-worker',gpu_session_id=$2,
      attempts=1,lease_expires_at=now()+interval '5 minutes' WHERE id=$1`,[target,session]);
    const request=(await pool.query<{id:string}>(`INSERT INTO deconstruct_transfer_requests
      (job_id,worker_id,session_id,attempt,secret_hash) VALUES ($1,'fixture-worker',$2,1,digest('fixture','sha256')) RETURNING id`,
      [target,session])).rows[0]!.id;
    await pool.query("UPDATE songs SET master_source='other' WHERE id=$1",[song]);
    let signCalls=0;
    const store={presignGet:async()=>{signCalls++;return 'https://fixture';},
      presignPut:async()=>{signCalls++;return 'https://fixture';}} as unknown as MediaStore;
    await new DeconstructTransferLoop(pool,store,createLogger('trial-fixture',{level:'error',stream:()=>undefined}),'wfdj-media').tick();
    const response=await pool.query<{response:{error?:string}}>('SELECT response FROM deconstruct_transfer_requests WHERE id=$1',[request]);
    assert.match(response.rows[0]!.response.error ?? '',/invalid or unavailable/);
    assert.equal(signCalls,0);
  } finally {
    if (session) await pool.query("UPDATE gpu_sessions SET status='off' WHERE id=$1",[session]);
    if (song) await pool.query('UPDATE songs SET deleted_at=now() WHERE id=$1',[song]);
    await pool.end();
  }
});

test('simultaneous starts create at most one dedicated pod', {skip: !url}, async () => {
  const pool = new pg.Pool({connectionString:url});
  let song: string | undefined;
  const ids = [randomUUID(), randomUUID()];
  try {
    const f = await fixture(pool); song = f.song;
    const target = await f.job();
    const runpod = new StubRunPodClient();
    const base = {pool, runpod, tailscale:new StubTailscaleOAuthClient(),
      cfg:loadWorkerConfig({WFDJ_STUB:'1'}), logger:createLogger('trial-race', {level:'error', stream:() => undefined}),
      now:() => new Date(), sleep:async () => undefined};
    const results = await Promise.all(ids.map(id => ensureGpuSession({...base, generateSessionId:() => id},
      {actorType:'curator', actorId:'U_TEST'}, 'music_start', f.binding(target))));
    assert.equal(results.filter(result => result.ok).length, 1);
    assert.equal(runpod.getCreateCalls().length, 1);
  } finally {
    await pool.query("UPDATE gpu_sessions SET status='off', pod_id=NULL WHERE id=ANY($1::uuid[])", [ids]);
    if (song) await pool.query('UPDATE songs SET deleted_at=now() WHERE id=$1', [song]);
    await pool.end();
  }
});
