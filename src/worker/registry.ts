/**
 * Lane-bounded `wfdj-worker` runtime & handler registry
 * (WFDJ-PRD.md §5.8, §10.2, §10.3, Amendment #10).
 *
 * Concurrency model:
 * - 2 interactive slots (fast control-plane jobs)
 * - 1 batch slot (heavy FFmpeg / backup / export / nightly jobs)
 * - Independent non-blocking 1 s tool-gate loop (`tool-gate-loop.ts`)
 */

import {
  BATCH_JOB_TYPES,
  INTERACTIVE_JOB_TYPES,
  computeBackoffSec,
  type JobRow,
  type JobRunOn,
  type JobType,
  type Logger,
  type Queryable,
} from '../shared/index.js';

export class NonRetryableJobError extends Error {
  readonly failReason: string;

  constructor(message: string, failReason = 'non_retryable') {
    super(message);
    this.name = 'NonRetryableJobError';
    this.failReason = failReason;
  }
}

export class RetryableJobError extends Error {
  readonly failReason: string;
  readonly retryAfterSec?: number;

  constructor(message: string, opts: { failReason?: string; retryAfterSec?: number } = {}) {
    super(message);
    this.name = 'RetryableJobError';
    this.failReason = opts.failReason ?? 'retryable_error';
    this.retryAfterSec = opts.retryAfterSec;
  }
}

export interface JobContext {
  readonly job: JobRow;
  readonly pool: Queryable;
  readonly logger: Logger;
  readonly signal: AbortSignal;
  /**
   * Stamps `jobs.progress_at = now()` and `jobs.progress_note = note`
   * (distinct from the 30 s lease heartbeat — proves the job is making forward progress).
   */
  progress(note: string): Promise<void>;
}

export type JobHandler = (ctx: JobContext) => Promise<Record<string, unknown> | void>;

export type JobHandlerRegistry = Partial<Record<JobType, JobHandler>>;

export interface LaneBoundedWorkerOptions {
  pool: Queryable;
  logger: Logger;
  handlers: JobHandlerRegistry;
  workerId: string;
  runOn?: JobRunOn;
  pollMs?: number;
  leaseTtlSec?: number;
  heartbeatIntervalMs?: number;
  interactiveSlots?: number;
  batchSlots?: number;
  shutdownGraceMs?: number;
}

export interface WorkerMetrics {
  workerId: string;
  stopping: boolean;
  interactiveActive: number;
  interactiveCapacity: number;
  batchActive: number;
  batchCapacity: number;
  activeJobIds: string[];
}

interface ActiveJobEntry {
  job: JobRow;
  lane: 'interactive' | 'batch';
  controller: AbortController;
  promise: Promise<void>;
}

const CLAIM_SQL = `
UPDATE jobs j
SET status = 'claimed',
    claimed_by = $1,
    claimed_at = now(),
    heartbeat_at = now(),
    progress_at = now(),
    lease_expires_at = now() + make_interval(secs => $3),
    deadline_at = now() + make_interval(secs => max_runtime_sec(j.job_type)),
    attempts = attempts + 1,
    updated_at = now()
WHERE j.id = (
  SELECT id FROM jobs
  WHERE run_on = $2
    AND status = 'pending'
    AND run_after <= now()
    AND job_type = ANY($4::text[])
  ORDER BY priority ASC, created_at ASC
  FOR UPDATE SKIP LOCKED
  LIMIT 1
)
RETURNING *`;

const MARK_RUNNING_SQL = `
UPDATE jobs
   SET status = 'running',
       updated_at = now()
 WHERE id = $1
   AND claimed_by = $2
   AND status = 'claimed'
 RETURNING id`;

const HEARTBEAT_SQL = `
UPDATE jobs
   SET heartbeat_at = now(),
       lease_expires_at = now() + make_interval(secs => $3),
       updated_at = now()
 WHERE id = $1
   AND claimed_by = $2
   AND status = 'running'
 RETURNING id`;

const PROGRESS_SQL = `
UPDATE jobs
   SET progress_at = now(),
       progress_note = $3,
       updated_at = now()
 WHERE id = $1
   AND claimed_by = $2
   AND status = 'running'
 RETURNING id`;

