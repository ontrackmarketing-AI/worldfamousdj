/**
 * GPU Session State Machine & 5-Layer Billing Guards (Layers 1–3 on ttt-ci)
 * (WFDJ-PRD.md §10.4, §10.5, §12.1).
 *
 * Handles:
 * - `starting` pod_id=NULL timeout (420 s) + orphan cleanup by `pod_name`
 * - `starting` RUNNING poll + health_fail timeout (300 s) + `starting -> on` on vllm+reaper ready
 * - `on -> draining` at `nightly_boundary_at - 15 min` or live budget cap (80% warn + 100% drain)
 * - `draining -> stopping` IMMEDIATELY once 0 pod jobs are running (or 15 min max drain timeout)
 * - Idle deadline (paused ONLY while a pod job is `running` AND `progress_at` within stall window; 5 min warn)
 * - 4 h `hard_cap_at` and manual `stop_requested_at`
 * - `stopping -> off` verified terminate (5 s poll up to 120 s; lock held & critical alert every 5 min if unverified)
 * - 60 s orphan reconciler (`wfdj-studio-*` / `wfdj=studio` > 5 min old, ignoring `wfdj-seed-*`)
 */

import {
  JOB_SPECS,
  getLocalParts,
  recordIncident,
  type GpuStopReason,
  type JobType,
  type Logger,
  type Queryable,
  type WatchdogConfig,
} from '../shared/index.js';
import type { RunPodClient, RunPodPod } from '../worker/clients/runpod.js';
import { computeLiveGpuSpend, type GpuSessionRow } from '../worker/gpu-session.js';

export type GpuWatchdogConfig = Pick<
  WatchdogConfig,
  | 'RUNPOD_IDLE_MINUTES'
  | 'RUNPOD_IDLE_WARN_MINUTES'
  | 'RUNPOD_HARD_CAP_MINUTES'
  | 'RUNPOD_PROVISION_TIMEOUT_SEC'
  | 'RUNPOD_HEALTH_TIMEOUT_SEC'
  | 'RUNPOD_ORPHAN_GRACE_SEC'
  | 'RUNPOD_STOP_VERIFY_SEC'
  | 'RUNPOD_POD_PREFIX'
  | 'NIGHTLY_DRAIN_MINUTES'
  | 'BUDGET_DAILY_USD'
  | 'BUDGET_MONTHLY_USD'
  | 'BUDGET_WARN_PCT'
  | 'TZ'
>;

export interface GpuWatchdogOptions {
  pool: Queryable;
  runpod: RunPodClient;
  cfg: GpuWatchdogConfig;
  logger: Logger;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  /** Poll interval while verifying termination (default 5000 ms). */
  stopVerifyPollMs?: number;
  /** Heartbeat staleness threshold while `on` (default 120000 ms). */
  podHeartbeatTimeoutMs?: number;
  onIdleWarning?: (session: GpuSessionRow, minutesRemaining: number) => Promise<void>;
}

export interface ReconcileSessionResult {
  action:
    | 'none'
    | 'waiting_starting'
    | 'pod_running_noted'
    | 'became_on'
    | 'provision_timeout'
    | 'health_fail'
    | 'pod_lost_error'
    | 'draining_started'
    | 'stopping_started'
    | 'idle_warning'
    | 'waiting_drain'
    | 'stopped_verified'
    | 'stop_unverified'
    | 'steady_on';
  sessionId?: string;
  stopReason?: GpuStopReason;
  estimatedCostUsd?: number;
  idlePaused?: boolean;
}

export interface ReconcileOrphansResult {
  inspectedCount: number;
  killedPodIds: string[];
  sparedPodIds: string[];
}

function toMs(val: Date | string | null | undefined): number | null {
  if (!val) return null;
  if (val instanceof Date) return val.getTime();
  const ms = Date.parse(val);
  return Number.isNaN(ms) ? null : ms;
}

function isPodGone(pod: RunPodPod | null): boolean {
  return pod === null;
}

function roundUsd(val: number): number {
  return Math.round(val * 10_000) / 10_000;
}

export class GpuWatchdog {
  private readonly pool: Queryable;
  private readonly runpod: RunPodClient;
  private readonly cfg: GpuWatchdogConfig;
  private readonly logger: Logger;
  private readonly now: () => Date;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly stopVerifyPollMs: number;
  private readonly podHeartbeatTimeoutMs: number;
  private readonly onIdleWarning?: (
    session: GpuSessionRow,
    minutesRemaining: number,
  ) => Promise<void>;

