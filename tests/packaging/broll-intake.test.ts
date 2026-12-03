import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import pg from 'pg';
import { handleSlashCommand } from '../../src/bot/commands.js';
import { handleButtonAction } from '../../src/bot/actions.js';
import { createLogger, loadBotConfig, loadWorkerConfig, MemoryMediaStore, R2MediaStore } from '../../src/shared/index.js';
import { createPackagingHandlers } from '../../src/worker/handlers/packaging.js';
import { StubGeminiClient } from '../../src/worker/clients/gemini.js';
import { StubTikTokDisplayClient } from '../../src/worker/clients/tiktok.js';
import { registerBroll } from '../../src/worker/handlers/broll.js';
import type { JobContext } from '../../src/worker/registry.js';
const url = process.env.TEST_APP_DATABASE_URL_DIRECT;
const logger = createLogger('test',{stream:()=>undefined});

test('bounded R2 reads stop streaming at the limit, even without a trustworthy content length', async () => {
  let cancelled = false;
  const stream = new ReadableStream({start(controller) { controller.enqueue(new Uint8Array([1,2])); controller.enqueue(new Uint8Array([3,4])); }, cancel(){cancelled = true;}});
  const store = new R2MediaStore({accountId:'test', accessKeyId:'test', secretAccessKey:'test', fetchImpl:async () => new Response(stream)});
  await assert.rejects(() => store.getBounded('r2://wfdj-media/test.mp4', 3), /size limit/);
  assert.equal(cancelled, true);
});

