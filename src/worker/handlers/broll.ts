import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type pg from 'pg';
import { formatMediaUri, sha256Hex, withTransaction, type MediaStore } from '../../shared/index.js';
import { NonRetryableJobError, type JobContext } from '../registry.js';
const run = promisify(execFile);
export const BROLL_MAX_BYTES = 100 * 1024 * 1024;
interface Intent { id:string; staging_uri:string|null; actor_id:string; actor_type:string; status:string; action_ms:number|null; media_object_id:string|null; created_at:Date|string; }

export async function probeBroll(path:string): Promise<{durationMs:number; width:number; height:number}> {
  let stdout: string;
  try { ({stdout} = await run('ffprobe', ['-v','error','-protocol_whitelist','file,pipe','-f','mov',
    '-show_entries','stream=codec_type,width,height:format=duration', '-of','json', path],
    {timeout:30_000, maxBuffer:1024*1024})); }
  catch (err) { if ((err as NodeJS.ErrnoException).code === 'ENOENT') throw err;
    throw new NonRetryableJobError('Unable to inspect MP4 b-roll', 'invalid_broll'); }
  const data = JSON.parse(stdout) as {streams?:Array<{codec_type?:string;width?:number;height?:number}>; format?:{duration?:string}};
  const stream = data.streams?.find(item => item.codec_type === 'video');
  const width = Number(stream?.width), height = Number(stream?.height), durationMs = Math.round(Number(data.format?.duration) * 1000);
  if (!Number.isFinite(durationMs) || durationMs <= 0 || durationMs > 3_600_000 ||
      !Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= width)
    throw new NonRetryableJobError('B-roll must be a vertical video with a valid duration of at most one hour', 'invalid_broll');
  return {durationMs, width, height};
}

/** Create a scoped upload URL in the worker; deliver it only to the initiating Slack user. */
export async function prepareBroll(ctx:JobContext, deps:{pool:pg.Pool; mediaStore:MediaStore; bucket:string;
  postEphemeral:(args:{channel:string; user:string; text:string; blocks:Record<string,unknown>[]})=>Promise<unknown>}):Promise<Record<string,unknown>> {
  const id = typeof ctx.job.payload.broll_upload_id === 'string' ? ctx.job.payload.broll_upload_id : '';
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) throw new NonRetryableJobError('Invalid b-roll upload ID', 'invalid_broll_upload');
  const found = await deps.pool.query<Intent & {expires_at:Date|string}>(`SELECT id, staging_uri, actor_id, actor_type, status, action_ms, media_object_id, created_at, expires_at
    FROM broll_upload_intents WHERE id=$1`, [id]);
  const row = found.rows[0];
  if (!row || row.actor_id !== ctx.job.actor_id || row.actor_type !== ctx.job.actor_type || !['curator','collaborator'].includes(ctx.job.actor_type) || !ctx.job.slack_channel_id)
    throw new NonRetryableJobError('B-roll upload is not authorized', 'unauthorized_broll');
  if (row.status !== 'pending') return {prepared:false, reason:'already_submitted'};
  const seconds = Math.min(900, Math.floor((new Date(row.expires_at).getTime() - Date.now()) / 1000));
  if (seconds <= 0) throw new NonRetryableJobError('B-roll upload request expired', 'broll_expired');
  const uri = formatMediaUri(deps.bucket, `staging/broll/${id}.mp4`);
  const updated = await deps.pool.query(`UPDATE broll_upload_intents SET staging_uri=$2 WHERE id=$1 AND status='pending'
    AND (staging_uri IS NULL OR staging_uri=$2) RETURNING id`, [id,uri]);
  if (!updated.rows[0]) throw new NonRetryableJobError('B-roll upload state changed', 'invalid_broll_state');
  const uploadUrl = await deps.mediaStore.presignPut(uri, {expiresInSec:seconds, contentType:'video/mp4'});
  const slackUrl = uploadUrl.replace(/&/g, '&amp;');
  await deps.postEphemeral({channel:ctx.job.slack_channel_id, user:ctx.job.actor_id,
    text:'Copy the private link, upload a vertical MP4 with curl, then select Uploaded.',
    blocks:[{type:'section',text:{type:'mrkdwn',text:`Copy the <${slackUrl}|private upload link>, then run \`curl -X PUT -H "Content-Type: video/mp4" --upload-file /path/to/video.mp4 "PASTE_LINK_HERE"\`. Maximum 100 MiB; link expires in at most 15 minutes.`}},
      {type:'actions',elements:[{type:'button',action_id:'broll_uploaded',text:{type:'plain_text',text:'Uploaded'},value:JSON.stringify({uploadId:id})}]}]});
  return {prepared:true};
}