  constructor(opts: GpuWatchdogOptions) {
    this.pool = opts.pool;
    this.runpod = opts.runpod;
    this.cfg = opts.cfg;
    this.logger = opts.logger.child({ component: 'gpu_watchdog' });
    this.now = opts.now ?? (() => new Date());
    this.sleep =
      opts.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    this.stopVerifyPollMs = opts.stopVerifyPollMs ?? 5_000;
    this.podHeartbeatTimeoutMs = opts.podHeartbeatTimeoutMs ?? 120_000;
    this.onIdleWarning = opts.onIdleWarning;
  }

  /**
   * Terminates a pod and polls `GET /pods/{id}` every `stopVerifyPollMs` (default 5 s)
   * until GET returns 404, up to `RUNPOD_STOP_VERIFY_SEC` (default 120 s).
   */
  async terminateAndVerify(
    podId: string,
    maxWaitSec = this.cfg.RUNPOD_STOP_VERIFY_SEC,
  ): Promise<boolean> {
    try {
      await this.runpod.terminatePod(podId);
    } catch (err) {
      this.logger.error('gpu_terminate_call_failed', { podId, err });
    }

    const maxWaitMs = Math.max(0, maxWaitSec) * 1000;
    const pollMs = Math.max(1, this.stopVerifyPollMs);
    const maxPolls = Math.max(1, Math.ceil(maxWaitMs / pollMs) + 1);
    const startMs = this.now().getTime();

    for (let i = 0; i < maxPolls; i += 1) {
      try {
        const pod = await this.runpod.getPod(podId);
        if (isPodGone(pod)) {
          return true;
        }
      } catch (err) {
        this.logger.warn('gpu_terminate_verify_poll_error', { podId, attempt: i, err });
      }

      const elapsedMs = this.now().getTime() - startMs;
      if (elapsedMs >= maxWaitMs) {
        break;
      }
      await this.sleep(Math.min(pollMs, Math.max(0, maxWaitMs - elapsedMs)));
    }

    return false;
  }

  /**
   * Drives one tick of the §10.4–§10.5 GPU session state machine.
   */
  async reconcileActiveSession(nowOverride?: Date): Promise<ReconcileSessionResult> {
    const nowUtc = nowOverride ?? this.now();

    const activeRes = await this.pool.query<GpuSessionRow>(
      `SELECT *
         FROM gpu_sessions
        WHERE status IN ('starting', 'on', 'draining', 'stopping')
        ORDER BY created_at DESC
        LIMIT 1`,
    );
    const session = activeRes.rows[0];
    if (!session) {
      return { action: 'none' };
    }

    switch (session.status) {
      case 'starting':
        return this.handleStarting(session, nowUtc);
      case 'on':
        return this.handleOn(session, nowUtc);
      case 'draining':
        return this.handleDraining(session, nowUtc);
      case 'stopping':
        return this.handleStopping(session, nowUtc);
      default:
        return { action: 'none', sessionId: session.id };
    }
  }

