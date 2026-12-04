/** Operator-attested preflight for the single approved procedural-audio trial. */
import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { z } from 'zod';
import type { MediaStore, Queryable } from '../shared/index.js';

export const APPROVED_TRIAL_MASTER_SHA256 = '3d9a56da7ada30bc51a9033d7f39d529c2b5eeb16da24be08ec52948cae0d1e5';
export const APPROVED_TRIAL_GPU = 'NVIDIA RTX PRO 6000 Blackwell Server Edition';

const sha = z.string().regex(/^[0-9a-f]{64}$/);
const evidenceFile = z.object({path:z.string().refine(isAbsolute), sha256:sha}).strict();
const artifactSchema = z.object({
  release_sha: z.string().regex(/^[0-9a-f]{40}$/),
  image_digest: z.string().regex(/^sha256:[0-9a-f]{64}$/),
  image_ref: z.string().regex(/^ghcr\.io\/ontrackmarketing-ai\/wfdj-pro6000-qwen-dsh@sha256:[0-9a-f]{64}$/),
  image_bytes: z.number().int().positive().safe(),
  disk_gb: z.number().int().min(50).max(250),
  disk_hourly_usd: z.number().min(0).max(9999).multipleOf(0.000001),
  image_preflight_passed: z.literal(true),
  image_preflight_at: z.string().datetime(),
  template_id: z.string().min(1),
  template_image_digest: z.string().regex(/^sha256:[0-9a-f]{64}$/),
  template_checked_at: z.string().datetime(),
  datacenter_id: z.string().min(1),
  network_volume_id: z.string().min(1),
  gpu_type: z.literal(APPROVED_TRIAL_GPU),
  cloud: z.literal('SECURE'),
  hourly_usd: z.literal(2.69),
  stock_available: z.literal(true),
  quote_at: z.string().datetime(),
  max_minutes: z.literal(30),
  image_log: evidenceFile,
  template_log: evidenceFile,
  quote_log: evidenceFile,
  approval_log: evidenceFile,
  autopay_log: evidenceFile,
  raw_template_log: evidenceFile,
  raw_quote_log: evidenceFile,
}).strict();

export const trialEvidenceSchema = z.object({
  version: z.literal(1),
  job_id: z.string().uuid().refine(value => value === value.toLowerCase()),
  source_event_id: z.string().uuid().refine(value => value === value.toLowerCase()),
  source_file_id: z.string().min(1),
  approved_master_sha256: z.literal(APPROVED_TRIAL_MASTER_SHA256),
  approval_reference: z.string().trim().min(10).max(2000),
  artifact_path: z.string().refine(isAbsolute),
  artifact_sha256: sha,
}).strict();

export type TrialEvidence = z.infer<typeof trialEvidenceSchema>;
export interface TrialPreflightConfig {
  templateId: string;
  datacenterId: string;
  networkVolumeId: string;
  gpuType: string;
  hourlyRateUsd: number;
  releaseSha: string;
}

async function verifyEvidenceFile(file: {path:string; sha256:string}, terms: string[]): Promise<string> {
  const info = await stat(file.path);
  if (!info.isFile() || info.size <= 0 || info.size > 20_000_000) throw new Error('A required evidence file is missing or oversized.');
  const bytes = await readFile(file.path);
  if (createHash('sha256').update(bytes).digest('hex') !== file.sha256) throw new Error('A required evidence file hash mismatched.');
  const content = bytes.toString('utf8');
  if (terms.some(term => !content.includes(term))) {
    throw new Error('A required evidence file lacks the bound identifier.');
  }
  return content;
}