const MARK_SUCCEEDED_SQL = `
UPDATE jobs
   SET status = 'succeeded',
       result = $3::jsonb,
       error_message = NULL,
       fail_reason = NULL,
       finished_at = now(),
       updated_at = now()
 WHERE id = $1
   AND claimed_by = $2
   AND status = 'running'
 RETURNING id`;

const MARK_FAILED_SQL = `
UPDATE jobs
   SET status = 'failed',
       error_message = $3,
       fail_reason = $4,
       finished_at = now(),
       updated_at = now()
 WHERE id = $1
   AND claimed_by = $2
   AND status = 'running'
 RETURNING id`;

const REQUEUE_RETRYABLE_SQL = `
UPDATE jobs
   SET status = 'pending',
       run_after = now() + make_interval(secs => $3),
       error_message = $4,
       fail_reason = $5,
       claimed_by = NULL,
       lease_expires_at = NULL,
       updated_at = now()
 WHERE id = $1
   AND claimed_by = $2
   AND status = 'running'
 RETURNING id`;

const RELEASE_LEASE_SQL = `
UPDATE jobs
   SET status = 'pending',
       claimed_by = NULL,
       lease_expires_at = NULL,
       fail_reason = 'worker_shutdown',
       updated_at = now()
 WHERE id = $1
   AND claimed_by = $2
   AND status IN ('claimed', 'running')
 RETURNING id`;

export class LaneBoundedWorker {
  private readonly pool: Queryable;
  private readonly logger: Logger;
  private readonly handlers: JobHandlerRegistry;
  private readonly workerId: string;
  private readonly runOn: JobRunOn;
  private readonly pollMs: number;
  private readonly leaseTtlSec: number;
  private readonly heartbeatIntervalMs: number;
  private readonly interactiveCapacity: number;
  private readonly batchCapacity: number;
  private readonly shutdownGraceMs: number;

  private readonly interactiveActive = new Map<string, ActiveJobEntry>();
  private readonly batchActive = new Map<string, ActiveJobEntry>();

  private pollTimer: NodeJS.Timeout | null = null;
  private polling = false;
  private stopping = false;

  constructor(opts: LaneBoundedWorkerOptions) {
    this.pool = opts.pool;
    this.logger = opts.logger.child({ component: 'lane_worker', workerId: opts.workerId });
    this.handlers = { ...opts.handlers };
    this.workerId = opts.workerId;
    this.runOn = opts.runOn ?? 'ttt-ci';
    this.pollMs = opts.pollMs ?? 2_000;
    this.leaseTtlSec = opts.leaseTtlSec ?? 120;
    this.heartbeatIntervalMs = opts.heartbeatIntervalMs ?? 30_000;
    this.interactiveCapacity = opts.interactiveSlots ?? 2;
    this.batchCapacity = opts.batchSlots ?? 1;
    this.shutdownGraceMs = opts.shutdownGraceMs ?? 50_000;
  }

  registerHandler(jobType: JobType, handler: JobHandler): void {
    this.handlers[jobType] = handler;
  }

  getMetrics(): WorkerMetrics {
    return {
      workerId: this.workerId,
      stopping: this.stopping,
      interactiveActive: this.interactiveActive.size,
      interactiveCapacity: this.interactiveCapacity,
      batchActive: this.batchActive.size,
      batchCapacity: this.batchCapacity,
      activeJobIds: [
        ...this.interactiveActive.keys(),
        ...this.batchActive.keys(),
      ],
    };
  }

  private getRegisteredTypesForLane(lane: 'interactive' | 'batch'): JobType[] {
    const laneTypes = lane === 'interactive' ? INTERACTIVE_JOB_TYPES : BATCH_JOB_TYPES;
    return laneTypes.filter((t) => typeof this.handlers[t] === 'function');
  }

  private async claimOneForLane(lane: 'interactive' | 'batch'): Promise<JobRow | null> {
    const types = this.getRegisteredTypesForLane(lane);
    if (types.length === 0) return null;

    const res = await this.pool.query<JobRow>(CLAIM_SQL, [
      this.workerId,
      this.runOn,
      this.leaseTtlSec,
      types,
    ]);
    return res.rows[0] ?? null;
  }

