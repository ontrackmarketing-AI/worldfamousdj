/**
 * Neon-backed job queue worker (runs on always-on Tailscale VPS).
 * Run: npm run dev:worker
 *
 * Claims jobs from `jobs` where status=pending, dispatches by job_type.
 */
import { config } from '../config.js';
import { query } from '../db/client.js';

export type JobType = 'ingest' | 'generate' | 'stats_pull' | 'export';

export type JobRow = {
  id: string;
  job_type: string;
  payload: Record<string, unknown>;
  attempts: number;
  max_attempts: number;
  run_on: string | null;
};

function asJobType(value: string): JobType {
  switch (value) {
    case 'ingest':
    case 'generate':
    case 'stats_pull':
    case 'export':
      return value;
    default: {
      throw new Error(`Unknown job_type: ${value}`);
    }
  }
}

export async function claimNextJob(workerId: string): Promise<JobRow | null> {
  // TODO: use SKIP LOCKED for multi-worker safety once live
  const result = await query<JobRow>(
    `
    UPDATE jobs
    SET status = 'claimed',
        claimed_by = $1,
        claimed_at = now(),
        attempts = attempts + 1,
        updated_at = now()
    WHERE id = (
      SELECT id FROM jobs
      WHERE status = 'pending' AND run_after <= now()
      ORDER BY priority ASC, created_at ASC
      LIMIT 1
      FOR UPDATE SKIP LOCKED
    )
    RETURNING id, job_type, payload, attempts, max_attempts, run_on
    `,
    [workerId],
  );
  return result.rows[0] ?? null;
}

export async function runJob(job: JobRow): Promise<void> {
  const jobType = asJobType(job.job_type);
  switch (jobType) {
    case 'ingest':
      // TODO: download media, link song/generation
      console.log('[worker] ingest stub', job.id);
      break;
    case 'generate':
      // TODO: wake bryson-pc (5060 Ti) or submit RunPod Community 4090
      console.log('[worker] generate stub', job.id, job.payload);
      break;
    case 'stats_pull':
      // TODO: pull platform stats → post_stat_snapshots → post_scores → Slack
      console.log('[worker] stats_pull stub', job.id);
      break;
    case 'export':
      // TODO: call export-dataset job
      console.log('[worker] export stub', job.id);
      break;
    default: {
      const _exhaustive: never = jobType;
      throw new Error(`Unhandled job_type: ${_exhaustive}`);
    }
  }
}

async function tick(): Promise<void> {
  if (!config.DATABASE_URL) {
    console.warn('[worker] DATABASE_URL missing — idle');
    return;
  }
  try {
    const job = await claimNextJob(config.WORKER_ID);
    if (!job) return;
    await query(
      `UPDATE jobs SET status = 'running', updated_at = now() WHERE id = $1`,
      [job.id],
    );
    await runJob(job);
    await query(
      `UPDATE jobs SET status = 'succeeded', finished_at = now(), updated_at = now() WHERE id = $1`,
      [job.id],
    );
  } catch (err) {
    console.error('[worker] tick failed', err);
  }
}

console.log(
  `[worker] starting id=${config.WORKER_ID} poll=${config.WORKER_POLL_MS}ms`,
);

if (process.env.WORKER_ONCE === '1') {
  await tick();
} else {
  setInterval(() => {
    void tick();
  }, config.WORKER_POLL_MS);
}
