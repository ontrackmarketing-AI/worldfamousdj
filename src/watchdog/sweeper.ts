/**
 * Watchdog queue & pipeline sweepers (WFDJ-PRD.md §5.8, §6.5, §10.3, §12.1):
 * 1. 30 s lease -> stall -> deadline sweeper (backoff requeue vs dead_letter + >5/h storm alert)
 * 2. 10 s `generation_finalize` sweep (enqueues `video_prep` on succeeded; updates cards on qa_failed/failed)
 * 3. 30 s audio-embed sweep (queues `embed_entity` for `audio_ready=true` assets missing ready audio embedding for current slice `content_hash`)
 */

import {
  JOB_SPECS,
  computeBackoffSec,
  enqueueJob,
  recordIncident,
  type JobRow,
  type Logger,
  type Queryable,
} from '../shared/index.js';

export type StuckReason = 'lease_expired' | 'stalled' | 'deadline';

export interface StuckSweepResult {
  requeued: Array<{ id: string; jobType: string; reason: StuckReason; backoffSec: number }>;
  deadLettered: Array<{ id: string; jobType: string; reason: StuckReason }>;
  deadLettersLastHour: number;
  queueStuckAlerted: boolean;
}

export interface GenerationFinalizeRow {
  id: string;
  status: 'succeeded' | 'qa_failed' | 'failed';
  error_message: string | null;
  qa_report: Record<string, unknown> | null;
  slack_channel_id: string | null;
  slack_message_ts: string | null;
  updated_at: Date | string;
}

export interface GenerationFinalizeResult {
  videoPrepEnqueued: string[];
  failedCardsUpdated: string[];
}

export interface AudioEmbedSweepResult {
  enqueuedAssetIds: string[];
}

export type UpdateGenerationCardFn = (
  gen: GenerationFinalizeRow,
) => Promise<void>;

export interface WatchdogSweeperOptions {
  pool: Queryable;
  logger: Logger;
  now?: () => Date;
  onGenerationFailedCard?: UpdateGenerationCardFn;
  slackBotToken?: string;
  fetchImpl?: typeof fetch;
}

/**
 * Pure stuck-job classifier evaluated in exact §10.3 priority order:
 * 1. lease_expires_at < now
 * 2. now - progress_at > stall_sec(job_type)
 * 3. now > deadline_at
 */
export function classifyStuckJob(job: JobRow, nowUtc: Date): StuckReason | null {
  const nowMs = nowUtc.getTime();

  if (job.lease_expires_at) {
    const leaseMs =
      job.lease_expires_at instanceof Date
        ? job.lease_expires_at.getTime()
        : new Date(job.lease_expires_at).getTime();
    if (leaseMs < nowMs) {
      return 'lease_expired';
    }
  }

  if (job.progress_at) {
    const progressMs =
      job.progress_at instanceof Date
        ? job.progress_at.getTime()
        : new Date(job.progress_at).getTime();
    const spec = JOB_SPECS[job.job_type];
    const stallMs = (spec?.stallSec ?? 60) * 1000;
    if (nowMs - progressMs > stallMs) {
      return 'stalled';
    }
  }

  if (job.deadline_at) {
    const deadlineMs =
      job.deadline_at instanceof Date
        ? job.deadline_at.getTime()
        : new Date(job.deadline_at).getTime();
    if (nowMs > deadlineMs) {
      return 'deadline';
    }
  }

  return null;
}