export async function validateTrialPreflight(
  pool: Queryable, evidence: TrialEvidence, cfg: TrialPreflightConfig, now: Date = new Date(),
): Promise<{jobId:string; songId:string; imageDigest:string; templateId:string; datacenterId:string; masterUri:string; masterBytes:number; imageRef:string; imageBytes:number; diskGb:number; diskHourlyUsd:number}> {
  const parsed = trialEvidenceSchema.parse(evidence);
  const artifactStat = await stat(parsed.artifact_path);
  if (!artifactStat.isFile() || artifactStat.size <= 0 || artifactStat.size > 1_000_000) throw new Error('Preflight artifact is missing or oversized.');
  const bytes = await readFile(parsed.artifact_path);
  if (createHash('sha256').update(bytes).digest('hex') !== parsed.artifact_sha256) throw new Error('Preflight artifact hash mismatch.');
  const artifact = artifactSchema.parse(JSON.parse(bytes.toString('utf8')));
  const quoteAge = now.getTime() - Date.parse(artifact.quote_at);
  if (!Number.isFinite(quoteAge) || quoteAge < 0 || quoteAge > 10 * 60_000) throw new Error('Stock and price evidence must be current within ten minutes.');
  const templateAge = now.getTime() - Date.parse(artifact.template_checked_at);
  const imageAge = now.getTime() - Date.parse(artifact.image_preflight_at);
  if (!Number.isFinite(templateAge) || templateAge < 0 || templateAge > 10 * 60_000
      || !Number.isFinite(imageAge) || imageAge < 0 || imageAge > 24 * 60 * 60_000) {
    throw new Error('Image or template preflight evidence is stale.');
  }
  if (artifact.image_ref !== `ghcr.io/ontrackmarketing-ai/wfdj-pro6000-qwen-dsh@${artifact.image_digest}`
      || artifact.disk_gb * 1_000_000_000 < artifact.image_bytes + 10_000_000_000
      || artifact.release_sha !== cfg.releaseSha || artifact.image_digest !== artifact.template_image_digest
      || artifact.template_id !== cfg.templateId || artifact.datacenter_id !== cfg.datacenterId
      || artifact.network_volume_id !== cfg.networkVolumeId
      || !cfg.templateId || !cfg.datacenterId || !cfg.networkVolumeId
      || cfg.gpuType !== APPROVED_TRIAL_GPU || cfg.hourlyRateUsd !== 2.69) {
    throw new Error('Release, image, template, datacenter or approved SKU/rate does not match preflight.');
  }
  const [, templateText, quoteText, approvalText, , , autopayText] = await Promise.all([
    verifyEvidenceFile(artifact.image_log, [artifact.image_digest, artifact.release_sha, 'PASS']),
    verifyEvidenceFile(artifact.template_log, []),
    verifyEvidenceFile(artifact.quote_log, []),
    verifyEvidenceFile(artifact.approval_log, []),
    verifyEvidenceFile(artifact.raw_template_log, [artifact.template_id, artifact.image_digest, String(artifact.disk_gb)]),
    verifyEvidenceFile(artifact.raw_quote_log, [APPROVED_TRIAL_GPU, artifact.datacenter_id, '2.69', String(artifact.disk_gb), String(artifact.disk_hourly_usd)]),
    verifyEvidenceFile(artifact.autopay_log, []),
  ]);
  z.object({template_id:z.literal(artifact.template_id),
    image_digest:z.literal(artifact.image_digest), image_ref:z.literal(artifact.image_ref), disk_gb:z.literal(artifact.disk_gb), network_volume_id:z.literal(artifact.network_volume_id), datacenter_id:z.literal(artifact.datacenter_id),
    observed_at:z.literal(artifact.template_checked_at)}).strict().parse(JSON.parse(templateText));
  z.object({gpu_type:z.literal(APPROVED_TRIAL_GPU), cloud:z.literal('SECURE'),
    datacenter_id:z.literal(artifact.datacenter_id), hourly_usd:z.literal(2.69),
    stock_available:z.literal(true), disk_gb:z.literal(artifact.disk_gb), disk_hourly_usd:z.literal(artifact.disk_hourly_usd), observed_at:z.literal(artifact.quote_at)}).strict().parse(JSON.parse(quoteText));
  const autopay = z.object({auto_pay_enabled:z.literal(false), observed_at:z.string().datetime(), observer:z.string().min(1), source:z.string().min(1)}).strict().parse(JSON.parse(autopayText));
  const autoPayAge = now.getTime() - Date.parse(autopay.observed_at);
  if (!Number.isFinite(autoPayAge) || autoPayAge < 0 || autoPayAge > 2 * 60_000) throw new Error('Auto-pay evidence must be current within two minutes.');
  const approval = z.object({approved_by:z.literal('Bryson'),
    approved_master_sha256:z.literal(APPROVED_TRIAL_MASTER_SHA256), gpu_type:z.literal(APPROVED_TRIAL_GPU),
    max_minutes:z.literal(30), session_count:z.literal(1), disk_gb:z.literal(artifact.disk_gb), disk_hourly_usd:z.literal(artifact.disk_hourly_usd), network_volume_id:z.literal(artifact.network_volume_id), reference:z.literal(parsed.approval_reference),
    approved_at:z.string().datetime()}).strict().parse(JSON.parse(approvalText));
  if (Date.parse(approval.approved_at) > now.getTime()) throw new Error('Approval evidence is dated in the future.');
  const active = await pool.query<{id:string}>("SELECT id FROM gpu_sessions WHERE status IN ('starting','on','draining','stopping') LIMIT 1");
  if (active.rows.length) throw new Error('An active GPU session already exists.');
  const result = await pool.query<{song_id:string;master_uri:string;master_bytes:string | number}>(
    `SELECT s.id AS song_id, s.master_uri, m.bytes AS master_bytes FROM jobs j
       JOIN songs s ON s.id::text=j.payload->>'song_id'
       JOIN source_events se ON se.id=$2 AND se.song_id=s.id AND se.source_kind='slack_file'
       JOIN media_objects m ON m.owner_table='songs' AND m.owner_id=s.id AND m.kind='master'
        AND m.uri=s.master_uri AND m.sha256=s.master_sha256 AND m.bytes>0 AND m.deleted_at IS NULL
        AND (m.expires_at IS NULL OR m.expires_at>now())
      WHERE j.id=$1 AND j.job_type='deconstruct_track' AND j.run_on='runpod' AND j.status='pending'
        AND j.attempts=0 AND j.run_after<=now() AND s.deleted_at IS NULL AND s.master_source='own_recording'
        AND s.master_sha256=$3 AND j.payload->>'master_sha256'=$3 AND j.payload->>'master_uri'=s.master_uri
        AND se.payload->>'file_id'=$4
        AND NOT EXISTS (SELECT 1 FROM gpu_sessions t WHERE t.trial_target_job_id=j.id AND NOT t.trial_release_safe)
        AND NOT EXISTS (SELECT 1 FROM gpu_sessions t WHERE t.trial_approval_ref_sha256=$5 AND NOT t.trial_release_safe)
      LIMIT 1`, [parsed.job_id, parsed.source_event_id, parsed.approved_master_sha256, parsed.source_file_id,
        createHash('sha256').update(parsed.approval_reference).digest('hex')]);
  if (!result.rows[0]) throw new Error('Target job, source event, approved digest, or master record does not match.');
  const row = result.rows[0];
  const masterBytes = Number(row.master_bytes);
  if (!Number.isSafeInteger(masterBytes) || masterBytes <= 0) throw new Error('Invalid master object size.');
  return {jobId:parsed.job_id, songId:row.song_id, imageDigest:artifact.image_digest,
    templateId:artifact.template_id, datacenterId:artifact.datacenter_id, masterUri:row.master_uri, masterBytes,
    imageRef:artifact.image_ref, imageBytes:artifact.image_bytes, diskGb:artifact.disk_gb, diskHourlyUsd:artifact.disk_hourly_usd};
}

/** Verify live stored bytes without disclosing the presigned URL. */
export async function verifyTrialMaster(
  store: Pick<MediaStore, 'presignGet'>, uri:string, expectedSha256:string, expectedBytes:number,
  maxBytes:number, fetchImpl:typeof fetch = fetch,
): Promise<void> {
  if (expectedBytes <= 0 || expectedBytes > maxBytes) throw new Error('Master size exceeds the allowed limit.');
  const signed = await store.presignGet(uri);
  if (new URL(signed).protocol !== 'https:') throw new Error('Master retrieval must use HTTPS.');
  const response = await fetchImpl(signed, {redirect:'error', signal:AbortSignal.timeout(120_000)});
  if (!response.ok || !response.body) throw new Error('Master retrieval failed.');
  const hash = createHash('sha256');
  let total = 0;
  for await (const chunk of response.body) {
    total += chunk.byteLength;
    if (total > expectedBytes || total > maxBytes) throw new Error('Master exceeded its recorded size.');
    hash.update(chunk);
  }
  if (total !== expectedBytes || hash.digest('hex') !== expectedSha256) throw new Error('Stored master bytes did not match the approved digest.');
}