  /**
   * Attempts to fill free interactive (up to 2) and batch (up to 1) slots without
   * waiting for claimed jobs to finish. Returns the number of newly launched jobs.
   */
  async pollOnce(): Promise<number> {
    if (this.stopping || this.polling) return 0;
    this.polling = true;
    let launched = 0;

    try {
      while (!this.stopping && this.interactiveActive.size < this.interactiveCapacity) {
        const job = await this.claimOneForLane('interactive');
        if (!job) break;
        this.launchJob(job, 'interactive');
        launched += 1;
      }

      while (!this.stopping && this.batchActive.size < this.batchCapacity) {
        const job = await this.claimOneForLane('batch');
        if (!job) break;
        this.launchJob(job, 'batch');
        launched += 1;
      }
    } catch (err) {
      this.logger.error('worker_poll_error', { err });
    } finally {
      this.polling = false;
    }

    return launched;
  }

  /**
   * Single-pass execution for `--once` CLI invocations: claims available work across
   * lanes and awaits completion of all launched jobs.
   */
  async runOnce(): Promise<number> {
    const launched = await this.pollOnce();
    await this.waitForInFlight();
    return launched;
  }

  start(): void {
    if (this.pollTimer) return;
    this.stopping = false;
    void this.pollOnce();
    this.pollTimer = setInterval(() => {
      void this.pollOnce();
    }, this.pollMs);
    this.pollTimer.unref?.();
    this.logger.info('worker_started', {
      pollMs: this.pollMs,
      leaseTtlSec: this.leaseTtlSec,
      interactiveSlots: this.interactiveCapacity,
      batchSlots: this.batchCapacity,
      registeredTypes: Object.keys(this.handlers),
    });
  }

  /**
   * Graceful drain on SIGTERM: stops claiming new jobs, waits up to `graceMs`
   * (default 50 s) for active jobs to finish, then aborts and releases remaining leases.
   */
  async stop(graceMs = this.shutdownGraceMs): Promise<{ drained: boolean; releasedCount: number }> {
    this.stopping = true;
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }

    const inFlight = [
      ...this.interactiveActive.values(),
      ...this.batchActive.values(),
    ];
    if (inFlight.length === 0) {
      this.logger.info('worker_stopped_clean');
      return { drained: true, releasedCount: 0 };
    }

    this.logger.info('worker_draining', {
      activeCount: inFlight.length,
      graceMs,
    });

    let timedOut = false;
    let graceTimer: NodeJS.Timeout | undefined;
    await Promise.race([
      Promise.allSettled(inFlight.map((e) => e.promise)),
      new Promise<void>((resolve) => {
        graceTimer = setTimeout(() => {
          timedOut = true;
          resolve();
        }, graceMs);
      }),
    ]);
    if (graceTimer) clearTimeout(graceTimer);

    const remaining = [
      ...this.interactiveActive.values(),
      ...this.batchActive.values(),
    ];

    if (!timedOut && remaining.length === 0) {
      this.logger.info('worker_drained_clean');
      return { drained: true, releasedCount: 0 };
    }

    let releasedCount = 0;
    for (const entry of remaining) {
      entry.controller.abort(new Error('worker_shutdown_timeout'));
      try {
        const res = await this.pool.query(RELEASE_LEASE_SQL, [
          entry.job.id,
          this.workerId,
        ]);
        if ((res.rowCount ?? 0) > 0) {
          releasedCount += 1;
        }
      } catch (err) {
        this.logger.error('worker_lease_release_failed', {
          jobId: entry.job.id,
          err,
        });
      }
    }

