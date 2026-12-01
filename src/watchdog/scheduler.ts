/**
 * Sole DST-safe WFDJ scheduler (WFDJ-PRD.md §10.2).
 *
 * No cron and no systemd timers: every scheduled job is enqueued here with
 * `idempotency_key = "${job_type}:${scheduled_instant}"` so restarts never
 * double-run any job, and America/Chicago DST transitions are exact.
 */

import {
  computeLocalDateInstant,
  enqueueJob,
  getLocalParts,
  type JobType,
  type Logger,
  type Queryable,
  type WatchdogConfig,
} from '../shared/index.js';

export type SchedulerConfig = Pick<
  WatchdogConfig,
  'SOUNDCLOUD_POLL_SECONDS' | 'NIGHTLY_STOP_LOCAL_TIME' | 'TZ'
>;

export interface DueScheduledJob {
  jobType: JobType;
  scheduledInstant: Date;
  idempotencyKey: string;
  payload: Record<string, unknown>;
}

/**
 * Pure DST-safe calculation of all scheduled jobs due at `nowUtc`.
 *
 * - Periodic jobs (`sc_poll`, `token_refresh`) use UTC-aligned interval buckets.
 * - Calendar jobs (`stats_pull` at B+30m, `cache_prune` 03:15, `backup_dump` 03:45,
 *   `sound_status_check` 09:00, `lesson_synthesis` Sun 18:00, `monthly_hygiene` 1st 04:00)
 *   resolve their exact UTC instant for the current local date in `cfg.TZ`
 *   (America/Chicago) and become due once `nowUtc >= scheduledInstant` for that date.
 */
export function computeDueScheduledJobs(
  nowUtc: Date,
  cfg: SchedulerConfig,
): DueScheduledJob[] {
  const tz = cfg.TZ || 'America/Chicago';
  const nowMs = nowUtc.getTime();
  const due: DueScheduledJob[] = [];

  const pushJob = (
    jobType: JobType,
    scheduledInstant: Date,
    payload: Record<string, unknown> = {},
  ): void => {
    const iso = scheduledInstant.toISOString();
    due.push({
      jobType,
      scheduledInstant,
      idempotencyKey: `${jobType}:${iso}`,
      payload: {
        ...payload,
        scheduled_for: iso,
      },
    });
  };

  // 1. sc_poll every SOUNDCLOUD_POLL_SECONDS (default 180 s)
  const scIntervalMs = Math.max(10, cfg.SOUNDCLOUD_POLL_SECONDS) * 1000;
  const scBucket = new Date(Math.floor(nowMs / scIntervalMs) * scIntervalMs);
  pushJob('sc_poll', scBucket);

  // 2. token_refresh every 15 minutes (900 s)
  const refreshIntervalMs = 15 * 60_000;
  const refreshBucket = new Date(Math.floor(nowMs / refreshIntervalMs) * refreshIntervalMs);
  pushJob('token_refresh', refreshBucket);

  // Calendar schedules in America/Chicago
  const local = getLocalParts(nowUtc, tz);

  // 3. stats_pull at nightly boundary B + 30 min (chains score_posts -> nightly_rollup)
  const todayBoundaryB = computeLocalDateInstant(
    local.year,
    local.month,
    local.day,
    cfg.NIGHTLY_STOP_LOCAL_TIME,
    tz,
  );
  const statsPullAt = new Date(todayBoundaryB.getTime() + 30 * 60_000);
  if (nowMs >= statsPullAt.getTime()) {
    pushJob('stats_pull', statsPullAt, { mode: 'nightly_reconcile', chain_nightly: true });
  }

  // 4. cache_prune daily 03:15 CT
  const cachePruneAt = computeLocalDateInstant(local.year, local.month, local.day, '03:15', tz);
  if (nowMs >= cachePruneAt.getTime()) {
    pushJob('cache_prune', cachePruneAt);
  }

  // 5. backup_dump daily 03:45 CT
  const backupDumpAt = computeLocalDateInstant(local.year, local.month, local.day, '03:45', tz);
  if (nowMs >= backupDumpAt.getTime()) {
    pushJob('backup_dump', backupDumpAt);
  }

  // 6. sound_status_check daily 09:00 CT
  const soundCheckAt = computeLocalDateInstant(local.year, local.month, local.day, '09:00', tz);
  if (nowMs >= soundCheckAt.getTime()) {
    pushJob('sound_status_check', soundCheckAt);
  }

  // 7. lesson_synthesis Sunday 18:00 CT
  if (local.weekday === 0) {
    const lessonSynthAt = computeLocalDateInstant(
      local.year,
      local.month,
      local.day,
      '18:00',
      tz,
    );
    if (nowMs >= lessonSynthAt.getTime()) {
      pushJob('lesson_synthesis', lessonSynthAt);
    }
  }

  // 8. monthly_hygiene 1st of month 04:00 CT
  if (local.day === 1) {
    const hygieneAt = computeLocalDateInstant(local.year, local.month, local.day, '04:00', tz);
    if (nowMs >= hygieneAt.getTime()) {
      pushJob('monthly_hygiene', hygieneAt);
    }
  }

  return due;
}

export interface WatchdogSchedulerOptions {
  pool: Queryable;
  cfg: SchedulerConfig;
  logger: Logger;
  now?: () => Date;
}

export class WatchdogScheduler {
  private readonly pool: Queryable;
  private readonly cfg: SchedulerConfig;
  private readonly logger: Logger;
  private readonly now: () => Date;

  constructor(opts: WatchdogSchedulerOptions) {
    this.pool = opts.pool;
    this.cfg = opts.cfg;
    this.logger = opts.logger.child({ component: 'scheduler' });
    this.now = opts.now ?? (() => new Date());
  }

  async tick(nowOverride?: Date): Promise<{ checked: number; enqueued: string[] }> {
    const nowUtc = nowOverride ?? this.now();
    const due = computeDueScheduledJobs(nowUtc, this.cfg);
    const enqueued: string[] = [];

    for (const item of due) {
      try {
        const res = await enqueueJob(this.pool, {
          jobType: item.jobType,
          payload: item.payload,
          idempotencyKey: item.idempotencyKey,
          actorType: 'system',
          actorId: 'wfdj-watchdog',
        });
        if (res.inserted) {
          enqueued.push(item.idempotencyKey);
          this.logger.info('scheduled_job_enqueued', {
            jobId: res.job.id,
            jobType: item.jobType,
            idempotencyKey: item.idempotencyKey,
          });
        }
      } catch (err) {
        this.logger.error('scheduled_job_enqueue_failed', {
          jobType: item.jobType,
          idempotencyKey: item.idempotencyKey,
          err,
        });
      }
    }

    return { checked: due.length, enqueued };
  }
}