export function createSlackGenerationCardUpdater(opts: {
  slackBotToken: string;
  fetchImpl?: typeof fetch;
}): UpdateGenerationCardFn {
  const fetchFn = opts.fetchImpl ?? globalThis.fetch;
  return async (gen) => {
    if (!gen.slack_channel_id || !gen.slack_message_ts) return;
    const failures =
      gen.qa_report && Array.isArray(gen.qa_report.failures)
        ? (gen.qa_report.failures as string[]).join('; ')
        : '';
    const detail =
      gen.status === 'qa_failed'
        ? `QA failed for generation \`${gen.id}\`${failures ? `: ${failures}` : ''}`
        : `Generation \`${gen.id}\` failed${gen.error_message ? `: ${gen.error_message}` : ''}`;

    const resp = await fetchFn('https://slack.com/api/chat.update', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${opts.slackBotToken}`,
        'Content-Type': 'application/json; charset=utf-8',
      },
      body: JSON.stringify({
        channel: gen.slack_channel_id,
        ts: gen.slack_message_ts,
        text: `:x: ${detail}`,
      }),
    });
    if (!resp.ok) {
      throw new Error(`Slack chat.update HTTP ${resp.status}`);
    }
  };
}

export class WatchdogSweeper {
  private readonly pool: Queryable;
  private readonly logger: Logger;
  private readonly now: () => Date;
  private readonly onGenerationFailedCard?: UpdateGenerationCardFn;
  private readonly notifiedFailedGenerations = new Set<string>();

  constructor(opts: WatchdogSweeperOptions) {
    this.pool = opts.pool;
    this.logger = opts.logger.child({ component: 'sweeper' });
    this.now = opts.now ?? (() => new Date());
    if (opts.onGenerationFailedCard) {
      this.onGenerationFailedCard = opts.onGenerationFailedCard;
    } else if (opts.slackBotToken) {
      this.onGenerationFailedCard = createSlackGenerationCardUpdater({
        slackBotToken: opts.slackBotToken,
        fetchImpl: opts.fetchImpl,
      });
    }
  }

  /**
   * 30 s Lease -> Stall -> Deadline sweeper (§10.3).
   */
  async sweepStuckJobs(nowOverride?: Date): Promise<StuckSweepResult> {
    const nowUtc = nowOverride ?? this.now();
    const nowIso = nowUtc.toISOString();
    const result: StuckSweepResult = {
      requeued: [],
      deadLettered: [],
      deadLettersLastHour: 0,
      queueStuckAlerted: false,
    };

    const activeRes = await this.pool.query<JobRow>(
      `SELECT *
         FROM jobs
        WHERE status IN ('claimed', 'running')
          AND (
            lease_expires_at < $1
            OR (progress_at IS NOT NULL AND EXTRACT(EPOCH FROM ($1::timestamptz - progress_at)) > stall_sec(job_type))
            OR (deadline_at IS NOT NULL AND $1::timestamptz > deadline_at)
          )
        ORDER BY claimed_at ASC
        LIMIT 100`,
      [nowIso],
    );

    for (const job of activeRes.rows) {
      const reason = classifyStuckJob(job, nowUtc);
      if (!reason) continue;

      const claimedAtIso =
        job.claimed_at instanceof Date
          ? job.claimed_at.toISOString()
          : job.claimed_at
            ? new Date(job.claimed_at).toISOString()
            : null;
      if (!claimedAtIso) continue;

      if (job.attempts < job.max_attempts) {
        const backoffSec = computeBackoffSec(job.attempts);
        const runAfter = new Date(nowUtc.getTime() + backoffSec * 1000).toISOString();
        const upd = await this.pool.query<{ id: string }>(
          `UPDATE jobs
              SET status = 'pending',
                  run_after = $3,
                  fail_reason = $4,
                  claimed_by = NULL,
                  lease_expires_at = NULL,
                  updated_at = $5
            WHERE id = $1
              AND status IN ('claimed', 'running')
              AND claimed_at = $2
            RETURNING id`,
          [job.id, claimedAtIso, runAfter, reason, nowIso],
        );

        if ((upd.rowCount ?? 0) === 0) continue;

        await this.syncEntityOnJobRequeue(job);
        result.requeued.push({
          id: job.id,
          jobType: job.job_type,
          reason,
          backoffSec,
        });
        this.logger.warn('sweeper_requeued_stuck_job', {
          jobId: job.id,
          jobType: job.job_type,
          reason,
          attempt: job.attempts,
          maxAttempts: job.max_attempts,
          backoffSec,
        });
      } else {
        const upd = await this.pool.query<{ id: string }>(
          `UPDATE jobs
              SET status = 'dead_letter',
                  fail_reason = $3,
                  error_message = COALESCE(error_message, $4),
                  finished_at = $5,
                  updated_at = $5
            WHERE id = $1
              AND status IN ('claimed', 'running')
              AND claimed_at = $2
            RETURNING id`,
          [
            job.id,
            claimedAtIso,
            reason,
            `Job dead-lettered by watchdog (${reason}) after ${job.attempts} attempts`,
            nowIso,
          ],
        );

        if ((upd.rowCount ?? 0) === 0) continue;

        await this.syncEntityOnJobDeadLetter(job, reason);
        result.deadLettered.push({
          id: job.id,
          jobType: job.job_type,
          reason,
        });

        await recordIncident(this.pool, {
          severity: 'error',
          source: 'watchdog',
          jobId: job.id,
          dedupeKey: `dead_letter:${job.id}`,
          message: `Job \`${job.job_type}\` (\`${job.id}\`) dead-lettered (${reason}) after ${job.attempts}/${job.max_attempts} attempts.`,
          payload: {
            job_type: job.job_type,
            fail_reason: reason,
            attempts: job.attempts,
            max_attempts: job.max_attempts,
          },
        });
        this.logger.error('sweeper_dead_lettered_job', {
          jobId: job.id,
          jobType: job.job_type,
          reason,
          attempts: job.attempts,
        });
      }
    }

    // Grouped >5/hr dead-letter storm alert (§10.3, §12.1)
    if (result.deadLettered.length > 0) {
      const hourAgo = new Date(nowUtc.getTime() - 3_600_000).toISOString();
      const countRes = await this.pool.query<{ cnt: string | number }>(
        `SELECT COUNT(*)::int AS cnt
           FROM jobs
          WHERE status = 'dead_letter'
            AND finished_at >= $1`,
        [hourAgo],
      );
      result.deadLettersLastHour = Number(countRes.rows[0]?.cnt ?? 0) || 0;
      if (result.deadLettersLastHour > 5) {
        await recordIncident(this.pool, {
          severity: 'error',
          source: 'watchdog',
          dedupeKey: 'dead_letter:storm_1h',
          message: `Dead-letter alert: ${result.deadLettersLastHour} jobs dead-lettered within the last hour (>5/h threshold). Run /ops dead.`,
          payload: { dead_letters_1h: result.deadLettersLastHour },
        });
      }
    }

    // Queue stuck detector (§12.1): oldest pending ttt-ci job > 10 min
    const tenMinAgo = new Date(nowUtc.getTime() - 10 * 60_000).toISOString();
    const stuckPendingRes = await this.pool.query<{ id: string; job_type: string; run_after: Date }>(
      `SELECT id, job_type, run_after
         FROM jobs
        WHERE run_on = 'ttt-ci'
          AND status = 'pending'
          AND run_after < $1
        ORDER BY run_after ASC
        LIMIT 1`,
      [tenMinAgo],
    );
    if (stuckPendingRes.rows[0]) {
      const oldest = stuckPendingRes.rows[0];
      result.queueStuckAlerted = true;
      await recordIncident(this.pool, {
        severity: 'warn',
        source: 'watchdog',
        jobId: oldest.id,
        dedupeKey: 'queue:stuck_ttt_ci',
        message: `Queue stuck: pending ttt-ci job \`${oldest.job_type}\` (\`${oldest.id}\`) waiting > 10 min.`,
        payload: { oldest_job_id: oldest.id, job_type: oldest.job_type },
      });
    }

    return result;
  }

  private async syncEntityOnJobRequeue(job: JobRow): Promise<void> {
    if (job.job_type === 'deconstruct_track' && typeof job.payload.song_id === 'string') {
      await this.pool.query(
        `UPDATE songs
            SET hydration_status = 'awaiting_deconstruct',
                updated_at = now()
          WHERE id = $1
            AND hydration_status = 'deconstructing'`,
        [job.payload.song_id],
      );
    } else if (job.job_type === 'music_make') {
      await this.pool.query(
        `UPDATE generations
            SET status = 'queued',
                updated_at = now()
          WHERE job_id = $1
            AND status = 'running'`,
        [job.id],
      );
    }
  }

  private async syncEntityOnJobDeadLetter(job: JobRow, reason: StuckReason): Promise<void> {
    if (job.job_type === 'deconstruct_track' && typeof job.payload.song_id === 'string') {
      await this.pool.query(
        `UPDATE songs
            SET hydration_status = 'failed',
                hydration_error = $2,
                updated_at = now()
          WHERE id = $1
            AND hydration_status = 'deconstructing'`,
        [job.payload.song_id, `deconstruct_track dead_letter (${reason})`],
      );
    } else if (job.job_type === 'music_make') {
      await this.pool.query(
        `UPDATE generations
            SET status = 'failed',
                error_message = COALESCE(error_message, $2),
                updated_at = now()
          WHERE job_id = $1
            AND status IN ('queued', 'running')`,
        [job.id, `music_make dead_letter (${reason})`],
      );
    }
  }

  /**
   * 10 s `generation_finalize` sweep (§5.8):
   * - Enqueues `video_prep` for `generations.status='succeeded'` lacking a `video_prep` job.
   * - Updates `#wfdj-gen` cards for `qa_failed` and `failed` generations.
   */
  async sweepGenerationFinalize(): Promise<GenerationFinalizeResult> {
    const result: GenerationFinalizeResult = {
      videoPrepEnqueued: [],
      failedCardsUpdated: [],
    };

    // 1. Succeeded generations missing video_prep
    const succeededRes = await this.pool.query<GenerationFinalizeRow>(
      `SELECT g.id, g.status, g.error_message, g.qa_report,
              g.slack_channel_id, g.slack_message_ts, g.updated_at
         FROM generations g
        WHERE g.status = 'succeeded'
          AND NOT EXISTS (
            SELECT 1 FROM jobs j
             WHERE j.job_type = 'video_prep'
               AND j.idempotency_key = 'video_prep:' || g.id::text
               AND j.status NOT IN ('failed', 'cancelled', 'dead_letter')
          )
        ORDER BY g.updated_at ASC
        LIMIT 50`,
    );

    for (const gen of succeededRes.rows) {
      const enq = await enqueueJob(this.pool, {
        jobType: 'video_prep',
        payload: { generation_id: gen.id },
        idempotencyKey: `video_prep:${gen.id}`,
        slackChannelId: gen.slack_channel_id,
        slackMessageTs: gen.slack_message_ts,
        actorType: 'system',
        actorId: 'wfdj-watchdog',
      });
      if (enq.inserted) {
        result.videoPrepEnqueued.push(gen.id);
        this.logger.info('sweeper_enqueued_video_prep', {
          generationId: gen.id,
          jobId: enq.job.id,
        });
      }
    }

    // 2. qa_failed / failed generations needing #wfdj-gen card update
    if (this.onGenerationFailedCard) {
      const failedRes = await this.pool.query<GenerationFinalizeRow>(
        `SELECT g.id, g.status, g.error_message, g.qa_report,
                g.slack_channel_id, g.slack_message_ts, g.updated_at
           FROM generations g
          WHERE g.status IN ('qa_failed', 'failed')
            AND g.slack_channel_id IS NOT NULL
            AND g.slack_message_ts IS NOT NULL
            AND g.updated_at >= now() - interval '24 hours'
          ORDER BY g.updated_at DESC
          LIMIT 50`,
      );

      for (const gen of failedRes.rows) {
        const key = `${gen.id}:${gen.status}`;
        if (this.notifiedFailedGenerations.has(key)) continue;
        try {
          await this.onGenerationFailedCard(gen);
          this.notifiedFailedGenerations.add(key);
          result.failedCardsUpdated.push(gen.id);
        } catch (err) {
          this.logger.warn('sweeper_generation_failed_card_update_error', {
            generationId: gen.id,
            err,
          });
        }
      }
    }

    return result;
  }

  /**
   * 30 s audio-embed sweep (§5.8, §6.5):
   * Finds active `library_assets` with `audio_ready=true` whose slice `media_objects.sha256`
   * has no `status='ready'` audio row in `embedding_registry`, and queues `embed_entity`.
   */
  async sweepAudioEmbeddings(): Promise<AudioEmbedSweepResult> {
    const enqueuedAssetIds: string[] = [];

    const missingRes = await this.pool.query<{
      asset_id: string;
      storage_uri: string;
      content_hash: string;
    }>(
      `SELECT la.id AS asset_id,
              la.storage_uri,
              mo.sha256 AS content_hash
         FROM library_assets la
         JOIN media_objects mo
           ON mo.uri = la.storage_uri
          AND mo.deleted_at IS NULL
        WHERE la.active = true
          AND la.audio_ready = true
          AND la.storage_uri IS NOT NULL
          AND NOT EXISTS (
            SELECT 1
              FROM embedding_registry er
             WHERE er.source_table = 'library_assets'
               AND er.source_id = la.id
               AND er.modality = 'audio'
               AND (er.content_hash = mo.sha256 OR er.metadata->>'slice_sha256' = mo.sha256)
               AND er.status = 'ready'
          )
        ORDER BY la.updated_at ASC
        LIMIT 50`,
    );

    for (const row of missingRes.rows) {
      const enq = await enqueueJob(this.pool, {
        jobType: 'embed_entity',
        payload: {
          source_table: 'library_assets',
          source_id: row.asset_id,
          modality: 'audio',
          audio_uri: row.storage_uri,
          slice_sha256: row.content_hash,
          expected_content_hash: row.content_hash,
        },
        idempotencyKey: `embed:library_assets:${row.asset_id}:audio:${row.content_hash}`,
        actorType: 'system',
        actorId: 'wfdj-watchdog',
      });
      if (enq.inserted) {
        enqueuedAssetIds.push(row.asset_id);
        this.logger.info('sweeper_enqueued_audio_embed', {
          assetId: row.asset_id,
          jobId: enq.job.id,
        });
      }
    }

    return { enqueuedAssetIds };
  }
}