  private async handleStarting(
    session: GpuSessionRow,
    nowUtc: Date,
  ): Promise<ReconcileSessionResult> {
    const nowMs = nowUtc.getTime();
    const startedAtMs = toMs(session.started_at) ?? nowMs;
    const provisionTimeoutMs = this.cfg.RUNPOD_PROVISION_TIMEOUT_SEC * 1000;
    const healthTimeoutMs = this.cfg.RUNPOD_HEALTH_TIMEOUT_SEC * 1000;

    const capMs = toMs(session.hard_cap_at);
    if (session.trial_target_job_id) {
      const stopReason = session.stop_requested_at ? 'manual'
        : capMs !== null && nowMs >= capMs - 5 * 60_000 ? 'hard_cap' : null;
      if (stopReason) {
        const changed = await this.transitionToStopping(session.id, stopReason, nowUtc.toISOString());
        return {action:changed ? 'stopping_started' : 'waiting_starting', sessionId:session.id, stopReason};
      }
    }

    // 1. pod_id IS NULL -> check provision timeout (420 s)
    if (!session.pod_id) {
      if (nowMs - startedAtMs > provisionTimeoutMs) {
        // An empty or failed inventory cannot prove an in-flight create did not
        // allocate a pod. Keep the single-active lock until a matching pod is
        // found and termination is verified; never release it on discovery error.
        try {
          const pods = await this.runpod.listPods();
          const matches = pods.filter((p) => p.name === session.pod_name && !isPodGone(p));
          if (matches.length === 1) {
            await this.pool.query(
              `UPDATE gpu_sessions SET pod_id = $2, status = 'stopping', stop_reason = 'provision_timeout', updated_at = $3, pod_created_at = $4 WHERE id = $1 AND status = 'starting'`,
              [session.id, matches[0]!.id, nowUtc.toISOString(), matches[0]!.createdAt ?? session.started_at],
            );
          }
        } catch (err) {
          this.logger.error('gpu_provision_timeout_cleanup_error', { sessionId: session.id, err });
        }

        await recordIncident(this.pool, {
          severity: 'critical',
          source: 'watchdog',
          gpuSessionId: session.id,
          dedupeKey: `gpu:provision_timeout:${session.id}:${Math.floor(nowMs / 300_000)}`,
          message: `GPU session \`${session.id}\` timed out during provisioning (${this.cfg.RUNPOD_PROVISION_TIMEOUT_SEC} s with pod_id=NULL).`,
        });

        return {
          action: 'provision_timeout',
          sessionId: session.id,
          stopReason: 'provision_timeout',
        };
      }
      return { action: 'waiting_starting', sessionId: session.id };
    }

    // A dedicated deconstruction trial deliberately has no vLLM readiness.
    // Its fresh worker heartbeat, scoped to this session, is its readiness signal.
    const heartbeatMs = toMs(session.pod_heartbeat_at);
    const trialReady = Boolean(session.trial_target_job_id && heartbeatMs !== null
      && heartbeatMs >= startedAtMs && heartbeatMs <= nowMs + 5_000
      && nowMs - heartbeatMs <= this.podHeartbeatTimeoutMs);
    if (trialReady || (!session.trial_target_job_id && session.vllm_ready_at && session.reaper_ready_at)) {
      const updated = await this.pool.query(
        `UPDATE gpu_sessions
            SET status = 'on',
                last_activity_at = GREATEST(last_activity_at, $2::timestamptz),
                updated_at = $2
          WHERE id = $1
            AND status = 'starting'
            AND (trial_target_job_id IS NULL OR stop_requested_at IS NULL)`,
        [session.id, nowUtc.toISOString()],
      );
      if (!updated.rowCount) return {action:'waiting_starting', sessionId:session.id};
      this.logger.info('gpu_session_became_on', {
        sessionId: session.id,
        podId: session.pod_id,
      });
      return { action: 'became_on', sessionId: session.id };
    }

    // 3. Poll RunPod pod status
    const pod = await this.runpod.getPod(session.pod_id);
    if (!pod) {
      // A newly created pod may not yet be visible in GET. Never unlock on a
      // single early 404; allow provisioning time before attempting cleanup.
      if (nowMs - startedAtMs <= provisionTimeoutMs) {
        return { action: 'waiting_starting', sessionId: session.id };
      }
      return this.failAndTerminateSession(session, nowUtc, 'health_fail',
        `Pod ${session.pod_id} remained unavailable past the provisioning deadline`);
    }
    if (pod.status === 'EXITED' || pod.status === 'TERMINATED') {
      return this.failAndTerminateSession(session, nowUtc, 'error',
        `Pod ${session.pod_id} exited during startup (status=${pod.status})`);
    }

    let podRunningAtMs = toMs(session.pod_running_at);
    if (pod.status === 'RUNNING' && podRunningAtMs === null) {
      await this.pool.query(
        `UPDATE gpu_sessions
            SET pod_running_at = $2,
                updated_at = $2
          WHERE id = $1
            AND status = 'starting'
            AND pod_running_at IS NULL`,
        [session.id, nowUtc.toISOString()],
      );
      podRunningAtMs = nowMs;
      return { action: 'pod_running_noted', sessionId: session.id };
    }

    // 4. Check provision timeout (not RUNNING within 420 s of create)
    const createdAtMs = toMs(session.pod_created_at) ?? startedAtMs;
    if (podRunningAtMs === null && nowMs - createdAtMs > provisionTimeoutMs) {
      return this.failAndTerminateSession(
        session,
        nowUtc,
        'health_fail',
        `Pod ${session.pod_id} did not reach RUNNING within ${this.cfg.RUNPOD_PROVISION_TIMEOUT_SEC} s`,
      );
    }

    // 5. Check health timeout (vllm/reaper not ready within 300 s of pod_running_at)
    if (podRunningAtMs !== null && nowMs - podRunningAtMs > healthTimeoutMs) {
      return this.failAndTerminateSession(
        session,
        nowUtc,
        'health_fail',
        `Pod ${session.pod_id} failed readiness check (vllm/reaper not ready within ${this.cfg.RUNPOD_HEALTH_TIMEOUT_SEC} s)`,
      );
    }

    return { action: 'waiting_starting', sessionId: session.id };
  }

