/** Isolated PostgreSQL plus disposable media and mocked Slack; never a live delivery. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import pg from 'pg';
import { MemoryMediaStore, createLogger, loadWorkerConfig } from '../../src/shared/index.js';
import { StubGeminiClient } from '../../src/worker/clients/gemini.js';
import { StubTikTokDisplayClient } from '../../src/worker/clients/tiktok.js';
import { createPackagingHandlers, evaluatePublishGate, isRightsholderDenylisted, type PackagingSlackClient } from '../../src/worker/handlers/packaging.js';
const url = process.env.LEGAL_FIXTURE_DATABASE_URL;
test('real delivery gate holds files and two simulated strikes; database denylist applies', {skip: !url}, async () => {
  if (!url || new URL(url).pathname !== '/wfdj_legal_fixture' || !['localhost','127.0.0.1'].includes(new URL(url).hostname)) throw Error('Use isolated local wfdj_legal_fixture');
  const pool = new pg.Pool({connectionString:url, connectionTimeoutMillis:5000});
  const cfg = loadWorkerConfig({WFDJ_STUB:'1'});
  let uploadCalls = 0;
  const slack: PackagingSlackClient = {
    chat: {postMessage: async () => ({ts:'fixture',channel:cfg.SLACK_CHANNEL_GEN}), update: async args => ({ts:args.ts,channel:args.channel})},
    files: {getUploadURLExternal: async () => { uploadCalls++; return {ok:true,upload_url:'https://example.invalid',file_id:'fixture'}; }, completeUploadExternal: async () => {uploadCalls++; return {ok:true};}},
  };
  try {
    const element = await pool.query("INSERT INTO owned_elements(name) VALUES ('legal fixture') RETURNING id");
    const version = await pool.query("INSERT INTO owned_element_versions(owned_element_id,version,commercial_track,originality_attested_by,originality_attested_at) VALUES ($1,1,'commercial_clear','fixture',now()) RETURNING id",[element.rows[0].id]);
    const gen = await pool.query("INSERT INTO generations(status,gear,commercial_track,video_uri,master_club_uri) VALUES ('succeeded',1,'research_only','r2://wfdj-media/fixture-preview.mp4','r2://wfdj-media/fixture.wav') RETURNING id");
    const id = gen.rows[0].id;
    await pool.query("INSERT INTO clip_elements(generation_id,role,owned_element_version_id,commercial_track) VALUES ($1,'owned',$2,'commercial_clear')",[id,version.rows[0].id]);
    const media = new MemoryMediaStore();
    const handler = createPackagingHandlers({pool,mediaStore:media,gemini:new StubGeminiClient(),tiktok:new StubTikTokDisplayClient(),slack,cfg,logger:createLogger('test',{level:'error'})}).deliver_generation;
    const ctx = {pool,job:{id:'11111111-1111-4111-8111-111111111111',payload:{generation_id:id,trigger:'sound_live'},actor_type:'system',actor_id:'fixture',slack_channel_id:cfg.SLACK_CHANNEL_GEN},progress:async()=>{}} as never;
    const result = await handler(ctx) as {publish_gate_status:string; slack_preview_file_id:string|null; links:Record<string,unknown>};
    assert.equal(result.publish_gate_status,'held'); assert.equal(result.slack_preview_file_id,null); assert.equal(uploadCalls,0);
    assert(!Object.values(result.links).some(Boolean));
    await pool.query("INSERT INTO posts(platform,status,published_at) VALUES ('tiktok','removed',now()),('tiktok','muted',now())");
    const struck = await evaluatePublishGate(pool,id,{overrideReason:'fixture override'});
    assert.equal(struck.strikeGovernor.strikeCount,2); assert.equal(struck.status,'held'); assert.equal(struck.deliverClipMp4,false);
    await pool.query("INSERT INTO rules(code,kind,title,payload) VALUES ('soft.rightsholder_denylist','soft','fixture',$1::jsonb) ON CONFLICT(code) DO UPDATE SET payload=EXCLUDED.payload,active=true,deleted_at=NULL",[JSON.stringify({artists:['blocked artist'],labels:['blocked label']})]);
    assert.equal((await isRightsholderDenylisted(pool,'Blocked Artist feat. Other',null)).denylisted,true);
    assert.equal((await isRightsholderDenylisted(pool,'Other','Blocked Label')).denylisted,true);
  } finally { await pool.end(); }
});
