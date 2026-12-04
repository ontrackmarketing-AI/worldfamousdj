import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import pg from 'pg';
import { APPROVED_TRIAL_GPU, APPROVED_TRIAL_MASTER_SHA256, trialEvidenceSchema,
  validateTrialPreflight, verifyTrialMaster } from '../../src/worker/trial-preflight.js';

const url = process.env.TEST_TRIAL_PREFLIGHT_DATABASE_URL;
const hash = (value: Buffer | string) => createHash('sha256').update(value).digest('hex');
test('operator evidence is bound to the source event, master, release and current trial conditions', {skip:!url}, async () => {
  const pool = new pg.Pool({connectionString:url});
  const dir = await mkdtemp(join(tmpdir(), 'wfdj-trial-preflight-'));
  let songId: string | undefined;
  const now = new Date('2026-12-03T22:00:00Z');
  const release = 'a'.repeat(40), image = `sha256:${'b'.repeat(64)}`, template = 'template-fixture', dc = 'dc-fixture';
  const log = async (name:string, body:string) => { const path=join(dir,name); await writeFile(path,body); return {path,sha256:hash(body)}; };
  try {
    const sourceFile = `file-${randomUUID()}`, uri = `r2://fixture/${randomUUID()}.wav`;
    const song = (await pool.query<{id:string}>(`INSERT INTO songs(title,master_uri,master_sha256,master_source)
      VALUES ('trial fixture',$1,$2,'own_recording') RETURNING id`, [uri,APPROVED_TRIAL_MASTER_SHA256])).rows[0]!.id;
    songId = song;
    const source = (await pool.query<{id:string}>(`INSERT INTO source_events(source_kind,actor_type,actor_id,song_id,payload)
      VALUES ('slack_file','curator','U_TEST',$1,$2::jsonb) RETURNING id`, [song,JSON.stringify({file_id:sourceFile})])).rows[0]!.id;
    await pool.query(`INSERT INTO media_objects(uri,sha256,bytes,kind,owner_table,owner_id,uploaded_by)
      VALUES ($1,$2,10,'master','songs',$3,'fixture')`, [uri,APPROVED_TRIAL_MASTER_SHA256,song]);
    const job = (await pool.query<{id:string}>(`INSERT INTO jobs(job_type,run_on,status,payload)
      VALUES ('deconstruct_track','runpod','pending',$1::jsonb) RETURNING id`,
      [JSON.stringify({song_id:song,master_uri:uri,master_sha256:APPROVED_TRIAL_MASTER_SHA256})])).rows[0]!.id;
    const imageRef = `ghcr.io/ontrackmarketing-ai/wfdj-pro6000-qwen-dsh@${image}`;
    const artifact = {release_sha:release,image_digest:image,image_ref:imageRef,image_bytes:42_780_704_256,disk_gb:60,disk_hourly_usd:0.01,image_preflight_passed:true,image_preflight_at:now.toISOString(),
      template_id:template,template_image_digest:image,template_checked_at:now.toISOString(),datacenter_id:dc,network_volume_id:'volume-fixture',
      gpu_type:APPROVED_TRIAL_GPU,cloud:'SECURE',hourly_usd:2.69,stock_available:true,quote_at:now.toISOString(),max_minutes:30,
      image_log:await log('image.log', `PASS ${release} ${image}`),
      template_log:await log('template.log', JSON.stringify({template_id:template,image_digest:image,image_ref:imageRef,disk_gb:60,network_volume_id:'volume-fixture',datacenter_id:dc,observed_at:now.toISOString()})),
      quote_log:await log('quote.log', JSON.stringify({gpu_type:APPROVED_TRIAL_GPU,cloud:'SECURE',datacenter_id:dc,
        hourly_usd:2.69,stock_available:true,disk_gb:60,disk_hourly_usd:0.01,observed_at:now.toISOString()})),
      approval_log:await log('approval.log', JSON.stringify({approved_by:'Bryson',approved_master_sha256:APPROVED_TRIAL_MASTER_SHA256,
        gpu_type:APPROVED_TRIAL_GPU,max_minutes:30,session_count:1,disk_gb:60,disk_hourly_usd:0.01,network_volume_id:'volume-fixture',reference:'operator approval record',approved_at:now.toISOString()})),
      autopay_log:await log('autopay.log', JSON.stringify({auto_pay_enabled:false,observed_at:now.toISOString(),observer:'fixture',source:'console'})),
      raw_template_log:await log('raw-template.log', `fixture ${template} ${image} 60`),
      raw_quote_log:await log('raw-quote.log', `fixture ${APPROVED_TRIAL_GPU} ${dc} 2.69 60 0.01`)};
    const artifactFile = await log('artifact.json', JSON.stringify(artifact));
    const evidence = trialEvidenceSchema.parse({version:1,job_id:job,source_event_id:source,source_file_id:sourceFile,
      approved_master_sha256:APPROVED_TRIAL_MASTER_SHA256,approval_reference:'operator approval record',
      artifact_path:artifactFile.path,artifact_sha256:artifactFile.sha256});
    const cfg = {releaseSha:release,templateId:template,datacenterId:dc,networkVolumeId:'volume-fixture',
      gpuType:APPROVED_TRIAL_GPU,hourlyRateUsd:2.69};
    const valid = await validateTrialPreflight(pool,evidence,cfg,now);
    assert.equal(valid.jobId,job); assert.equal(valid.songId,song); assert.equal(valid.masterUri,uri);
    await assert.rejects(validateTrialPreflight(pool,{...evidence,source_file_id:'wrong'},cfg,now), /does not match/);
    await assert.rejects(validateTrialPreflight(pool,evidence,{...cfg,templateId:'wrong'},now), /does not match/);
    await assert.rejects(validateTrialPreflight(pool,evidence,cfg,new Date(now.getTime()+121_000)), /Auto-pay evidence/);
    await assert.rejects(validateTrialPreflight(pool,evidence,cfg,new Date(now.getTime()+11*60_000)), /current/);
    await writeFile(artifact.image_log.path,'changed');
    await assert.rejects(validateTrialPreflight(pool,evidence,cfg,now), /hash mismatched/);
  } finally {
    if (songId) await pool.query('UPDATE songs SET deleted_at=now() WHERE id=$1', [songId]);
    await pool.end(); await rm(dir,{recursive:true,force:true});
  }
});

test('master verification hashes bounded retrieved bytes without exposing the signed URL', async () => {
  const bytes = Buffer.from('fixture master bytes');
  const store = {presignGet:async () => 'https://example.invalid/signed'};
  const fakeFetch = async () => new Response(bytes);
  await verifyTrialMaster(store,'r2://fixture',hash(bytes),bytes.length,1000,fakeFetch as typeof fetch);
  await assert.rejects(verifyTrialMaster(store,'r2://fixture','0'.repeat(64),bytes.length,1000,fakeFetch as typeof fetch), /digest/);
  await assert.rejects(verifyTrialMaster(store,'r2://fixture',hash(bytes),bytes.length-1,1000,fakeFetch as typeof fetch), /size/);
});