  private async failAndTerminateSession(
    session: GpuSessionRow,
    nowUtc: Date,
    stopReason: GpuStopReason,
    failReason: string,
  ): Promise<ReconcileSessionResult> {
    if (session.pod_id) {
      const verified = await this.terminateAndVerify(session.pod_id);
      if (!verified) {
        // Hold lock in `stopping` so no new pod can boot beside a zombie!
        await this.pool.query(
          `UPDATE gpu_sessions
              SET status = 'stopping',
                  stop_reason = $2,
                  fail_reason = $3,
                  updated_at = $4
            WHERE id = $1
              AND status IN ('starting', 'on', 'draining')`,
          [session.id, stopReason, failReason, nowUtc.toISOString()],
        );
        await this.emitStopUnverifiedCritical(session.id, session.pod_id, nowUtc);
        return { action: 'stop_unverified', sessionId: session.id, stopReason };
      }
    }

    const verifiedAt = this.now();
    const estimatedCostUsd = this.computeSessionCost(session, verifiedAt);
    await this.pool.query(
      `UPDATE gpu_sessions
          SET status = 'failed',
              stop_reason = $2,
              fail_reason = $3,
              stopped_at = $4,
              stop_verified_at = $4,
              estimated_cost_usd = $5,
              updated_at = $4
        WHERE id = $1
          AND status IN ('starting', 'on', 'draining')`,
      [session.id, stopReason, failReason, verifiedAt.toISOString(), estimatedCostUsd],
    );

    await recordIncident(this.pool, {
      severity: 'error',
      source: 'watchdog',
      gpuSessionId: session.id,
      dedupeKey: `gpu:${stopReason}:${session.id}`,
      message: `GPU session \`${session.id}\` failed (${stopReason}): ${failReason}`,
    });

    return {
      action: stopReason === 'health_fail' ? 'health_fail' : 'pod_lost_error',
      sessionId: session.id,
      stopReason,
      estimatedCostUsd,
    };
  }