/** Validates a bounded upload, then copies the exact bytes to an unexposed content-addressed key. */
export async function registerBroll(ctx:JobContext, deps:{pool:pg.Pool; mediaStore:MediaStore; bucket:string}):Promise<Record<string,unknown>> {
  const uploadId = typeof ctx.job.payload.broll_upload_id === 'string' ? ctx.job.payload.broll_upload_id : '';
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(uploadId)) throw new NonRetryableJobError('Invalid b-roll upload ID', 'invalid_broll_upload');
  const res = await deps.pool.query<Intent>('SELECT id, staging_uri, actor_id, actor_type, status, action_ms, media_object_id, created_at FROM broll_upload_intents WHERE id=$1', [uploadId]);
  const intent = res.rows[0];
  if (!intent || intent.actor_id !== ctx.job.actor_id || intent.actor_type !== ctx.job.actor_type || !['curator','collaborator'].includes(ctx.job.actor_type))
    throw new NonRetryableJobError('B-roll upload is not authorized', 'unauthorized_broll');
  if (intent.status === 'registered') return {registered:true, media_object_id:intent.media_object_id, duplicate:true};
  if (intent.status !== 'queued') throw new NonRetryableJobError('B-roll upload is not queued', 'invalid_broll_state');
  await ctx.progress('validating_broll');
  if (!intent.staging_uri) throw new NonRetryableJobError('B-roll upload link is not ready', 'invalid_broll_state');
  const bytes = await deps.mediaStore.getBounded(intent.staging_uri, BROLL_MAX_BYTES);
  if (bytes.length < 12 || bytes.toString('ascii', 4, 8) !== 'ftyp')
    throw new NonRetryableJobError('B-roll must be an MP4 file', 'invalid_broll');
  const temp = await mkdtemp(join(tmpdir(),'wfdj-broll-'));
  let probe: Awaited<ReturnType<typeof probeBroll>>;
  try { const path = join(temp, 'input.mp4'); await writeFile(path, bytes); probe = await probeBroll(path); }
  finally { await rm(temp, {recursive:true, force:true}); }
  if (intent.action_ms !== null && intent.action_ms >= probe.durationMs)
    throw new NonRetryableJobError('B-roll action time must be inside the video', 'invalid_broll_action');
  const digest = sha256Hex(bytes);
  const month = new Date(intent.created_at).toISOString().slice(0,7);
  const uri = formatMediaUri(deps.bucket, `media/broll/${month}/${uploadId}-${digest}.mp4`);
  const put = await deps.mediaStore.put(uri, bytes, {contentType:'video/mp4'});
  if (put.size !== bytes.length || put.sha256 !== digest) throw new Error('B-roll copy verification failed');
  const finalHead = await deps.mediaStore.head(uri);
  if (!finalHead.exists || finalHead.size !== bytes.length) throw new Error('B-roll copy is unavailable or incomplete');
  const mediaObjectId = await withTransaction(deps.pool, async client => {
    const current = await client.query<Intent>('SELECT id, staging_uri, actor_id, actor_type, status, action_ms, media_object_id, created_at FROM broll_upload_intents WHERE id=$1 FOR UPDATE', [uploadId]);
    const row = current.rows[0];
    if (!row || (row.actor_id !== ctx.job.actor_id || row.actor_type !== ctx.job.actor_type)) throw new Error('B-roll upload ownership changed');
    if (row.status === 'registered') return row.media_object_id;
    if (row.status !== 'queued' || row.staging_uri !== intent.staging_uri || row.action_ms !== intent.action_ms)
      throw new Error('B-roll upload state changed');
    const added = await client.query<{id:string}>(`INSERT INTO media_objects (uri, sha256, bytes, kind, owner_table, owner_id, uploaded_by, metadata)
      VALUES ($1, $2, $3, 'broll', 'broll_upload_intents', $6, $4, $5::jsonb)
      ON CONFLICT (uri) DO NOTHING RETURNING id`,
      [uri, digest, bytes.length, ctx.job.actor_id, JSON.stringify({duration_ms:probe.durationMs, action_ms:intent.action_ms, width:probe.width, height:probe.height}), uploadId]);
    let id = added.rows[0]?.id;
    if (!id) { const existing = await client.query<{id:string}>('SELECT id FROM media_objects WHERE uri=$1 AND sha256=$2 AND bytes=$3', [uri,digest,bytes.length]); id = existing.rows[0]?.id; }
    if (!id) throw new Error('B-roll object conflict');
    await client.query(`UPDATE broll_upload_intents SET status='registered', media_object_id=$2 WHERE id=$1`, [uploadId,id]);
    return id;
  });
  return {registered:true, media_object_id:mediaObjectId, duration_ms:probe.durationMs, width:probe.width, height:probe.height};
}
