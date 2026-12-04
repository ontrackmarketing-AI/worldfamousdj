/**
 * On-demand RunPod GPU session orchestration & Layer 3 live dollar caps
 * (WFDJ-PRD.md §10.4, §10.5).
 *
 * Rules:
 * - `ensureGpuSession` is the ONLY caller of RunPod `createPod` and is reachable
 *   only from `gpu_start` (`/music start`) and step 9 of `make_plan` (B5: NEVER from accept).
 * - NEVER hold a Postgres transaction open across RunPod or Tailscale HTTP calls.
 * - ZERO standing R2 credentials are ever passed into pod `env`.
 */

import { randomBytes, randomUUID } from 'node:crypto';
import {
  computeLocalDateInstant,
  getLocalParts,
  getNightlyDrainStatus,
  isInNightlyDrainWindow,
  type ActorIdentity,
  type GpuSessionStatus,
  type GpuStopReason,
  type Logger,
  type Queryable,
  type WorkerConfig,
} from '../shared/index.js';
import { APPROVED_TRIAL_MASTER_SHA256 } from './trial-preflight.js';
import {
  RunPodApiError,
  type RunPodClient,
  type RunPodPod,
  type TailscaleAuthKeyMinter,
} from './clients/runpod.js';
import {
  NonRetryableJobError,
  type JobContext,
  type JobHandler,
} from './registry.js';

export type GpuOriginCommand = 'music_start' | 'music_make';

export interface GpuSessionRow {
  id: string;
  provider: string;
  pod_id: string | null;
  pod_name: string | null;
  template_id: string | null;
  gpu_type: string;
  status: GpuSessionStatus;
  started_by_slack_user: string | null;
  started_by_actor_type: string;
  started_by_actor_id: string;
  origin_command: GpuOriginCommand;
  started_at: Date;
  last_activity_at: Date;
  pod_created_at: Date | null;
  pod_running_at: Date | null;
  vllm_ready_at: Date | null;
  reaper_ready_at: Date | null;
  pod_heartbeat_at: Date | null;
  idle_snooze_until: Date | null;
  extend_count: number;
  idle_minutes: number;
  hard_cap_minutes: number;
  hard_cap_at: Date | null;
  nightly_boundary_at: Date | null;
  hourly_rate_usd: number | string;
  stop_requested_at: Date | null;
  stop_verified_at: Date | null;
  stopped_at: Date | null;
  stop_reason: GpuStopReason | null;
  fail_reason: string | null;
  estimated_cost_usd: number | string | null;
  meta: Record<string, unknown>;
  trial_target_job_id?: string | null;
  created_at: Date;
  updated_at: Date;
}

export interface LiveGpuSpendOptions {
  tz?: string;
  dailyCapUsd?: number;
  monthlyCapUsd?: number;
}

export interface LiveGpuSpend {
  dayStartUtc: Date;
  nextDayStartUtc: Date;
  monthStartUtc: Date;
  nextMonthStartUtc: Date;
  dailyCompletedUsd: number;
  monthlyCompletedUsd: number;
  activeAccruedUsd: number;
  dailyTotalUsd: number;
  monthlyTotalUsd: number;
  activeOverrideUsd: number;
  baseDailyCapUsd: number;
  baseMonthlyCapUsd: number;
  effectiveDailyCapUsd: number;
  effectiveMonthlyCapUsd: number;
  dailyPct: number;
  monthlyPct: number;
  dailyExceeded: boolean;
  monthlyExceeded: boolean;
}

function roundUsd(val: number): number {
  return Math.round(val * 10_000) / 10_000;
}

/**
 * Computes America/Chicago calendar day & month UTC boundaries using pure IANA DST logic.
 */
export function getLocalDayAndMonthBounds(
  nowUtc: Date,
  tz = 'America/Chicago',
): {
  dayStartUtc: Date;
  nextDayStartUtc: Date;
  monthStartUtc: Date;
  nextMonthStartUtc: Date;
} {
  const local = getLocalParts(nowUtc, tz);

  const dayStartUtc = computeLocalDateInstant(local.year, local.month, local.day, '00:00', tz);
  const nextDayDate = new Date(Date.UTC(local.year, local.month - 1, local.day + 1));
  const nextDayStartUtc = computeLocalDateInstant(
    nextDayDate.getUTCFullYear(),
    nextDayDate.getUTCMonth() + 1,
    nextDayDate.getUTCDate(),
    '00:00',
    tz,
  );

  const monthStartUtc = computeLocalDateInstant(local.year, local.month, 1, '00:00', tz);
  const nextMonthYear = local.month === 12 ? local.year + 1 : local.year;
  const nextMonthNum = local.month === 12 ? 1 : local.month + 1;
  const nextMonthStartUtc = computeLocalDateInstant(nextMonthYear, nextMonthNum, 1, '00:00', tz);

  return { dayStartUtc, nextDayStartUtc, monthStartUtc, nextMonthStartUtc };
}

/**
 * Computes live GPU spend for the current America/Chicago day and calendar month:
 * completed sessions' `estimated_cost_usd` PLUS live accrued cost
 * (`hourly_rate_usd * (now - pod_created_at)`) of any active session,
 * compared against `BUDGET_DAILY_USD` / `BUDGET_MONTHLY_USD` + active `budget_overrides`.
 */