  private async handleOn(
    session: GpuSessionRow,
    nowUtc: Date,
  ): Promise<ReconcileSessionResult> {
    const nowMs = nowUtc.getTime();
    const nowIso = nowUtc.toISOString();

    // 1. Manual stop requested by /music stop
    if (session.stop_requested_at) {
      await this.transitionToStopping(session.id, 'manual', nowIso);
      return { action: 'stopping_started', sessionId: session.id, stopReason: 'manual' };
    }

    const hardCapMs = toMs(session.hard_cap_at);
    if (hardCapMs !== null && nowMs >= hardCapMs - (session.trial_target_job_id ? 5 * 60_000 : 0)) {
      await this.transitionToStopping(session.id, 'hard_cap', nowIso);
      return { action: 'stopping_started', sessionId: session.id, stopReason: 'hard_cap' };
    }

    // 2. Pod liveness check: EXITED/missing on RunPod OR stale pod_heartbeat_at (>120 s)
    if (session.pod_id) {
      const pod = await this.runpod.getPod(session.pod_id);
      if (!pod || pod.status === 'EXITED' || pod.status === 'TERMINATED') {
        await this.requeueSessionPodJobs(session.id, 'pod_lost');
        return this.failAndTerminateSession(
          session,
          nowUtc,
          'error',
          `Pod ${session.pod_id} reported ${pod?.status ?? '404'} while session was on`,
        );
      }
    }

    const podHbMs = toMs(session.pod_heartbeat_at);
    if (podHbMs !== null && nowMs - podHbMs > this.podHeartbeatTimeoutMs) {
      await this.requeueSessionPodJobs(session.id, 'pod_heartbeat_lost');
      return this.failAndTerminateSession(
        session,
        nowUtc,
        'error',
        `pod_heartbeat_at stale > ${Math.round(this.podHeartbeatTimeoutMs / 1000)} s`,
      );
    }

    // 4. Layer 3 Live Dollar Caps + 80% budget warning
    const spend = await computeLiveGpuSpend(this.pool, nowUtc, {
      tz: this.cfg.TZ,
      dailyCapUsd: this.cfg.BUDGET_DAILY_USD,
      monthlyCapUsd: this.cfg.BUDGET_MONTHLY_USD,
    });

    if (
      spend.dailyPct >= this.cfg.BUDGET_WARN_PCT ||
      spend.monthlyPct >= this.cfg.BUDGET_WARN_PCT
    ) {
      const local = getLocalParts(nowUtc, this.cfg.TZ);
      const dayKey = `${local.year}-${String(local.month).padStart(2, '0')}-${String(local.day).padStart(2, '0')}`;
      await recordIncident(this.pool, {
        severity: 'warn',
        source: 'watchdog',
        gpuSessionId: session.id,
        dedupeKey: `budget:warn_${this.cfg.BUDGET_WARN_PCT}:${dayKey}`,
        message:
          `GPU spend alert (>=${this.cfg.BUDGET_WARN_PCT}%): ` +
          `today $${spend.dailyTotalUsd.toFixed(2)}/$${spend.effectiveDailyCapUsd.toFixed(2)} (${spend.dailyPct.toFixed(0)}%), ` +
          `month $${spend.monthlyTotalUsd.toFixed(2)}/$${spend.effectiveMonthlyCapUsd.toFixed(2)} (${spend.monthlyPct.toFixed(0)}%).`,
        payload: {
          daily_total_usd: spend.dailyTotalUsd,
          daily_cap_usd: spend.effectiveDailyCapUsd,
          monthly_total_usd: spend.monthlyTotalUsd,
          monthly_cap_usd: spend.effectiveMonthlyCapUsd,
        },
      });
    }

    if (spend.dailyExceeded || spend.monthlyExceeded) {
      await this.transitionToDraining(session.id, 'budget_cap', nowIso);
      await recordIncident(this.pool, {
        severity: 'error',
        source: 'watchdog',
        gpuSessionId: session.id,
        dedupeKey: `budget:cap_hit:${session.id}`,
        message:
          `GPU budget cap reached while session \`${session.id}\` active ` +
          `(today $${spend.dailyTotalUsd.toFixed(2)}/$${spend.effectiveDailyCapUsd.toFixed(2)}, ` +
          `month $${spend.monthlyTotalUsd.toFixed(2)}/$${spend.effectiveMonthlyCapUsd.toFixed(2)}). Draining studio.`,
      });
      return { action: 'draining_started', sessionId: session.id, stopReason: 'budget_cap' };
    }

    // 5. Nightly boundary & 15-min drain window
    const nightlyMs = toMs(session.nightly_boundary_at);
    if (nightlyMs !== null) {
      if (nowMs >= nightlyMs) {
        await this.transitionToStopping(session.id, 'nightly_force', nowIso);
        return {
          action: 'stopping_started',
          sessionId: session.id,
          stopReason: 'nightly_force',
        };
      }
      const drainStartMs = nightlyMs - this.cfg.NIGHTLY_DRAIN_MINUTES * 60_000;
      if (nowMs >= drainStartMs) {
        await this.transitionToDraining(session.id, 'nightly_force', nowIso);
        return {
          action: 'draining_started',
          sessionId: session.id,
          stopReason: 'nightly_force',
        };
      }
    }

    // 6. Idle rule (§10.4): paused ONLY while a pod job is `running` AND `progress_at` is within stall window
    const idlePaused = await this.hasActiveProgressingPodJob(nowUtc);
    if (idlePaused) {
      return { action: 'steady_on', sessionId: session.id, idlePaused: true };
    }

    const lastActivityMs = toMs(session.last_activity_at) ?? toMs(session.started_at) ?? nowMs;
    const idleMinutes = session.idle_minutes || this.cfg.RUNPOD_IDLE_MINUTES;
    const baseIdleDeadlineMs = lastActivityMs + idleMinutes * 60_000;
    const snoozeMs = toMs(session.idle_snooze_until) ?? 0;
    const idleDeadlineMs = Math.max(baseIdleDeadlineMs, snoozeMs);

    if (nowMs >= idleDeadlineMs) {
      await this.transitionToStopping(session.id, 'idle', nowIso);
      return {
        action: 'stopping_started',
        sessionId: session.id,
        stopReason: 'idle',
        idlePaused: false,
      };
    }

    const warnLeadMs = this.cfg.RUNPOD_IDLE_WARN_MINUTES * 60_000;
    if (nowMs >= idleDeadlineMs - warnLeadMs) {
      const deadlineIso = new Date(idleDeadlineMs).toISOString();
      const alreadyWarned = session.meta?.idle_warned_for === deadlineIso;
      if (!alreadyWarned) {
        const minsLeft = Math.max(1, Math.ceil((idleDeadlineMs - nowMs) / 60_000));
        await this.pool.query(
          `UPDATE gpu_sessions
              SET meta = COALESCE(meta, '{}'::jsonb) || jsonb_build_object('idle_warned_for', $2::text),
                  updated_at = $3
            WHERE id = $1`,
          [session.id, deadlineIso, nowIso],
        );
        if (this.onIdleWarning) {
          await this.onIdleWarning(session, minsLeft).catch((err) => {
            this.logger.warn('gpu_idle_warning_callback_error', { err });
          });
        }
        await recordIncident(this.pool, {
          severity: 'info',
          source: 'watchdog',
          gpuSessionId: session.id,
          dedupeKey: `gpu:idle_warn:${session.id}:${deadlineIso}`,
          message: `Studio session \`${session.id}\` will auto-stop for idle in ~${minsLeft} min. Use /music extend (+20 min) to keep it on.`,
        });
        return { action: 'idle_warning', sessionId: session.id, idlePaused: false };
      }
    }

    return { action: 'steady_on', sessionId: session.id, idlePaused: false };
  }

