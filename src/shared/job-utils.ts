/**
 * Shared queue, heartbeat, and incident helpers matching WFDJ-PRD.md
 * (§5.4, §5.8, §10.3, §12.1) and migrations 0007 / 0012 / 0014.
 */

import { readFileSync } from 'node:fs';
import type { Queryable } from './db.js';
import {
  JOB_SPECS,
  type ActorType,
  type IncidentSeverity,
  type JobRow,
  type JobType,
  type ServiceName,
} from './types.js';

function readReleaseIdentity(): Record<string, string> {
  try {
    // Resolve from the running module so a symlink flip cannot relabel an old process.
    const marker = readFileSync(new URL('../../.wfdj-release', import.meta.url), 'utf8');
    const [sha, instance] = marker.trimEnd().split('\n');
    if (/^[a-f0-9]{40}$/.test(sha) && /^\S+$/.test(instance ?? '')) {
      return { release_sha: sha, release_instance: instance };
    }
    throw new Error('Invalid .wfdj-release identity');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw error;
  }
}

const releaseIdentity = readReleaseIdentity();

/**
 * Exponential retry backoff per WFDJ-PRD.md §5.8:
 * `min(1800, 30 * 4^(attempts - 1))` seconds (30 s, 120 s, 480 s, cap 1800 s).
 */
export function computeBackoffSec(attempts: number): number {
  const n = Math.max(1, Math.floor(attempts));
  return Math.min(1800, 30 * Math.pow(4, n - 1));
}

export interface EnqueueJobParams {
  jobType: JobType;
  payload?: Record<string, unknown>;
  priority?: number;
  maxAttempts?: number;
  runAfter?: Date;
  idempotencyKey?: string | null;
  parentJobId?: string | null;
  gpuSessionId?: string | null;
  slackChannelId?: string | null;
  slackMessageTs?: string | null;
  actorType?: ActorType;
  actorId?: string;
}

export interface EnqueueJobResult {
  job: JobRow;
  inserted: boolean;
}

/**
 * Inserts a `pending` job using canonical defaults from `JOB_SPECS`.
 * When `idempotencyKey` is provided and an active/succeeded job with the same
 * `(job_type, idempotency_key)` already exists, returns that row with `inserted: false`.
 */
export async function enqueueJob(
  client: Queryable,
  params: EnqueueJobParams,
): Promise<EnqueueJobResult> {
  const spec = JOB_SPECS[params.jobType];
  const priority = params.priority ?? spec.priority;
  const maxAttempts = params.maxAttempts ?? spec.maxAttempts;
  const payload = params.payload ?? {};
  const runAfter = params.runAfter ?? new Date();
  const idempotencyKey = params.idempotencyKey ?? null;
  const actorType: ActorType = params.actorType ?? 'system';
  const actorId = params.actorId ?? 'wfdj-worker';

  const insertSql = idempotencyKey
    ? `INSERT INTO jobs (
         job_type, status, priority, payload, max_attempts, run_on, run_after,
         idempotency_key, parent_job_id, gpu_session_id,
         slack_channel_id, slack_message_ts, actor_type, actor_id
       )
       VALUES ($1, 'pending', $2, $3::jsonb, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
       ON CONFLICT (job_type, idempotency_key)
         WHERE idempotency_key IS NOT NULL AND status NOT IN ('failed','cancelled','dead_letter')
       DO NOTHING
       RETURNING *`
    : `INSERT INTO jobs (
         job_type, status, priority, payload, max_attempts, run_on, run_after,
         idempotency_key, parent_job_id, gpu_session_id,
         slack_channel_id, slack_message_ts, actor_type, actor_id
       )
       VALUES ($1, 'pending', $2, $3::jsonb, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
       RETURNING *`;

  const values = [
    params.jobType,
    priority,
    JSON.stringify(payload),
    maxAttempts,
    spec.runOn,
    runAfter.toISOString(),
    idempotencyKey,
    params.parentJobId ?? null,
    params.gpuSessionId ?? null,
    params.slackChannelId ?? null,
    params.slackMessageTs ?? null,
    actorType,
    actorId,
  ];

  const insertedRes = await client.query<JobRow>(insertSql, values);
  if (insertedRes.rows[0]) {
    return { job: insertedRes.rows[0], inserted: true };
  }

  if (idempotencyKey) {
    const existingRes = await client.query<JobRow>(
      `SELECT *
         FROM jobs
        WHERE job_type = $1
          AND idempotency_key = $2
          AND status NOT IN ('failed','cancelled','dead_letter')
        ORDER BY created_at DESC
        LIMIT 1`,
      [params.jobType, idempotencyKey],
    );
    if (existingRes.rows[0]) {
      return { job: existingRes.rows[0], inserted: false };
    }
  }

  throw new Error(`enqueueJob failed to insert or locate job '${params.jobType}'`);
}

/**
 * Upserts a service liveness heartbeat row in `service_heartbeats` (§5.4, §12.1).
 */
export async function upsertServiceHeartbeat(
  client: Queryable,
  service: ServiceName,
  detail: Record<string, unknown> = {},
): Promise<void> {
  await client.query(
    `INSERT INTO service_heartbeats (service, at, detail)
     VALUES ($1, now(), $2::jsonb)
     ON CONFLICT (service)
     DO UPDATE SET at = now(), detail = EXCLUDED.detail`,
    [service, JSON.stringify({ ...detail, ...releaseIdentity })],
  );
}

export interface RecordIncidentParams {
  severity: IncidentSeverity;
  source: string;
  message: string;
  payload?: Record<string, unknown>;
  dedupeKey?: string | null;
  gpuSessionId?: string | null;
  jobId?: string | null;
  workItemId?: string | null;
}

/**
 * Inserts an incident into `ops_incidents` (0012 + 0014 columns) for
 * 5-second watchdog Slack relay & deduplication (§12.1).
 */
export async function recordIncident(
  client: Queryable,
  params: RecordIncidentParams,
): Promise<{ id: string }> {
  const res = await client.query<{ id: string }>(
    `INSERT INTO ops_incidents (
       severity, source, message, payload, dedupe_key, gpu_session_id, job_id, work_item_id
     )
     VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7, $8)
     RETURNING id`,
    [
      params.severity,
      params.source,
      params.message,
      JSON.stringify(params.payload ?? {}),
      params.dedupeKey ?? null,
      params.gpuSessionId ?? null,
      params.jobId ?? null,
      params.workItemId ?? null,
    ],
  );
  const row = res.rows[0];
  if (!row) {
    throw new Error('recordIncident did not return an incident id');
  }
  return row;
}