export async function computeLiveGpuSpend(
  client: Queryable,
  nowUtc: Date = new Date(),
  opts: LiveGpuSpendOptions = {},
): Promise<LiveGpuSpend> {
  const tz = opts.tz ?? 'America/Chicago';
  const baseDailyCapUsd = opts.dailyCapUsd ?? 25;
  const baseMonthlyCapUsd = opts.monthlyCapUsd ?? 300;
  const { dayStartUtc, nextDayStartUtc, monthStartUtc, nextMonthStartUtc } =
    getLocalDayAndMonthBounds(nowUtc, tz);

  const [completedRes, activeRes, overrideRes] = await Promise.all([
    client.query<{ daily_usd: string | number; monthly_usd: string | number }>(
      `SELECT
         COALESCE(SUM(CASE
           WHEN COALESCE(pod_created_at, started_at) >= $1
            AND COALESCE(pod_created_at, started_at) < $2
           THEN COALESCE(estimated_cost_usd, 0) ELSE 0 END), 0) AS daily_usd,
         COALESCE(SUM(CASE
           WHEN COALESCE(pod_created_at, started_at) >= $3
            AND COALESCE(pod_created_at, started_at) < $4
           THEN COALESCE(estimated_cost_usd, 0) ELSE 0 END), 0) AS monthly_usd
       FROM gpu_sessions
       WHERE status IN ('off', 'failed')
         AND COALESCE(pod_created_at, started_at) >= $3
         AND COALESCE(pod_created_at, started_at) < $4`,
      [
        dayStartUtc.toISOString(),
        nextDayStartUtc.toISOString(),
        monthStartUtc.toISOString(),
        nextMonthStartUtc.toISOString(),
      ],
    ),
    client.query<{ pod_created_at: Date | string; hourly_rate_usd: string | number }>(
      `SELECT pod_created_at, hourly_rate_usd
         FROM gpu_sessions
        WHERE status IN ('starting', 'on', 'draining', 'stopping')
          AND pod_created_at IS NOT NULL`,
    ),
    client.query<{ extra_usd: string | number }>(
      `SELECT COALESCE(SUM(extra_usd), 0) AS extra_usd
         FROM budget_overrides
        WHERE valid_until > $1`,
      [nowUtc.toISOString()],
    ),
  ]);

  const dailyCompletedUsd = Number(completedRes.rows[0]?.daily_usd ?? 0) || 0;
  const monthlyCompletedUsd = Number(completedRes.rows[0]?.monthly_usd ?? 0) || 0;
  const activeOverrideUsd = Number(overrideRes.rows[0]?.extra_usd ?? 0) || 0;

  let activeAccruedUsd = 0;
  for (const row of activeRes.rows) {
    const createdAt =
      row.pod_created_at instanceof Date
        ? row.pod_created_at
        : new Date(row.pod_created_at);
    const rate = Number(row.hourly_rate_usd) || 0;
    const elapsedHours = Math.max(0, (nowUtc.getTime() - createdAt.getTime()) / 3_600_000);
    activeAccruedUsd += rate * elapsedHours;
  }

  const dailyTotalUsd = roundUsd(dailyCompletedUsd + activeAccruedUsd);
  const monthlyTotalUsd = roundUsd(monthlyCompletedUsd + activeAccruedUsd);
  const effectiveDailyCapUsd = roundUsd(baseDailyCapUsd + activeOverrideUsd);
  const effectiveMonthlyCapUsd = roundUsd(baseMonthlyCapUsd + activeOverrideUsd);
  const dailyPct =
    effectiveDailyCapUsd > 0 ? (dailyTotalUsd / effectiveDailyCapUsd) * 100 : 100;
  const monthlyPct =
    effectiveMonthlyCapUsd > 0 ? (monthlyTotalUsd / effectiveMonthlyCapUsd) * 100 : 100;

  return {
    dayStartUtc,
    nextDayStartUtc,
    monthStartUtc,
    nextMonthStartUtc,
    dailyCompletedUsd: roundUsd(dailyCompletedUsd),
    monthlyCompletedUsd: roundUsd(monthlyCompletedUsd),
    activeAccruedUsd: roundUsd(activeAccruedUsd),
    dailyTotalUsd,
    monthlyTotalUsd,
    activeOverrideUsd: roundUsd(activeOverrideUsd),
    baseDailyCapUsd,
    baseMonthlyCapUsd,
    effectiveDailyCapUsd,
    effectiveMonthlyCapUsd,
    dailyPct,
    monthlyPct,
    dailyExceeded: dailyTotalUsd >= effectiveDailyCapUsd,
    monthlyExceeded: monthlyTotalUsd >= effectiveMonthlyCapUsd,
  };
}

export function parseFallbackHourlyRates(
  rawJson: string,
  primaryGpuType: string,
  primaryHourlyRateUsd: number,
): Record<string, number> {
  const map: Record<string, number> = {
    [primaryGpuType]: primaryHourlyRateUsd,
  };
  if (!rawJson.trim()) return map;
  try {
    const parsed = JSON.parse(rawJson) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
        const num = Number(v);
        if (Number.isFinite(num) && num > 0) {
          map[k] = num;
        }
      }
    }
  } catch {
    // Ignore malformed fallback map; primary rate stays default.
  }
  return map;
}