  private async handleDraining(
    session: GpuSessionRow,
    nowUtc: Date,
  ): Promise<ReconcileSessionResult> {
    const nowMs = nowUtc.getTime();
    const nowIso = nowUtc.toISOString();
    const reason: GpuStopReason = session.stop_reason ?? 'nightly_force';

    if (session.stop_requested_at) {
      await this.transitionToStopping(session.id, 'manual', nowIso);
      return { action: 'stopping_started', sessionId: session.id, stopReason: 'manual' };
    }

    const hardCapMs = toMs(session.hard_cap_at);
    if (hardCapMs !== null && nowMs >= hardCapMs - (session.trial_target_job_id ? 5 * 60_000 : 0)) {
      await this.transitionToStopping(session.id, 'hard_cap', nowIso);
      return { action: 'stopping_started', sessionId: session.id, stopReason: 'hard_cap' };
    }

    // Immediately transition draining -> stopping once no pod jobs are running!
    const runningRes = await this.pool.query<{ cnt: string | number }>(
      `SELECT COUNT(*)::int AS cnt
         FROM jobs
        WHERE run_on = 'runpod'
          AND status IN ('claimed', 'running')`,
    );
    const runningCount = Number(runningRes.rows[0]?.cnt ?? 0) || 0;
    if (runningCount === 0) {
      await this.transitionToStopping(session.id, reason, nowIso);
      this.logger.info('gpu_drain_empty_stopping_immediately', {
        sessionId: session.id,
        stopReason: reason,
      });
      return { action: 'stopping_started', sessionId: session.id, stopReason: reason };
    }

    // Check max drain timeout (15 min) or nightly boundary
    const drainStartedMs =
      toMs(
        typeof session.meta?.drain_started_at === 'string'
          ? session.meta.drain_started_at
          : null,
      ) ?? toMs(session.updated_at) ?? nowMs;
    const maxDrainMs = this.cfg.NIGHTLY_DRAIN_MINUTES * 60_000;
    const nightlyMs = toMs(session.nightly_boundary_at);

    if (nowMs - drainStartedMs >= maxDrainMs || (nightlyMs !== null && nowMs >= nightlyMs)) {
      await this.transitionToStopping(session.id, reason, nowIso);
      return { action: 'stopping_started', sessionId: session.id, stopReason: reason };
    }

    return { action: 'waiting_drain', sessionId: session.id, stopReason: reason };
  }

  private async handleStopping(
    session: GpuSessionRow,
    nowUtc: Date,
  ): Promise<ReconcileSessionResult> {
    if (session.trial_target_job_id && !session.pod_id) {
      try {
        const matches = (await this.runpod.listPods())
          .filter(pod => pod.name === session.pod_name && pod.id && !isPodGone(pod));
        const [first, ...duplicates] = matches;
        if (first && (await Promise.all(duplicates.map(pod => this.terminateAndVerify(pod.id)))).every(Boolean)) {
          const adopted = await this.pool.query<GpuSessionRow>(
            `UPDATE gpu_sessions SET pod_id=$2, pod_created_at=COALESCE(pod_created_at,$3), updated_at=now()
               WHERE id=$1 AND status='stopping' AND pod_id IS NULL RETURNING *`,
            [session.id, first.id, first.createdAt ?? session.started_at],
          );
          if (adopted.rows[0]) return this.handleStopping(adopted.rows[0], nowUtc);
        }
      } catch (err) {
        this.logger.error('gpu_trial_stop_discovery_error', {sessionId:session.id, err});
      }
      // An empty list cannot distinguish no allocation from a delayed create.
      await this.emitStopUnverifiedCritical(session.id, session.pod_name ?? 'unknown', nowUtc);
      return {action:'stop_unverified', sessionId:session.id, stopReason:session.stop_reason ?? undefined};
    }
    if (!session.pod_id) {
      const nowIso = nowUtc.toISOString();
      await this.pool.query(
        `UPDATE gpu_sessions
            SET status = 'off',
                stopped_at = $2,
                stop_verified_at = $2,
                estimated_cost_usd = 0,
                updated_at = $2
          WHERE id = $1
            AND status = 'stopping'`,
        [session.id, nowIso],
      );
      return {
        action: 'stopped_verified',
        sessionId: session.id,
        stopReason: session.stop_reason ?? undefined,
        estimatedCostUsd: 0,
      };
    }

    const verified = await this.terminateAndVerify(session.pod_id);
    if (!verified) {
      // Lock MUST stay held in `stopping` until 404/TERMINATED is verified!
      await this.emitStopUnverifiedCritical(session.id, session.pod_id, nowUtc);
      return {
        action: 'stop_unverified',
        sessionId: session.id,
        stopReason: session.stop_reason ?? undefined,
      };
    }

    const verifiedNow = this.now();
    const verifiedIso = verifiedNow.toISOString();
    const estimatedCostUsd = this.computeSessionCost(session, verifiedNow);

    await this.pool.query(
      `UPDATE gpu_sessions
          SET status = 'off',
              stopped_at = $2,
              stop_verified_at = $2,
              estimated_cost_usd = $3,
              updated_at = $2
        WHERE id = $1
          AND status = 'stopping'`,
      [session.id, verifiedIso, estimatedCostUsd],
    );

    this.logger.info('gpu_session_stopped_verified', {
      sessionId: session.id,
      podId: session.pod_id,
      stopReason: session.stop_reason,
      estimatedCostUsd,
    });

    return {
      action: 'stopped_verified',
      sessionId: session.id,
      stopReason: session.stop_reason ?? undefined,
      estimatedCostUsd,
    };
  }

