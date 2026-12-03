import assert from 'node:assert/strict';
import { test } from 'node:test';
import pg from 'pg';
import { handleSlashCommand } from '../../src/bot/commands.js';
import { handleModalSubmission } from '../../src/bot/actions.js';
import { createLogger, loadBotConfig } from '../../src/shared/index.js';
import { evaluatePublishGate, hasTypedCuratorOverride } from '../../src/worker/handlers/packaging.js';
const url = process.env.TEST_APP_DATABASE_URL_DIRECT;
test('only a clear, attested sound-edit source can establish publish eligibility', {skip: !url}, async () => {
  const pool = new pg.Pool({connectionString:url});
  const config = loadBotConfig({WFDJ_STUB:'1'});
  try {
    const owned = await pool.query<{id:string}>(`INSERT INTO owned_elements (name) VALUES ('C4 fixture') RETURNING id`);
    const oev = await pool.query<{id:string}>(`INSERT INTO owned_element_versions (owned_element_id, version, commercial_track, originality_attested_by, originality_attested_at)
      VALUES ($1, 1, 'commercial_clear', 'U_TEST', now()) RETURNING id`, [owned.rows[0]!.id]);
    const other = await pool.query<{id:string}>(`INSERT INTO owned_elements (name) VALUES ('Other fixture') RETURNING id`);
    const otherVersion = await pool.query<{id:string}>(`INSERT INTO owned_element_versions (owned_element_id, version, commercial_track, originality_attested_by, originality_attested_at)
      VALUES ($1, 1, 'commercial_clear', 'U_TEST', now()) RETURNING id`, [other.rows[0]!.id]);
    const plan = await pool.query<{id:string}>(`INSERT INTO planning_sessions (goal, actor_type, actor_id, status, plan)
      VALUES ('C4 fixture', 'curator', 'U_TEST', 'planned', '{"workflow":"sound_edit"}'::jsonb) RETURNING id`);
    const sourceUri = `r2://wfdj-media/fixture-${plan.rows[0]!.id}.wav`;
    const source = await pool.query<{id:string}>(`INSERT INTO generations (planning_session_id, status, gear, commercial_track, duration_ms, master_stream_uri)
      VALUES ($1, 'succeeded', 2, 'commercial_clear', 70000, $2) RETURNING id`, [plan.rows[0]!.id, sourceUri]);
    await pool.query(`INSERT INTO clip_elements (generation_id, role, owned_element_version_id, commercial_track)
      VALUES ($1, 'owned', $2, 'commercial_clear')`, [source.rows[0]!.id, oev.rows[0]!.id]);
    const target = await pool.query<{id:string}>(`INSERT INTO generations (status, gear, commercial_track)
      VALUES ('succeeded', 1, 'research_only') RETURNING id`);
    await pool.query(`INSERT INTO clip_elements (generation_id, role, owned_element_version_id, commercial_track)
      VALUES ($1, 'owned', $2, 'commercial_clear')`, [target.rows[0]!.id, oev.rows[0]!.id]);
    await pool.query(`INSERT INTO official_sounds (owned_element_version_id, platform, status, tiktok_sound_url, live_confirmed_at)
      VALUES ($1, 'tiktok', 'live_on_tiktok', 'https://www.tiktok.com/music/legacy-1', now())`, [oev.rows[0]!.id]);
    assert.equal((await evaluatePublishGate(pool, target.rows[0]!.id)).status, 'held');
    const modal = (userId: string, reason: string) => handleModalSubmission({callbackId:'publish_gate_override_submit',
      teamId:config.SLACK_TEAM_ID, userId, privateMetadata:JSON.stringify({generationId:target.rows[0]!.id, channelId:config.SLACK_CHANNEL_GEN}),
      values:{reason:{value:{value:reason}}}}, {pool, config, logger:createLogger('test', {stream:()=>undefined})});
    assert.equal((await modal(config.SLACK_USER_GRAYSON, 'Documented review')).ok, false);
    assert.equal((await modal(config.SLACK_USER_BRYSON, '   ')).ok, false);
    const approved = await modal(config.SLACK_USER_BRYSON, 'Documented review');
    assert.equal(approved.ok, true);
    const jobId = approved.ok ? String(approved.data?.jobId) : '';
    const repeated = await modal(config.SLACK_USER_BRYSON, 'Different typed reason');
    assert.equal(repeated.ok, true);
    assert.match(repeated.text, /already queued or completed/);
    const logs = await pool.query<{n:number}>(`SELECT count(*)::int AS n FROM decision_log
      WHERE job_id=$1 AND decision_type='publish_gate'`, [jobId]);
    assert.equal(logs.rows[0]!.n, 1);
    const override = {jobId, generationId:target.rows[0]!.id, actorType:'curator', actorId:config.SLACK_USER_BRYSON,
      configuredCuratorId:config.SLACK_USER_BRYSON, payloadActorId:config.SLACK_USER_BRYSON, reason:'Documented review'};
    assert.equal(await hasTypedCuratorOverride(pool, override), true);
    assert.equal(await hasTypedCuratorOverride(pool, {...override, actorType:'system'}), false);
    assert.equal(await hasTypedCuratorOverride(pool, {...override, payloadActorId:'U_SPOOFED'}), false);
    assert.equal(await hasTypedCuratorOverride(pool, {...override, reason:'Different reason'}), false);
    assert.equal(await hasTypedCuratorOverride(pool, {...override, jobId:'00000000-0000-4000-8000-000000000000'}), false);
    const invoke = (version: string) => handleSlashCommand({command:'/sound', text:`add ${version} ${source.rows[0]!.id}`,
      teamId:config.SLACK_TEAM_ID, userId:config.SLACK_USER_BRYSON, channelId:config.SLACK_CHANNEL_BRAIN},
      {pool, config, logger:createLogger('test', {stream:()=>undefined})});
    assert.equal((await invoke(oev.rows[0]!.id)).ok, false); // no verified source object
    await pool.query(`INSERT INTO media_objects (uri, sha256, bytes, kind, owner_table, owner_id, uploaded_by)
      VALUES ($1, $2, 100, 'master_stream', 'generations', $3, 'fixture')`,
      [sourceUri, 'a'.repeat(64), source.rows[0]!.id]);
    assert.equal((await invoke(otherVersion.rows[0]!.id)).ok, false);
    await pool.query(`UPDATE owned_element_versions SET originality_attested_at=NULL WHERE id=$1`, [oev.rows[0]!.id]);
    assert.equal((await invoke(oev.rows[0]!.id)).ok, false);
    await pool.query(`UPDATE owned_element_versions SET originality_attested_at=now() WHERE id=$1`, [oev.rows[0]!.id]);
    await pool.query(`UPDATE generations SET duration_ms=61000 WHERE id=$1`, [source.rows[0]!.id]);
    assert.equal((await invoke(oev.rows[0]!.id)).ok, false);
    await pool.query(`UPDATE generations SET duration_ms=70000 WHERE id=$1`, [source.rows[0]!.id]);
    await pool.query(`UPDATE planning_sessions SET plan='{"workflow":"gear2_original"}'::jsonb WHERE id=$1`, [plan.rows[0]!.id]);
    assert.equal((await invoke(oev.rows[0]!.id)).ok, false);
    await pool.query(`UPDATE planning_sessions SET plan='{"workflow":"sound_edit"}'::jsonb WHERE id=$1`, [plan.rows[0]!.id]);
    assert.equal((await invoke(oev.rows[0]!.id)).ok, true);
    assert.equal((await invoke(oev.rows[0]!.id)).ok, false);
    const sound = await pool.query<{id:string; sound_edit_uri:string; duration_ms:number}>(`SELECT id, sound_edit_uri, duration_ms FROM official_sounds
      WHERE source_generation_id = $1 AND owned_element_version_id = $2`, [source.rows[0]!.id, oev.rows[0]!.id]);
    assert.equal(sound.rows[0]!.sound_edit_uri, sourceUri); assert.equal(sound.rows[0]!.duration_ms, 70000);
    await pool.query(`UPDATE official_sounds SET status='live_on_tiktok', tiktok_sound_url='https://www.tiktok.com/music/valid-2', live_confirmed_at=now() WHERE id=$1`, [sound.rows[0]!.id]);
    assert.equal((await evaluatePublishGate(pool, target.rows[0]!.id)).status, 'deliver');
    await pool.query(`UPDATE official_sounds SET sound_edit_uri='r2://wfdj-media/unrelated.wav' WHERE id=$1`, [sound.rows[0]!.id]);
    assert.equal((await evaluatePublishGate(pool, target.rows[0]!.id)).status, 'held');
    await pool.query(`UPDATE official_sounds SET sound_edit_uri=$2 WHERE id=$1`, [sound.rows[0]!.id, sourceUri]);
    await pool.query(`UPDATE generations SET gear=1 WHERE id=$1`, [source.rows[0]!.id]);
    assert.equal((await evaluatePublishGate(pool, target.rows[0]!.id)).status, 'held');
    assert.equal((await invoke(oev.rows[0]!.id)).ok, false);
    await pool.query(`UPDATE generations SET gear=2 WHERE id=$1`, [source.rows[0]!.id]);
    await pool.query(`INSERT INTO clip_elements (generation_id, role, commercial_track) VALUES ($1, 'borrowed', 'research_only')`, [source.rows[0]!.id]);
    assert.equal((await evaluatePublishGate(pool, target.rows[0]!.id)).status, 'held');
    assert.equal((await invoke(oev.rows[0]!.id)).ok, false);
  } finally { await pool.end(); }
});