export function parseGpuCandidates(primary: string, fallbacksCsv: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const candidate of [primary, ...fallbacksCsv.split(',')]) {
    const trimmed = candidate.trim();
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed);
      out.push(trimmed);
    }
  }
  return out;
}

export function parseBackoffScheduleSec(csv: string): number[] {
  const values = csv
    .split(',')
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isFinite(n) && n >= 0);
  return values.length > 0 ? values : [30, 60, 120];
}

export type GpuSessionConfig = Pick<
  WorkerConfig,
  | 'DATABASE_URL_MUSIC'
  | 'RUNPOD_TEMPLATE_ID'
  | 'WFDJ_VITAL_ARCHIVE_SHA256'
  | 'RUNPOD_NETWORK_VOLUME_ID'
  | 'RUNPOD_DATACENTER_ID'
  | 'RUNPOD_REGISTRY_AUTH_ID'
  | 'RUNPOD_GPU_TYPE'
  | 'RUNPOD_GPU_FALLBACKS'
  | 'RUNPOD_FALLBACK_HOURLY_RATES_USD'
  | 'RUNPOD_HOURLY_RATE_USD'
  | 'RUNPOD_IDLE_MINUTES'
  | 'RUNPOD_HARD_CAP_MINUTES'
  | 'RUNPOD_STOCK_RETRY_MAX'
  | 'RUNPOD_STOCK_BACKOFF_SEC'
  | 'RUNPOD_POD_PREFIX'
  | 'NIGHTLY_STOP_LOCAL_TIME'
  | 'NIGHTLY_DRAIN_MINUTES'
  | 'BUDGET_DAILY_USD'
  | 'BUDGET_MONTHLY_USD'
  | 'TZ'
>;

export interface EnsureGpuSessionDeps {
  pool: Queryable;
  runpod: RunPodClient;
  tailscale: TailscaleAuthKeyMinter;
  cfg: GpuSessionConfig;
  logger: Logger;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  generateSessionId?: () => string;
  generateVllmApiKey?: () => string;
}

export type EnsureGpuSessionResult =
  | {
      ok: true;
      created: boolean;
      alreadyActive: boolean;
      adopted?: boolean;
      session: GpuSessionRow;
      message: string;
    }
  | {
      ok: false;
      reason:
        | 'nightly_drain'
        | 'budget_cap_daily'
        | 'budget_cap_monthly'
        | 'stockout'
        | 'session_aborted'
        | 'error';
      sessionId?: string;
      spend?: LiveGpuSpend;
      message: string;
    };

function isUniqueViolation(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = (err as { code?: unknown }).code;
  return code === '23505';
}

const ACTIVE_SESSION_SQL = `
SELECT *
  FROM gpu_sessions
 WHERE status IN ('starting', 'on', 'draining', 'stopping')
 ORDER BY created_at DESC
 LIMIT 1`;

/**
 * Ensures an active RunPod GPU studio session exists, enforcing:
 * 1. Nightly drain window refusal (`B - 15 min <= now < B`).
 * 2. Layer 3 live daily & monthly dollar caps (including live accrued active cost).
 * 3. Single-active session uniqueness (`23505` -> return existing active session).
 * 4. Atomic `status = 'starting'` check + `listPods` adopt-by-name before EVERY `POST /pods`.
 * 5. Stock-out retries (`30, 60, 120` s) cycling `RUNPOD_GPU_FALLBACKS` + per-GPU rates.
 * 6. Minimal pod env with zero standing R2 credentials.
 */
export function trialPodMatches(pod: RunPodPod | null, expected: {
  id:string; name:string; image:string; disk:number; gpuType:string; datacenterId:string; networkVolumeId:string;
}): boolean {
  return Boolean(pod && pod.id === expected.id && pod.name === expected.name
    && pod.status !== 'EXITED' && pod.status !== 'TERMINATED'
    && pod.safeCommandAndNetwork === true && pod.image === expected.image && pod.disk === expected.disk
    && pod.gpuType === expected.gpuType && pod.gpuCount === 1
    && pod.ports && pod.ports.length === 0
    && pod.networkMounts && pod.networkMounts.length === 1
    && pod.networkMounts[0]?.volumeId === expected.networkVolumeId
    && pod.networkMounts[0]?.path === '/workspace'
    && pod.cloudType === 'SECURE' && pod.datacenterId === expected.datacenterId
    && pod.costPerHr !== undefined && Number.isFinite(pod.costPerHr)
    && pod.costPerHr >= 0 && pod.costPerHr <= 2.69);
}