  private async emitStopUnverifiedCritical(
    sessionId: string,
    podId: string,
    nowUtc: Date,
  ): Promise<void> {
    // Repeat critical alert every 5 minutes (§10.4, §12.1)
    const bucket5m = Math.floor(nowUtc.getTime() / (5 * 60_000));
    await recordIncident(this.pool, {
      severity: 'critical',
      source: 'watchdog',
      gpuSessionId: sessionId,
      dedupeKey: `gpu:stop_unverified:${sessionId}:${bucket5m}`,
      message: `CRITICAL: Pod \`${podId}\` (session \`${sessionId}\`) terminate NOT verified within ${this.cfg.RUNPOD_STOP_VERIFY_SEC} s. Holding session lock and retrying! Check RunPod console immediately.`,
      payload: { pod_id: podId, session_id: sessionId },
    });
  }

  private computeSessionCost(session: GpuSessionRow, endUtc: Date): number {
    const startMs = toMs(session.pod_created_at);
    if (startMs === null) return 0;
    const rate = Number(session.hourly_rate_usd) || 0;
    const elapsedHours = Math.max(0, (endUtc.getTime() - startMs) / 3_600_000);
    return roundUsd(rate * elapsedHours);
  }

  private async transitionToDraining(
    sessionId: string,
    reason: GpuStopReason,
    nowIso: string,
  ): Promise<void> {
    await this.pool.query(
      `UPDATE gpu_sessions
          SET status = 'draining',
              stop_reason = COALESCE(stop_reason, $2),
              meta = COALESCE(meta, '{}'::jsonb) || jsonb_build_object('drain_started_at', $3::text),
              updated_at = $3
        WHERE id = $1
          AND status = 'on'`,
      [sessionId, reason, nowIso],
    );
  }

  private async transitionToStopping(
    sessionId: string,
    reason: GpuStopReason,
    nowIso: string,
  ): Promise<boolean> {
    const result = await this.pool.query(
      `UPDATE gpu_sessions
          SET status = 'stopping',
              stop_reason = COALESCE(stop_reason, $2),
              updated_at = $3
        WHERE id = $1
          AND (status IN ('on', 'draining') OR (status='starting' AND trial_target_job_id IS NOT NULL))`,
      [sessionId, reason, nowIso],
    );
    return Boolean(result.rowCount);
  }

  private async requeueSessionPodJobs(sessionId: string, failReason: string): Promise<void> {
    await this.pool.query(
      `UPDATE jobs
          SET status = 'pending',
              claimed_by = NULL,
              lease_expires_at = NULL,
              fail_reason = $2,
              updated_at = now()
        WHERE run_on = 'runpod'
          AND gpu_session_id = $1
          AND status IN ('claimed', 'running')`,
      [sessionId, failReason],
    );
  }