    this.logger.warn('worker_stopped_after_grace_timeout', {
      releasedCount,
      remainingIds: remaining.map((e) => e.job.id),
    });
    return { drained: false, releasedCount };
  }

  async waitForInFlight(): Promise<void> {
    const all = [
      ...this.interactiveActive.values(),
      ...this.batchActive.values(),
    ];
    if (all.length > 0) {
      await Promise.allSettled(all.map((e) => e.promise));
    }
  }

  private launchJob(job: JobRow, lane: 'interactive' | 'batch'): void {
    const map = lane === 'interactive' ? this.interactiveActive : this.batchActive;
    const controller = new AbortController();

    const promise = this.executeClaimedJob(job, lane, controller).finally(() => {
      map.delete(job.id);
    });

    map.set(job.id, { job, lane, controller, promise });
  }

  private async executeClaimedJob(
    job: JobRow,
    lane: 'interactive' | 'batch',
    controller: AbortController,
  ): Promise<void> {
    const jobLogger = this.logger.child({
      jobId: job.id,
      jobType: job.job_type,
      lane,
      attempt: job.attempts,
    });

    // 1. Transition claimed -> running (guarded)
    const runRes = await this.pool.query(MARK_RUNNING_SQL, [job.id, this.workerId]);
    if ((runRes.rowCount ?? 0) === 0) {
      jobLogger.warn('job_claim_lost_before_running');
      return;
    }

    const handler = this.handlers[job.job_type];
    if (!handler) {
      await this.pool.query(MARK_FAILED_SQL, [
        job.id,
        this.workerId,
        `No handler registered for job_type '${job.job_type}'`,
        'unregistered_handler',
      ]);
      jobLogger.error('job_handler_missing');
      return;
    }

    // 2. Start 30 s lease heartbeat loop
    let heartbeatStopped = false;
    const heartbeatTimer = setInterval(() => {
      if (heartbeatStopped) return;
      void this.pool
        .query(HEARTBEAT_SQL, [job.id, this.workerId, this.leaseTtlSec])
        .then((res) => {
          if ((res.rowCount ?? 0) === 0) {
            jobLogger.warn('job_lease_lost_during_heartbeat');
            controller.abort(new Error('lease_lost'));
          }
        })
        .catch((err) => {
          jobLogger.warn('job_heartbeat_error', { err });
        });
    }, this.heartbeatIntervalMs);
    heartbeatTimer.unref?.();

    const ctx: JobContext = {
      job,
      pool: this.pool,
      logger: jobLogger,
      signal: controller.signal,
      progress: async (note: string) => {
        const res = await this.pool.query(PROGRESS_SQL, [job.id, this.workerId, note]);
        if ((res.rowCount ?? 0) === 0) {
          jobLogger.warn('job_progress_update_missed_guard', { note });
        }
      },
    };

    try {
      jobLogger.info('job_started');
      const result = await handler(ctx);
      heartbeatStopped = true;
      clearInterval(heartbeatTimer);

      // 3. Guarded terminal update (sweeper safety per §10.3)
      const doneRes = await this.pool.query(MARK_SUCCEEDED_SQL, [
        job.id,
        this.workerId,
        JSON.stringify(result ?? {}),
      ]);
      if ((doneRes.rowCount ?? 0) === 0) {
        jobLogger.warn('job_terminal_succeeded_discarded_lease_lost');
        return;
      }
      jobLogger.info('job_succeeded');
    } catch (err) {
      heartbeatStopped = true;
      clearInterval(heartbeatTimer);

      const errMsg = err instanceof Error ? err.message : String(err);
      const isNonRetryable = err instanceof NonRetryableJobError;
      const attemptsExhausted = job.attempts >= job.max_attempts;

      if (isNonRetryable || attemptsExhausted) {
        const failReason =
          err instanceof NonRetryableJobError
            ? err.failReason
            : err instanceof RetryableJobError
              ? err.failReason
              : 'handler_error';
        const failRes = await this.pool.query(MARK_FAILED_SQL, [
          job.id,
          this.workerId,
          errMsg.slice(0, 2000),
          failReason,
        ]);
        if ((failRes.rowCount ?? 0) === 0) {
          jobLogger.warn('job_terminal_failed_discarded_lease_lost', { errMsg });
          return;
        }
        jobLogger.error('job_failed_terminal', { errMsg, failReason });
      } else {
        const backoffSec =
          err instanceof RetryableJobError && err.retryAfterSec !== undefined
            ? err.retryAfterSec
            : computeBackoffSec(job.attempts);
        const failReason =
          err instanceof RetryableJobError ? err.failReason : 'handler_retry';
        const retryRes = await this.pool.query(REQUEUE_RETRYABLE_SQL, [
          job.id,
          this.workerId,
          backoffSec,
          errMsg.slice(0, 2000),
          failReason,
        ]);
        if ((retryRes.rowCount ?? 0) === 0) {
          jobLogger.warn('job_requeue_discarded_lease_lost', { errMsg });
          return;
        }
        jobLogger.warn('job_requeued_with_backoff', { backoffSec, errMsg });
      }
    }
  }
}