export async function ensureGpuSession(
  deps: EnsureGpuSessionDeps,
  actor: ActorIdentity,
  originCommand: GpuOriginCommand,
  trial?: { targetJobId: string; masterSha256: string; sourceEventId: string; approvalRefSha256: string;
    imageRef: string; imageBytes: number; diskGb: number; diskHourlyUsd: number },
): Promise<EnsureGpuSessionResult> {
  const nowFn = deps.now ?? (() => new Date());
  const sleepFn =
    deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const genId = deps.generateSessionId ?? (() => randomUUID());
  const genVllmKey =
    deps.generateVllmApiKey ?? (() => `vllm_${randomBytes(24).toString('hex')}`);
  const { cfg, pool, runpod, tailscale, logger } = deps;

  const startNow = nowFn();
  const trialGpuType = 'NVIDIA RTX PRO 6000 Blackwell Server Edition';

  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  if (trial && (!uuidPattern.test(trial.targetJobId) || !uuidPattern.test(trial.sourceEventId)
      || trial.masterSha256 !== APPROVED_TRIAL_MASTER_SHA256 || !/^[0-9a-f]{64}$/.test(trial.approvalRefSha256)
      || !/^ghcr\.io\/ontrackmarketing-ai\/wfdj-pro6000-qwen-dsh@sha256:[0-9a-f]{64}$/.test(trial.imageRef)
      || !Number.isSafeInteger(trial.imageBytes) || trial.imageBytes <= 0
      || !Number.isInteger(trial.diskGb) || trial.diskGb < 50 || trial.diskGb > 250
      || trial.diskGb * 1_000_000_000 < trial.imageBytes + 10_000_000_000
      || !Number.isFinite(trial.diskHourlyUsd) || trial.diskHourlyUsd < 0 || trial.diskHourlyUsd >= 10_000)) {
    return { ok: false, reason: 'error', message: 'Dedicated trial requires a complete approved target binding.' };
  }
  if (trial && (cfg.RUNPOD_GPU_TYPE !== trialGpuType || cfg.RUNPOD_HOURLY_RATE_USD !== 2.69)) {
    return { ok:false, reason:'error', message:'Dedicated trial requires the approved full GPU SKU and $2.69 hourly rate.' };
  }
  if (trial && !cfg.WFDJ_VITAL_ARCHIVE_SHA256) {
    return {ok:false, reason:'error', message:'Dedicated trial requires the verified Vital archive digest.'};
  }
  if (trial && cfg.RUNPOD_HARD_CAP_MINUTES <= 5) {
    return { ok:false, reason:'error', message:'Dedicated trial hard cap leaves no time before the five-minute teardown margin.' };
  }
  if (trial) {
    const target = await pool.query<{ id: string }>(
      `SELECT j.id FROM jobs j JOIN songs s ON s.id::text=j.payload->>'song_id'
         JOIN source_events e ON e.id=$2 AND e.song_id=s.id AND e.source_kind='slack_file' AND COALESCE(e.payload->>'file_id','')<>''
         JOIN media_objects m ON m.owner_table='songs' AND m.owner_id=s.id AND m.kind='master' AND m.uri=s.master_uri
           AND m.sha256=s.master_sha256 AND m.bytes>0 AND m.deleted_at IS NULL AND (m.expires_at IS NULL OR m.expires_at>now())
        WHERE j.id=$1 AND j.job_type='deconstruct_track' AND j.run_on='runpod' AND j.status='pending'
         AND j.attempts=0 AND j.run_after<=now() AND s.deleted_at IS NULL AND s.master_source='own_recording'
         AND s.master_sha256=$3 AND j.payload->>'master_sha256'=$3 AND j.payload->>'master_uri'=s.master_uri
         AND NOT EXISTS (SELECT 1 FROM gpu_sessions WHERE trial_target_job_id=j.id AND NOT trial_release_safe)
         AND NOT EXISTS (SELECT 1 FROM gpu_sessions WHERE trial_approval_ref_sha256=$4 AND NOT trial_release_safe)`,
      [trial.targetJobId, trial.sourceEventId, trial.masterSha256, trial.approvalRefSha256],
    );
    if (!target.rows[0]) return { ok: false, reason: 'error', message: 'Dedicated trial target is unavailable or already reserved.' };
  }

  // 1. Nightly drain window guard (§10.5)
  const drainStatus = getNightlyDrainStatus(
    startNow,
    cfg.NIGHTLY_STOP_LOCAL_TIME,
    cfg.TZ,
    cfg.NIGHTLY_DRAIN_MINUTES,
  );
  if (
    isInNightlyDrainWindow(startNow, drainStatus.boundaryUtc, cfg.NIGHTLY_DRAIN_MINUTES)
  ) {
    const message = `Nightly stop in ${drainStatus.minutesRemaining} minutes. Try after ${cfg.NIGHTLY_STOP_LOCAL_TIME}.`;
    logger.info('gpu_session_refused_nightly_drain', {
      actorId: actor.actorId,
      originCommand,
      minutesRemaining: drainStatus.minutesRemaining,
      boundaryUtc: drainStatus.boundaryUtc.toISOString(),
    });
    return { ok: false, reason: 'nightly_drain', message };
  }

  // 2. Live daily & monthly dollar cap guard (Layer 3, §10.5)
  const spend = await computeLiveGpuSpend(pool, startNow, {
    tz: cfg.TZ,
    dailyCapUsd: cfg.BUDGET_DAILY_USD,
    monthlyCapUsd: cfg.BUDGET_MONTHLY_USD,
  });

  if (spend.dailyExceeded) {
    const message = `Daily GPU budget cap reached ($${spend.dailyTotalUsd.toFixed(2)} / $${spend.effectiveDailyCapUsd.toFixed(2)} today). Use /budget override to extend.`;
    logger.warn('gpu_session_refused_daily_budget', {
      dailyTotalUsd: spend.dailyTotalUsd,
      effectiveDailyCapUsd: spend.effectiveDailyCapUsd,
      activeAccruedUsd: spend.activeAccruedUsd,
    });
    return { ok: false, reason: 'budget_cap_daily', spend, message };
  }

  if (spend.monthlyExceeded) {
    const message = `Monthly GPU budget cap reached ($${spend.monthlyTotalUsd.toFixed(2)} / $${spend.effectiveMonthlyCapUsd.toFixed(2)} this month). Use /budget override to extend.`;
    logger.warn('gpu_session_refused_monthly_budget', {
      monthlyTotalUsd: spend.monthlyTotalUsd,
      effectiveMonthlyCapUsd: spend.effectiveMonthlyCapUsd,
      activeAccruedUsd: spend.activeAccruedUsd,
    });
    return { ok: false, reason: 'budget_cap_monthly', spend, message };
  }

  // 3. Insert single-active `starting` session row
  const sessionId = genId();
  const podName = `${cfg.RUNPOD_POD_PREFIX}${sessionId.slice(0, 8)}`;
  const hardCapMinutes = trial ? Math.min(30, cfg.RUNPOD_HARD_CAP_MINUTES) : cfg.RUNPOD_HARD_CAP_MINUTES;
  const hardCapAt = new Date(startNow.getTime() + hardCapMinutes * 60_000);
  const nightlyBoundaryAt = drainStatus.boundaryUtc;
  const startedBySlackUser =
    actor.actorType === 'curator' || actor.actorType === 'collaborator'
      ? actor.actorId
      : null;

  let session: GpuSessionRow;
  try {
    const ins = await pool.query<GpuSessionRow>(
      `INSERT INTO gpu_sessions (
         id, provider, template_id, gpu_type, status, pod_name,
         started_by_slack_user, started_by_actor_type, started_by_actor_id,
         origin_command, started_at, last_activity_at,
         idle_minutes, hard_cap_minutes, hard_cap_at, nightly_boundary_at,
         hourly_rate_usd, trial_target_job_id, trial_master_sha256, trial_source_event_id, trial_approval_ref_sha256,
         trial_image_ref, trial_image_bytes, trial_disk_gb, trial_disk_hourly_usd
       )
       VALUES (
         $1, 'runpod', $2, $3, 'starting', $4,
         $5, $6, $7,
         $8, $9, $9,
         $10, $11, $12, $13,
         $14, $15, $16, $17, $18, $19, $20, $21, $22
       )
       RETURNING *`,
      [
        sessionId,
        cfg.RUNPOD_TEMPLATE_ID,
        cfg.RUNPOD_GPU_TYPE,
        podName,
        startedBySlackUser,
        actor.actorType,
        actor.actorId,
        originCommand,
        startNow.toISOString(),
        cfg.RUNPOD_IDLE_MINUTES,
        hardCapMinutes,
        hardCapAt.toISOString(),
        nightlyBoundaryAt.toISOString(),
        cfg.RUNPOD_HOURLY_RATE_USD,
        trial?.targetJobId ?? null,
        trial?.masterSha256 ?? null,
        trial?.sourceEventId ?? null,
        trial?.approvalRefSha256 ?? null,
        trial?.imageRef ?? null,
        trial?.imageBytes ?? null,
        trial?.diskGb ?? null,
        trial?.diskHourlyUsd ?? null,
      ],
    );
    const inserted = ins.rows[0];
    if (!inserted) {
      throw new Error('INSERT INTO gpu_sessions did not return a row');
    }
    session = inserted;
  } catch (err) {
    if (isUniqueViolation(err)) {
      const existingRes = await pool.query<GpuSessionRow>(ACTIVE_SESSION_SQL);
      const existing = existingRes.rows[0];
      if (existing) {
        if (trial || existing.trial_target_job_id) {
          return { ok: false, reason: 'error', message: 'A dedicated trial cannot reuse an active GPU session.' };
        }
        logger.info('gpu_session_already_active', {
          existingSessionId: existing.id,
          status: existing.status,
        });
        return {
          ok: true,
          created: false,
          alreadyActive: true,
          session: existing,
          message: `Studio is already ${existing.status}`,
        };
      }
      if (trial) return { ok: false, reason: 'error', message: 'Dedicated trial target was already reserved.' };
    }
    throw err;
  }

  const releaseDefiniteNoCreate = async (): Promise<void> => {
    if (!trial) return;
    // Never release an ambiguous create: only explicitly proven no-create
    // failures call this, after the session is marked failed without a pod ID.
    await pool.query(`UPDATE gpu_sessions SET trial_release_safe=true
      WHERE id=$1 AND status='failed' AND pod_id IS NULL`, [sessionId]);
  };

  // 4. Provision on RunPod (OUTSIDE any Postgres transaction)
  const gpuCandidates = trial ? [trialGpuType] : parseGpuCandidates(cfg.RUNPOD_GPU_TYPE, cfg.RUNPOD_GPU_FALLBACKS);
  const rateLookup = parseFallbackHourlyRates(
    cfg.RUNPOD_FALLBACK_HOURLY_RATES_USD,
    cfg.RUNPOD_GPU_TYPE,
    cfg.RUNPOD_HOURLY_RATE_USD,
  );
  const backoffScheduleSec = parseBackoffScheduleSec(cfg.RUNPOD_STOCK_BACKOFF_SEC);
  const maxRetries = Math.max(0, cfg.RUNPOD_STOCK_RETRY_MAX);

  // Ephemeral per-session secrets minted once per session attempt
  const vllmApiKey = genVllmKey();
  let tailscaleAuthKey: string;
  try {
    tailscaleAuthKey = await tailscale.mintStudioAuthKey({
      description: `${podName} (${sessionId})`,
      expirySeconds: 3600,
    });
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    await pool.query(
      `UPDATE gpu_sessions
          SET status = 'failed', stop_reason = 'error', fail_reason = $2,
              stopped_at = now(), updated_at = now()
        WHERE id = $1 AND status = 'starting'`,
      [sessionId, `Tailscale key mint failed: ${errMsg.slice(0, 500)}`],
    );
    await releaseDefiniteNoCreate();
    return {
      ok: false,
      reason: 'error',
      sessionId,
      message: `Failed to mint Tailscale studio key: ${errMsg}`,
    };
  }

  // Strictly scoped pod environment: ZERO standing R2 secrets!
  const podEnv: Record<string, string> = {
    DATABASE_URL_MUSIC: cfg.DATABASE_URL_MUSIC,
    WFDJ_SESSION_ID: sessionId,
    POD_SESSION_STARTED_AT_EPOCH: String(Math.floor(startNow.getTime() / 1000)),
    VLLM_API_KEY: vllmApiKey,
    NIGHTLY_BOUNDARY_AT: nightlyBoundaryAt.toISOString(),
    TAILSCALE_AUTHKEY_STUDIO: tailscaleAuthKey,
  };
  if (cfg.WFDJ_VITAL_ARCHIVE_SHA256) podEnv.WFDJ_VITAL_ARCHIVE_SHA256 = cfg.WFDJ_VITAL_ARCHIVE_SHA256;
  if (trial) {
    podEnv.WFDJ_TRIAL_JOB_ID = trial.targetJobId;
    podEnv.POD_GUARD_MAX_UPTIME_MIN = String(hardCapMinutes - 5);
  }

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    // 4a. Atomically verify session is STILL 'starting' before every RunPod call
    const checkRes = await pool.query<{ status: GpuSessionStatus }>(
      `SELECT status FROM gpu_sessions WHERE id = $1`,
      [sessionId],
    );
    const currentStatus = checkRes.rows[0]?.status;
    if (currentStatus !== 'starting') {
      logger.warn('gpu_session_aborted_before_create', {
        sessionId,
        currentStatus: currentStatus ?? 'missing',
        attempt,
      });
      return {
        ok: false,
        reason: 'session_aborted',
        sessionId,
        message: `Session ${sessionId} is no longer starting (status=${currentStatus ?? 'missing'})`,
      };
    }
    if (trial) {
      const stillEligible = await pool.query<{ ok: boolean }>(
        `SELECT EXISTS (SELECT 1 FROM gpu_sessions s JOIN jobs j ON j.id=s.trial_target_job_id
          WHERE s.id=$1 AND s.status='starting' AND s.stop_requested_at IS NULL AND s.trial_target_job_id=$2
            AND s.hard_cap_at>now() + interval '5 minutes'
            AND j.job_type='deconstruct_track' AND j.run_on='runpod' AND j.status='pending'
            AND j.attempts=0 AND j.run_after<=now() AND public.trial_job_authorized(s.id,j.id)) AS ok`, [sessionId, trial.targetJobId]);
      if (!stillEligible.rows[0]?.ok) {
        await pool.query(`UPDATE gpu_sessions SET status='failed', stop_reason='error',
          fail_reason='Dedicated trial target no longer eligible', stopped_at=now(), updated_at=now()
          WHERE id=$1 AND status='starting'`, [sessionId]);
        await releaseDefiniteNoCreate();
        return {ok:false, reason:'session_aborted', sessionId, message:'Dedicated trial target is no longer eligible.'};
      }
    }

    const gpuTypeId = gpuCandidates[attempt % gpuCandidates.length]!;
    const hourlyRateUsd = trial ? 2.69 : (rateLookup[gpuTypeId] ?? cfg.RUNPOD_HOURLY_RATE_USD);

    // 4b. Idempotency adopt-by-name before creating a pod
    let pod: RunPodPod | null = null;
    let adopted = false;
    try {
      const existingPods = await runpod.listPods();
      const match = existingPods.find(
        (p) => p.name === podName && p.status !== 'TERMINATED',
      );
      if (match) {
        pod = match;
        adopted = true;
        logger.info('gpu_session_adopted_existing_pod', {
          sessionId,
          podId: match.id,
          podName,
          status: match.status,
        });
      }
    } catch (err) {
      logger.warn('gpu_session_list_pods_before_create_failed', { sessionId, attempt, err });
      if (attempt < maxRetries) {
        const delay = backoffScheduleSec[Math.min(attempt, backoffScheduleSec.length - 1)] ?? 30;
        await sleepFn(delay * 1000);
        continue;
      }
      // No create with an uncertain outcome occurred in this invocation: such
      // failures return immediately below. Release this session after discovery
      // failure rather than permanently blocking a retry that can start afresh.
      const message = 'Runpod inventory unavailable; no create was attempted or accepted';
      await pool.query(
        `UPDATE gpu_sessions SET status = 'failed', stop_reason = 'error', fail_reason = $2,
                stopped_at = now(), updated_at = now() WHERE id = $1 AND status = 'starting'`,
        [sessionId, message],
      );
      await releaseDefiniteNoCreate();
      return { ok: false, reason: 'error', sessionId, message };
    }

    // 4c. Create pod if not adopted
    if (!pod) {
      if (trial) {
        const allocation = await pool.query(`SELECT id FROM gpu_sessions
          WHERE id=$1 AND status='starting' AND stop_requested_at IS NULL
            AND hard_cap_at>now() + interval '5 minutes'`, [sessionId]);
        if (!allocation.rowCount) {
          await pool.query(`UPDATE gpu_sessions SET status='failed', stopped_at=now(), updated_at=now()
            WHERE id=$1 AND status IN ('starting','stopping') AND pod_id IS NULL`, [sessionId]);
          await releaseDefiniteNoCreate();
          return {ok:false, reason:'session_aborted', sessionId, message:'Trial stopped before provider allocation.'};
        }
      }
      try {
        pod = await runpod.createPod({
          name: podName,
          templateId: cfg.RUNPOD_TEMPLATE_ID,
          gpuTypeId,
          gpuCount: 1,
          cloud: 'SECURE',
          datacenterId: cfg.RUNPOD_DATACENTER_ID,
          networkVolumeId: cfg.RUNPOD_NETWORK_VOLUME_ID,
          volumeMountPath: '/workspace',
          registryAuthId: cfg.RUNPOD_REGISTRY_AUTH_ID,
          ports: [],
          ...(trial ? {image:trial.imageRef, disk:trial.diskGb} : {}),
          env: podEnv,
          tags: {
            wfdj: 'studio',
            session: sessionId,
          },
        });
      } catch (err) {
        if (trial && err instanceof RunPodApiError && err.isStockout
            && !/insufficient capacity|no capacity|out of stock/i.test(err.body)) {
          return {ok:false, reason:'error', sessionId,
            message:'RunPod create outcome is ambiguous; the trial reservation remains active for reconciliation.'};
        }
        if (err instanceof RunPodApiError && err.isStockout) {
          logger.warn('gpu_session_stockout', {
            sessionId,
            attempt,
            maxRetries,
            gpuTypeId,
            datacenterId: cfg.RUNPOD_DATACENTER_ID,
          });
          if (attempt < maxRetries) {
            const backoffSec =
              backoffScheduleSec[Math.min(attempt, backoffScheduleSec.length - 1)] ?? 30;
            await sleepFn(backoffSec * 1000);
            continue;
          }
          // Exhausted stock-out retries
          const message = `No RTX PRO 6000 capacity in ${cfg.RUNPOD_DATACENTER_ID}. Try again later.`;
          await pool.query(
            `UPDATE gpu_sessions
                SET status = 'failed',
                    stop_reason = 'stockout',
                    fail_reason = $2,
                    stopped_at = now(),
                    updated_at = now()
              WHERE id = $1 AND status = 'starting'`,
            [sessionId, message],
          );
          await releaseDefiniteNoCreate();
          return { ok: false, reason: 'stockout', sessionId, message };
        }

        const errMsg = err instanceof Error ? err.message : String(err);
        // A timeout or server error may have created a pod despite the missing response.
        // Retain the active lock and let discovery/reconciliation resolve it.
        if (!(err instanceof RunPodApiError) || err.isRetryable || err.status === 0) {
          return { ok: false, reason: 'error', sessionId, message: `Runpod create outcome uncertain: ${errMsg}` };
        }
        await pool.query(
          `UPDATE gpu_sessions
              SET status = 'failed',
                  stop_reason = 'error',
                  fail_reason = $2,
                  stopped_at = now(),
                  updated_at = now()
            WHERE id = $1 AND status = 'starting'`,
          [sessionId, errMsg.slice(0, 1000)],
        );
        return {
          ok: false,
          reason: 'error',
          sessionId,
          message: `RunPod create failed: ${errMsg}`,
        };
      }
    }

    // Missing scope fields are not evidence of compliance. Read the created pod
    // once, then terminate and retain the reservation if scope cannot be proven.
    if (trial) {
      const createdPod = pod;
      const stopCreatedTrial = async (reason: string): Promise<void> => {
        try {
          await pool.query(`UPDATE gpu_sessions SET status='stopping', pod_id=$2,
            pod_created_at=COALESCE(pod_created_at,$3), stop_reason=COALESCE(stop_reason,'error'),
            fail_reason=$4, updated_at=now()
            WHERE id=$1 AND status IN ('starting','stopping') AND (pod_id IS NULL OR pod_id=$2)`,
          [sessionId, createdPod.id, createdPod.createdAt ?? startNow, reason]);
        } finally {
          await runpod.terminatePod(createdPod.id).catch(() => undefined);
        }
      };
      let observedPod = null;
      try { observedPod = await runpod.getPod(createdPod.id); } catch { /* fail closed below */ }
      if (!trialPodMatches(observedPod, {id:createdPod.id, name:podName, image:trial.imageRef,
        disk:trial.diskGb, gpuType:trialGpuType, datacenterId:cfg.RUNPOD_DATACENTER_ID,
        networkVolumeId:cfg.RUNPOD_NETWORK_VOLUME_ID})) {
        await stopCreatedTrial('Provider response did not prove dedicated trial scope');
        return {ok:false, reason:'session_aborted', sessionId,
          message:'Provider scope could not be verified; termination requires verification.'};
      }
      let verified = false;
      try {
        const update = await pool.query(`UPDATE gpu_sessions SET trial_scope_verified_at=now(), pod_id=$2,
          pod_created_at=COALESCE(pod_created_at,now()), updated_at=now()
          WHERE id=$1 AND status='starting' AND stop_requested_at IS NULL
            AND hard_cap_at>now() + interval '5 minutes'
            AND public.trial_job_authorized(id,trial_target_job_id) RETURNING id`, [sessionId, createdPod.id]);
        verified = Boolean(update.rowCount);
      } catch { /* no release without a durable record */ }
      if (!verified) {
        await stopCreatedTrial('Trial authorization expired before release');
        return {ok:false, reason:'session_aborted', sessionId,
          message:'Trial authorization expired before release; termination requires verification.'};
      }
      if (!observedPod) throw new Error('Verified pod disappeared');
      pod = observedPod;
    }

    // 4d. Ensure required tags are set on the pod (soft-fail if already tagged)
    try {
      await runpod.tagPod(pod.id, { wfdj: 'studio', session: sessionId });
    } catch (err) {
      logger.warn('gpu_session_tag_pod_warn', { sessionId, podId: pod.id, err });
    }

    // 4e. Write pod_id + pod_created_at guarded by WHERE status='starting'
    const actualGpuType = pod.gpuType ?? gpuTypeId;
    const actualRate = rateLookup[actualGpuType] ?? hourlyRateUsd;
    const podCreatedAt = pod.createdAt ? new Date(pod.createdAt) : nowFn();

    const upd = await pool.query<GpuSessionRow>(
      `UPDATE gpu_sessions
          SET pod_id = $2,
              pod_created_at = $3,
              gpu_type = $4,
              hourly_rate_usd = $5,
              updated_at = now()
        WHERE id = $1
          AND (status = 'starting' OR ($6::boolean AND status = 'on' AND trial_scope_verified_at IS NOT NULL))
          AND (NOT $6::boolean OR (stop_requested_at IS NULL AND pod_id=$2))
        RETURNING *`,
      [sessionId, pod.id, podCreatedAt.toISOString(), actualGpuType, actualRate, Boolean(trial)],
    );

    if ((upd.rowCount ?? 0) === 0 || !upd.rows[0]) {
      // Watchdog aborted/timed out the session while createPod was in flight!
      // Terminate immediately to prevent leaving a billing orphan pod.
      logger.warn('gpu_session_lost_starting_guard_terminating_pod', {
        sessionId,
        podId: pod.id,
      });
      await runpod.terminatePod(pod.id).catch((termErr) => {
        logger.error('gpu_session_abort_terminate_failed', {
          sessionId,
          podId: pod.id,
          err: termErr,
        });
      });
      return {
        ok: false,
        reason: 'session_aborted',
        sessionId,
        message: `Session ${sessionId} exited starting state during create; terminated pod ${pod.id}`,
      };
    }

    session = upd.rows[0];
    logger.info('gpu_session_provisioned', {
      sessionId: session.id,
      podId: pod.id,
      podName,
      gpuType: actualGpuType,
      hourlyRateUsd: actualRate,
      adopted,
    });

    return {
      ok: true,
      created: true,
      alreadyActive: false,
      adopted,
      session,
      message: `Studio starting (${podName}, pod ${pod.id})`,
    };
  }

  // Unreachable safeguard
  return {
    ok: false,
    reason: 'stockout',
    sessionId,
    message: `No RTX PRO 6000 capacity in ${cfg.RUNPOD_DATACENTER_ID}. Try again later.`,
  };
}