  private async hasActiveProgressingPodJob(nowUtc: Date): Promise<boolean> {
    const res = await this.pool.query<{
      id: string;
      job_type: JobType;
      progress_at: Date | string | null;
    }>(
      `SELECT id, job_type, progress_at
         FROM jobs
        WHERE run_on = 'runpod'
          AND status = 'running'`,
    );

    const nowMs = nowUtc.getTime();
    for (const row of res.rows) {
      const progressMs = toMs(row.progress_at);
      if (progressMs === null) continue;
      const stallSec = JOB_SPECS[row.job_type]?.stallSec ?? 300;
      if (nowMs - progressMs <= stallSec * 1000) {
        return true;
      }
    }
    return false;
  }

  /**
   * Layer 2: 60 s orphan reconciler (also called once at watchdog boot, §10.5).
   *
   * Lists ALL pods on RunPod and filters client-side:
   * - Terminates any pod matching `wfdj-studio-*` OR tag `wfdj=studio`
   *   that does NOT match an active session (`starting/on/draining/stopping`)
   *   by `pod_id` or `pod_name`, AND whose creation time is > 5 minutes ago.
   * - Never touches `wfdj-seed-*` or untagged manual debug pods.
   */
  async reconcileOrphans(nowOverride?: Date): Promise<ReconcileOrphansResult> {
    const nowUtc = nowOverride ?? this.now();
    const nowMs = nowUtc.getTime();
    const graceMs = this.cfg.RUNPOD_ORPHAN_GRACE_SEC * 1000;

    const [pods, activeRes] = await Promise.all([
      this.runpod.listPods(),
      this.pool.query<{ id: string; pod_id: string | null; pod_name: string | null }>(
        `SELECT id, pod_id, pod_name
           FROM gpu_sessions
          WHERE status IN ('starting', 'on', 'draining', 'stopping')`,
      ),
    ]);

    const activePodIds = new Set<string>();
    const activePodNames = new Set<string>();
    for (const row of activeRes.rows) {
      if (row.pod_id) activePodIds.add(row.pod_id);
      if (row.pod_name) activePodNames.add(row.pod_name);
    }

    const killedPodIds: string[] = [];
    const sparedPodIds: string[] = [];

    for (const pod of pods) {
      if (isPodGone(pod)) continue;

      // Always ignore volume-seeding pods (`wfdj-seed-*`)
      if (pod.name.startsWith('wfdj-seed-')) {
        sparedPodIds.push(pod.id);
        continue;
      }

      const isStudioPod =
        pod.name.startsWith(this.cfg.RUNPOD_POD_PREFIX) || pod.tags?.wfdj === 'studio';
      if (!isStudioPod) {
        sparedPodIds.push(pod.id);
        continue;
      }

      // Matched to an active session by pod_id or pod_name -> legitimate
      if (activePodIds.has(pod.id) || activePodNames.has(pod.name)) {
        sparedPodIds.push(pod.id);
        continue;
      }

      // Grace period (> 5 min old) protects pods mid-create before DB write
      const createdMs = toMs(pod.createdAt);
      if (createdMs === null || nowMs - createdMs <= graceMs) {
        sparedPodIds.push(pod.id);
        continue;
      }

      // Confirmed orphan -> terminate, verify, annotate non-active session if any, and alert
      this.logger.error('gpu_orphan_pod_detected', {
        podId: pod.id,
        podName: pod.name,
        createdAt: pod.createdAt,
      });

      const verified = await this.terminateAndVerify(pod.id);
      killedPodIds.push(pod.id);

      await this.pool.query(
        `UPDATE gpu_sessions
            SET stop_reason = COALESCE(stop_reason, 'orphan_reconcile'),
                stopped_at = COALESCE(stopped_at, $3),
                stop_verified_at = CASE WHEN $4 THEN COALESCE(stop_verified_at, $3) ELSE stop_verified_at END,
                updated_at = $3
          WHERE (pod_id = $1 OR pod_name = $2)
            AND status NOT IN ('starting', 'on', 'draining', 'stopping')`,
        [pod.id, pod.name, nowUtc.toISOString(), verified],
      );

      await recordIncident(this.pool, {
        severity: verified ? 'error' : 'critical',
        source: 'watchdog',
        dedupeKey: `gpu:orphan_reconcile:${pod.id}`,
        message: verified
          ? `Orphan RunPod studio pod \`${pod.id}\` (\`${pod.name}\`) terminated and verified by reconciler.`
          : `CRITICAL: Orphan RunPod studio pod \`${pod.id}\` (\`${pod.name}\`) terminate NOT verified! Check RunPod console immediately.`,
        payload: {
          pod_id: pod.id,
          pod_name: pod.name,
          created_at: pod.createdAt,
          verified,
        },
      });
    }

    return {
      inspectedCount: pods.length,
      killedPodIds,
      sparedPodIds,
    };
  }
}
