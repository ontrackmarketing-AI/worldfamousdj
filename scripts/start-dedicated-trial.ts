/** Explicit operator entry point. Preview is default; --execute is a separate action. */
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import pg from 'pg';
import { createLogger, createMediaStore, isStubEnv, loadWorkerConfig } from '../src/shared/index.js';
import { HttpRunPodClient, TailscaleOAuthClient } from '../src/worker/clients/runpod.js';
import { ensureGpuSession } from '../src/worker/gpu-session.js';
import { trialEvidenceSchema, validateTrialPreflight, verifyTrialMaster } from '../src/worker/trial-preflight.js';

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.includes('--help')) {
    process.stdout.write('Usage: tsx scripts/start-dedicated-trial.ts --evidence FILE [--execute]\n');
    return;
  }
  if (args.length < 2 || args[0] !== '--evidence' || !args[1]
      || args.slice(2).some(arg => arg !== '--execute') || args.filter(arg => arg === '--execute').length > 1) {
    throw new Error('Expected --evidence FILE and optional --execute.');
  }
  const execute = args.includes('--execute');
  if (isStubEnv()) throw new Error('Operator entry point requires non-stub configuration.');
  const evidence = trialEvidenceSchema.parse(JSON.parse(await readFile(resolve(args[1]), 'utf8')));
  const cfg = loadWorkerConfig();
  if (cfg.MEDIA_STORE_DRIVER !== 'r2') throw new Error('Dedicated trial requires the verified R2 master.');
  const releaseSha = (await readFile(resolve('.wfdj-release'), 'utf8')).split(/\r?\n/)[0]?.trim() ?? '';
  if (!/^[0-9a-f]{40}$/.test(releaseSha)) throw new Error('Deployed release identity unavailable.');
  const pool = new pg.Pool({connectionString: cfg.DATABASE_URL_APP_DIRECT});
  try {
    const preflight = () => validateTrialPreflight(pool, evidence, {
      releaseSha, templateId:cfg.RUNPOD_TEMPLATE_ID, datacenterId:cfg.RUNPOD_DATACENTER_ID,
      networkVolumeId:cfg.RUNPOD_NETWORK_VOLUME_ID, gpuType:cfg.RUNPOD_GPU_TYPE,
      hourlyRateUsd:cfg.RUNPOD_HOURLY_RATE_USD,
    });
    const verify = async () => {
      const result = await preflight();
      await verifyTrialMaster(createMediaStore(cfg), result.masterUri, evidence.approved_master_sha256,
        result.masterBytes, cfg.HYDRATION_MAX_BYTES);
      const {masterUri: _uri, masterBytes: _bytes, ...safe} = result;
      return safe;
    };
    const summary = await verify();
    if (!execute) {
      process.stdout.write(`${JSON.stringify({mode:'preview', ...summary, maxMinutes:30, hourlyUsd:2.69,
        evidence:'operator-attested', approvalReferenceSupplied:true})}\n`);
      return;
    }
    if (!cfg.TAILSCALE_OAUTH_CLIENT_ID || !cfg.TAILSCALE_OAUTH_CLIENT_SECRET) throw new Error('Tailscale studio credentials are unavailable.');
    if (cfg.RUNPOD_API_BASE !== 'https://api.runpod.io/v2') throw new Error('Unexpected RunPod API endpoint.');
    const logger = createLogger('dedicated-trial', {level:cfg.LOG_LEVEL});
    const runpod = new HttpRunPodClient({apiKey:cfg.RUNPOD_API_KEY, apiBase:cfg.RUNPOD_API_BASE, logger});
    const inventory = await runpod.listPods();
    if (inventory.some(pod => pod.status !== 'TERMINATED')) throw new Error('Provider inventory is not empty.');
    await verify(); // Recheck the database, evidence and remote bytes before provisioning.
    await preflight(); // A long download must not age the evidence out.
    const balance = await runpod.getPrepaidBalance();
    // Runpod requires an hour of prepaid credit to allocate an on-demand pod.
    if (balance < 2.69 + summary.diskHourlyUsd) throw new Error('Prepaid balance does not cover the provider minimum for one hour of compute and disk.');
    await preflight(); // Auto-pay observation must still be fresh immediately before allocation.
    const tailscale = new TailscaleOAuthClient({clientId:cfg.TAILSCALE_OAUTH_CLIENT_ID,
      clientSecret:cfg.TAILSCALE_OAUTH_CLIENT_SECRET});
    const result = await ensureGpuSession({pool, runpod, tailscale, cfg, logger},
      {actorType:'curator', actorId:cfg.SLACK_USER_BRYSON}, 'music_start', {
        targetJobId:evidence.job_id, masterSha256:evidence.approved_master_sha256, sourceEventId:evidence.source_event_id,
        approvalRefSha256:createHash('sha256').update(evidence.approval_reference).digest('hex'),
        imageRef:summary.imageRef, imageBytes:summary.imageBytes, diskGb:summary.diskGb, diskHourlyUsd:summary.diskHourlyUsd,
      });
    process.stdout.write(`${JSON.stringify(result.ok
      ? {ok:true, jobId:evidence.job_id, sessionId:result.session.id, podId:result.session.pod_id}
      : {ok:false, jobId:evidence.job_id, sessionId:result.sessionId ?? null, reason:result.reason})}\n`);
    if (!result.ok) process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

main().catch(() => {
  // Do not print provider errors, credentials, raw artifact content or environment.
  process.stderr.write('Dedicated trial preflight or provisioning failed; review local operator evidence and service logs.\n');
  process.exitCode = 1;
});