export interface GpuStartHandlerDeps extends EnsureGpuSessionDeps {
  onStatusUpdate?: (
    ctx: JobContext,
    result: EnsureGpuSessionResult,
  ) => Promise<void>;
}

/**
 * Factory for the `gpu_start` interactive job handler (invoked by `/music start`).
 */
export function createGpuStartHandler(deps: GpuStartHandlerDeps): JobHandler {
  return async (ctx: JobContext): Promise<Record<string, unknown>> => {
    const originRaw = ctx.job.payload.origin_command;
    const originCommand: GpuOriginCommand =
      originRaw === 'music_make' ? 'music_make' : 'music_start';

    await ctx.progress('checking_guards_and_provisioning_pod');
    const result = await ensureGpuSession(
      deps,
      {
        actorType: ctx.job.actor_type,
        actorId: ctx.job.actor_id,
      },
      originCommand,
    );

    if (deps.onStatusUpdate) {
      await deps.onStatusUpdate(ctx, result).catch((err) => {
        ctx.logger.warn('gpu_start_status_callback_error', { err });
      });
    }

    if (!result.ok && result.reason === 'error') {
      throw new NonRetryableJobError(result.message, 'gpu_start_error');
    }

    return result.ok
      ? {
          ok: true,
          session_id: result.session.id,
          pod_id: result.session.pod_id,
          pod_name: result.session.pod_name,
          status: result.session.status,
          already_active: result.alreadyActive,
          adopted: result.adopted ?? false,
          message: result.message,
        }
      : {
          ok: false,
          reason: result.reason,
          session_id: result.sessionId ?? null,
          message: result.message,
        };
  };
}

/**
 * Convenience alias matching Wave 4 export contract (`gpuStartHandler`).
 */
export const gpuStartHandler = createGpuStartHandler;