test('b-roll intake validates real MP4 and copies immutable bytes before registration', {skip: !url}, async () => {
  const pool = new pg.Pool({connectionString:url});
  const media = new MemoryMediaStore();
  const config = loadBotConfig({WFDJ_STUB:'1'});
  const workerCfg = loadWorkerConfig({WFDJ_STUB:'1'});
  const dir = await mkdtemp(join(tmpdir(),'wfdj-broll-test-'));
  try {
    const path = join(dir,'portrait.mp4');
    execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','color=c=black:s=64x96:r=10:d=1','-c:v','libx264','-pix_fmt','yuv420p','-y',path]);
    const original = await readFile(path);
    const slackMessages: string[] = [];
    let ephemeral: {channel:string;user:string;blocks:Array<{elements?:Array<{value:string}>}>} | null = null;
    const handlers = createPackagingHandlers({pool, mediaStore:media, cfg:workerCfg, logger,
      gemini:new StubGeminiClient(), tiktok:new StubTikTokDisplayClient(),
      slack:{chat:{postMessage:async (args:{text:string}) => {slackMessages.push(args.text); return {};},
        postEphemeral:async (args:typeof ephemeral) => {ephemeral=args; return {};}}} as never});
    const prepare = async (text:string) => {
      const response = await handleSlashCommand({command:'/music',text,teamId:config.SLACK_TEAM_ID,
        userId:config.SLACK_USER_BRYSON,channelId:config.SLACK_CHANNEL_GEN},{pool,config,logger});
      assert.equal(response.ok,true);
      const jobs = await pool.query(`SELECT * FROM jobs WHERE job_type='video_prep' AND payload->>'operation'='prepare_broll'
        AND actor_id=$1 ORDER BY created_at DESC LIMIT 1`, [config.SLACK_USER_BRYSON]);
      const job = jobs.rows[0];
      assert.equal(JSON.stringify(job.payload).includes('https://'), false);
      const context = {job,pool,logger,signal:new AbortController().signal,progress:async()=>{}} as JobContext;
      ephemeral = null;
      await handlers.video_prep(context);
      const delivered = ephemeral as unknown as {channel:string;user:string;blocks:Array<{elements?:Array<{value:string}>}>};
      assert.equal(delivered.user,config.SLACK_USER_BRYSON); assert.equal(delivered.channel,config.SLACK_CHANNEL_GEN);
      return JSON.parse(delivered.blocks[1]!.elements![0]!.value).uploadId as string;
    };
    const uploadId = await prepare('broll 200');
    const intent = await pool.query<{staging_uri:string}>('SELECT staging_uri FROM broll_upload_intents WHERE id=$1',[uploadId]);
    await media.put(intent.rows[0]!.staging_uri,original,{contentType:'video/mp4'});
    const button = (userId:string) => handleButtonAction({actionId:'broll_uploaded', value:JSON.stringify({uploadId}),
      teamId:config.SLACK_TEAM_ID,userId,channelId:config.SLACK_CHANNEL_GEN},{pool,config,logger});
    assert.equal((await button(config.SLACK_USER_GRAYSON)).ok,false);
    assert.equal((await button(config.SLACK_USER_BRYSON)).ok,true);
    const jobs = await pool.query('SELECT * FROM jobs WHERE idempotency_key=$1',[`register_broll:${uploadId}`]);
    assert.equal(jobs.rowCount,1);
    const ctx = {job:jobs.rows[0],pool,logger,signal:new AbortController().signal,progress:async()=>{}} as JobContext;
    const result = await handlers.video_prep(ctx) as Record<string,unknown>;
    assert.equal(slackMessages.length,1);
    assert.equal(slackMessages[0]!.includes('https://'), false);
    assert.equal(result.registered,true);
    const registered = await pool.query<{uri:string;metadata:{duration_ms:number;action_ms:number};sha256:string}>('SELECT uri, metadata, sha256 FROM media_objects WHERE id=$1',[result.media_object_id]);
    assert.equal(registered.rows[0]!.metadata.duration_ms,1000);
    assert.equal(registered.rows[0]!.metadata.action_ms,200);
    assert.deepEqual(await media.get(registered.rows[0]!.uri),original);
    await media.put(intent.rows[0]!.staging_uri,Buffer.from('later overwrite'));
    assert.deepEqual(await media.get(registered.rows[0]!.uri),original);
    assert.equal((await registerBroll(ctx,{pool,mediaStore:media,bucket:workerCfg.R2_BUCKET_MEDIA})).duplicate,true);
    assert.equal((await button(config.SLACK_USER_BRYSON)).ok,true);

    const createQueued = async (text: string, bytes: Buffer) => {
      const id = await prepare(text);
      const row = await pool.query<{staging_uri:string}>('SELECT staging_uri FROM broll_upload_intents WHERE id=$1',[id]);
      await media.put(row.rows[0]!.staging_uri,bytes);
      assert.equal((await handleButtonAction({actionId:'broll_uploaded',value:JSON.stringify({uploadId:id}),
        teamId:config.SLACK_TEAM_ID,userId:config.SLACK_USER_BRYSON,channelId:config.SLACK_CHANNEL_GEN},{pool,config,logger})).ok,true);
      const job = await pool.query('SELECT * FROM jobs WHERE idempotency_key=$1',[`register_broll:${id}`]);
      return {id, context:{job:job.rows[0],pool,logger,signal:new AbortController().signal,progress:async()=>{}} as JobContext};
    };
    const badAction = await createQueued('broll 10000', original);
    await assert.rejects(() => registerBroll(badAction.context,{pool,mediaStore:media,bucket:'wfdj-media'}), /action time/);
    const landscapePath = join(dir,'landscape.mp4');
    execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','color=c=black:s=96x64:r=10:d=1','-c:v','libx264','-pix_fmt','yuv420p','-y',landscapePath]);
    const landscape = await createQueued('broll', await readFile(landscapePath));
    await assert.rejects(() => registerBroll(landscape.context,{pool,mediaStore:media,bucket:'wfdj-media'}), /vertical video/);
    const invalid = await createQueued('broll', Buffer.from('not a valid video'));
    await assert.rejects(() => registerBroll(invalid.context,{pool,mediaStore:media,bucket:'wfdj-media'}), /MP4 file/);
    const pending = await pool.query<{n:number}>('SELECT count(*)::int n FROM broll_upload_intents WHERE id = ANY($1::uuid[]) AND media_object_id IS NOT NULL',[[badAction.id,landscape.id,invalid.id]]);
    assert.equal(pending.rows[0]!.n,0);
  } finally { await rm(dir,{recursive:true,force:true}); await pool.end(); }
});
