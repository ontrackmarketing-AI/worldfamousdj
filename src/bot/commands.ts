/**
 * Slash-command handlers for `wfdj-bot` (WFDJ-PRD.md §3.3, §5.8, §6.1, §9.1,
 * §10.4, §10.5, §11.2, §12).
 *
 * Every command:
 *   1. Acks immediately within the 3 s budget (timed via `AckLatencyRingBuffer`).
 *   2. Enforces the §3.3 AuthZ matrix (`authorizeAndAudit`) before any side effect.
 *   3. Executes bounded Neon queries and enqueues background jobs (never performs
 *      RunPod / Gemini / Jev / R2 heavy work inline in the command handler).
 */

import { randomUUID } from 'node:crypto';
import type { App } from '@slack/bolt';
import type pg from 'pg';
import {
  enqueueJob,
  getNightlyDrainStatus,
  recordIncident,
  withTransaction,
  type BotConfig,
  type Logger,
  type SlackHumanActor,
} from '../shared/index.js';
import {
  buildSoundCloudAuthUrl,
  validateAndCanonicalizeTrackUrl,
} from '../worker/clients/soundcloud.js';
import { beginEnrollment } from './oauth-state.js';
import { SOUND_EDIT_SOURCE_PREDICATE } from '../worker/clients/sound-provenance.js';
import { authorizeAndAudit, type AuthzAction } from './authz.js';
import { timedAck, type AckLatencyRingBuffer } from './card-updater.js';

export interface CommandSlackClient {
  chat: {
    postMessage(args: {
      channel: string;
      text: string;
      thread_ts?: string;
      blocks?: Record<string, unknown>[];
    }): Promise<{ ts?: string; channel?: string }>;
    postEphemeral(args: {
      channel: string;
      user: string;
      text: string;
      blocks?: Record<string, unknown>[];
    }): Promise<unknown>;
  };
}

export interface BotCommandDeps {
  pool: pg.Pool;
  config: BotConfig;
  logger: Logger;
  slack?: CommandSlackClient;
  ackBuffer?: AckLatencyRingBuffer;
  now?: () => Date;
  oauthEncryptionKey?: string;
  soundCloudOAuthConfig?: {
    clientId?: string;
    redirectUri?: string;
  };
  tiktokOAuthConfig?: {
    clientKey?: string;
    redirectUri?: string;
  };
}

export interface SlashCommandContext {
  command: string;
  text: string;
  teamId: string | undefined;
  userId: string | undefined;
  channelId: string | undefined;
}

export interface SlashCommandResponse {
  ok: boolean;
  ephemeral: boolean;
  text: string;
  blocks?: Record<string, unknown>[];
}

// --- Argument Parsing Helpers ---

export interface ParsedMakeArgs {
  brief: string;
  gear: 1 | 2 | null;
  ownedId: string | null;
  songIds: string[];
  assetIds: string[];
  soundEdit: boolean;
}

/**
 * Parses `/music make` flags: `--gear 1|2`, `--owned <id>`, `--song <id>`,
 * `--asset <id>`, `--sound-edit`, plus remaining brief text.
 */
export function parseMakeCommandArgs(rawText: string): ParsedMakeArgs {
  const tokens = rawText.match(/(?:[^\s"]+|"[^"]*")+/g) ?? [];
  let gear: 1 | 2 | null = null;
  let ownedId: string | null = null;
  const songIds: string[] = [];
  const assetIds: string[] = [];
  let soundEdit = false;
  const briefTokens: string[] = [];

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]!;
    if (tok === '--gear' && i + 1 < tokens.length) {
      const val = Number(tokens[++i]);
      if (val !== 1 && val !== 2) {
        throw new Error('Invalid --gear value: expected 1 or 2');
      }
      gear = val;
    } else if (tok === '--owned' && i + 1 < tokens.length) {
      ownedId = tokens[++i]!.replace(/^"|"$/g, '');
    } else if (tok === '--song' && i + 1 < tokens.length) {
      songIds.push(tokens[++i]!.replace(/^"|"$/g, ''));
    } else if (tok === '--asset' && i + 1 < tokens.length) {
      assetIds.push(tokens[++i]!.replace(/^"|"$/g, ''));
    } else if (tok === '--sound-edit') {
      soundEdit = true;
    } else {
      briefTokens.push(tok.replace(/^"|"$/g, ''));
    }
  }

  return {
    brief: briefTokens.join(' ').trim(),
    gear,
    ownedId,
    songIds,
    assetIds,
    soundEdit,
  };
}

const VALID_DISTRIBUTORS = new Set(['distrokid', 'soundon', 'tunecore', 'other']);
const TIKTOK_SOUND_URL_PATTERN = /^https:\/\/(?:www\.tiktok\.com\/music\/|vm\.tiktok\.com\/)\S+$/i;

function resolveCommandAuthzAction(command: string, text: string): AuthzAction | null {
  const cmd = command.trim().toLowerCase();
  const firstArg = text.trim().split(/\s+/)[0]?.toLowerCase() ?? '';

  if (cmd === '/music') {
    if (firstArg === 'start') return 'music:start';
    if (firstArg === 'stop') return 'music:stop';
    if (firstArg === 'status' || firstArg === '') return 'music:status';
    if (firstArg === 'make' || firstArg === 'broll') return 'music:make';
    if (firstArg === 'extend') return 'music:extend';
    return 'music:status';
  }
  if (cmd === '/review') {
    if (firstArg === 'add') return 'review:add';
    if (firstArg === 'next') return 'review:next';
    if (firstArg === 'status' || firstArg === '') return 'review:status';
    if (firstArg === 'archive') return 'review:archive';
    return 'review:status';
  }
  if (cmd === '/sound') {
    if (firstArg === 'list' || firstArg === '') return 'sound:list';
    return 'sound:mutate';
  }
  if (cmd === '/pop') return 'pop:flag';
  if (cmd === '/budget') {
    if (firstArg === 'override') return 'budget:override';
    return 'budget:show';
  }
  if (cmd === '/ops') {
    if (firstArg === 'health' || firstArg === 'dead' || firstArg === '') return 'ops:read';
    return 'ops:mutate';
  }
  if (cmd === '/goals' || cmd === '/work' || cmd === '/blocked' || cmd === '/checkin') {
    return 'work:ledger';
  }
  return null;
}

async function queryGpuSpendSummary(pool: pg.Pool): Promise<{
  todayUsd: number;
  monthUsd: number;
  activeSessionUsd: number;
  overrideUsd: number;
}> {
  const spendRes = await pool.query<{
    today_completed: string;
    month_completed: string;
    active_accrued: string;
  }>(
    `SELECT
       COALESCE((
         SELECT SUM(estimated_cost_usd)
           FROM gpu_sessions
          WHERE stopped_at >= date_trunc('day', now() AT TIME ZONE 'America/Chicago') AT TIME ZONE 'America/Chicago'
       ), 0)::text AS today_completed,
       COALESCE((
         SELECT SUM(estimated_cost_usd)
           FROM gpu_sessions
          WHERE stopped_at >= date_trunc('month', now() AT TIME ZONE 'America/Chicago') AT TIME ZONE 'America/Chicago'
       ), 0)::text AS month_completed,
       COALESCE((
         SELECT SUM(hourly_rate_usd * GREATEST(EXTRACT(EPOCH FROM (now() - pod_created_at)), 0) / 3600.0)
           FROM gpu_sessions
          WHERE status IN ('starting', 'on', 'draining', 'stopping')
            AND pod_created_at IS NOT NULL
       ), 0)::text AS active_accrued`,
  );

  const overrideRes = await pool.query<{ extra_usd: string }>(
    `SELECT COALESCE(SUM(extra_usd), 0)::text AS extra_usd
       FROM budget_overrides
      WHERE valid_until > now()`,
  );

  const row = spendRes.rows[0];
  const activeSessionUsd = Number(row?.active_accrued ?? 0);
  const todayUsd = Number(row?.today_completed ?? 0) + activeSessionUsd;
  const monthUsd = Number(row?.month_completed ?? 0) + activeSessionUsd;
  const overrideUsd = Number(overrideRes.rows[0]?.extra_usd ?? 0);
  return { todayUsd, monthUsd, activeSessionUsd, overrideUsd };
}

function getCurrentMondayIsoDate(now: Date): string {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const day = d.getUTCDay();
  const diff = day === 0 ? -6 : 1 - day;
  d.setUTCDate(d.getUTCDate() + diff);
  return d.toISOString().slice(0, 10);
}

/**
 * Pure, directly testable slash-command dispatcher implementing the entire §3.3 surface.
 */
export async function handleSlashCommand(
  ctx: SlashCommandContext,
  deps: BotCommandDeps,
): Promise<SlashCommandResponse> {
  const action = resolveCommandAuthzAction(ctx.command, ctx.text);
  if (!action) {
    return { ok: false, ephemeral: true, text: `Unknown command: ${ctx.command}` };
  }

  const decision = await authorizeAndAudit(
    deps.pool,
    {
      teamId: ctx.teamId,
      userId: ctx.userId,
      channelId: ctx.channelId,
      action,
      detail: { command: ctx.command, text_preview: ctx.text.slice(0, 120) },
    },
    deps.config,
  );

  if (!decision.allowed) {
    return { ok: false, ephemeral: true, text: decision.message };
  }

  const actor: SlackHumanActor = decision.actor;
  const now = (deps.now ?? (() => new Date()))();
  const cmd = ctx.command.trim().toLowerCase();
  const trimmed = ctx.text.trim();
  const parts = trimmed ? trimmed.split(/\s+/) : [];
  const sub = (parts[0] ?? '').toLowerCase();
  const rest = trimmed.slice(parts[0]?.length ?? 0).trim();

  // ======================== /music ========================
  if (cmd === '/music') {
    if (sub === 'broll') {
      const rawAction = parts[1];
      const actionMs = rawAction === undefined ? null : Number(rawAction);
      if (parts.length > 2 || (actionMs !== null && (!Number.isSafeInteger(actionMs) || actionMs < 0)))
        return {ok:false, ephemeral:true, text:'Usage: `/music broll [action_ms]` (optional action time in milliseconds).'};
      const id = randomUUID();
      const jobId = await withTransaction(deps.pool, async client => {
        await client.query(`INSERT INTO broll_upload_intents (id, actor_id, actor_type, action_ms, expires_at)
          VALUES ($1, $2, $3, $4, $5)`, [id, actor.actorId, actor.actorType, actionMs, new Date(now.getTime()+30*60_000).toISOString()]);
        const enq = await enqueueJob(client, {jobType:'video_prep', payload:{operation:'prepare_broll', broll_upload_id:id},
          idempotencyKey:`prepare_broll:${id}`, actorType:actor.actorType, actorId:actor.actorId,
          slackChannelId:ctx.channelId ?? null});
        return enq.job.id;
      });
      return {ok:true, ephemeral:true, text:`Preparing a private b-roll upload link (job ${jobId.slice(0,8)}).`};
    }

    if (sub === 'start') {
      const drain = getNightlyDrainStatus(
        now,
        deps.config.NIGHTLY_STOP_LOCAL_TIME,
        deps.config.TZ,
        deps.config.NIGHTLY_DRAIN_MINUTES,
      );
      if (drain.inDrainWindow) {
        return {
          ok: false,
          ephemeral: true,
          text: `Nightly stop in ${drain.minutesRemaining} minutes. Try after ${deps.config.NIGHTLY_STOP_LOCAL_TIME}.`,
        };
      }

      const activeRes = await deps.pool.query<{ id: string; status: string }>(
        `SELECT id, status FROM gpu_sessions WHERE status IN ('starting','on','draining','stopping') LIMIT 1`,
      );
      if (activeRes.rows[0]) {
        const existing = activeRes.rows[0];
        if (existing.status === 'on') {
          await deps.pool.query(
            `UPDATE gpu_sessions SET last_activity_at = now(), updated_at = now() WHERE id = $1`,
            [existing.id],
          );
        }
        return {
          ok: true,
          ephemeral: false,
          text: `Studio is already *${existing.status}* (session \`${existing.id.slice(0, 8)}\`).`,
        };
      }

      let cardTs: string | null = null;
      if (deps.slack && ctx.channelId) {
        const posted = await deps.slack.chat.postMessage({
          channel: ctx.channelId,
          text: `Booting GPU studio requested by <@${actor.actorId}>...`,
        });
        cardTs = posted.ts ?? null;
      }

      const enq = await enqueueJob(deps.pool, {
        jobType: 'gpu_start',
        payload: {
          origin_command: 'music_start',
          actor_type: actor.actorType,
          actor_id: actor.actorId,
        },
        slackChannelId: ctx.channelId ?? deps.config.SLACK_CHANNEL_GEN,
        slackMessageTs: cardTs,
        actorType: actor.actorType,
        actorId: actor.actorId,
      });

      return {
        ok: true,
        ephemeral: false,
        text: `GPU studio start queued (job \`${enq.job.id.slice(0, 8)}\`).`,
      };
    }

    if (sub === 'stop') {
      const force = parts.includes('--force');
      const activeRes = await deps.pool.query<{ id: string; status: string }>(
        `SELECT id, status
           FROM gpu_sessions
          WHERE status IN ('starting','on','draining')
          LIMIT 1`,
      );
      const session = activeRes.rows[0];
      if (!session) {
        return { ok: true, ephemeral: true, text: 'No active GPU session to stop.' };
      }

      const runningJobsRes = await deps.pool.query<{ id: string; job_type: string }>(
        `SELECT id, job_type
           FROM jobs
          WHERE run_on = 'runpod'
            AND status IN ('claimed', 'running')
          LIMIT 5`,
      );
      if (runningJobsRes.rows.length > 0 && !force) {
        const blocks: Record<string, unknown>[] = [
          {
            type: 'section',
            text: {
              type: 'mrkdwn',
              text: `A make is running (${runningJobsRes.rows.map((r) => `\`${r.job_type}\``).join(', ')}). Stop anyway?`,
            },
          },
          {
            type: 'actions',
            elements: [
              {
                type: 'button',
                action_id: 'gpu_stop_confirm_yes',
                style: 'danger',
                text: { type: 'plain_text', text: 'Stop anyway' },
                value: JSON.stringify({ sessionId: session.id }),
              },
              {
                type: 'button',
                action_id: 'gpu_stop_confirm_no',
                text: { type: 'plain_text', text: 'Keep running' },
                value: JSON.stringify({ sessionId: session.id }),
              },
            ],
          },
        ];
        return {
          ok: true,
          ephemeral: false,
          text: 'A make is running. Stop anyway?',
          blocks,
        };
      }

      await deps.pool.query(
        `UPDATE gpu_sessions
            SET stop_requested_at = now(),
                stop_reason = 'manual',
                updated_at = now()
          WHERE id = $1`,
        [session.id],
      );
      return {
        ok: true,
        ephemeral: false,
        text: `Stop requested for GPU session \`${session.id.slice(0, 8)}\`. Watchdog will terminate and verify.`,
      };
    }

    if (sub === 'extend') {
      const activeRes = await deps.pool.query<{
        id: string;
        status: string;
        extend_count: number;
      }>(
        `SELECT id, status, extend_count
           FROM gpu_sessions
          WHERE status = 'on'
          LIMIT 1`,
      );
      const session = activeRes.rows[0];
      if (!session) {
        return { ok: false, ephemeral: true, text: 'No running GPU session (`on`) to extend.' };
      }
      if (session.extend_count >= deps.config.RUNPOD_EXTEND_MAX) {
        return {
          ok: false,
          ephemeral: true,
          text: `Extend limit reached (${session.extend_count}/${deps.config.RUNPOD_EXTEND_MAX} extensions used this session).`,
        };
      }

      const upd = await deps.pool.query<{ idle_snooze_until: Date | string; extend_count: number }>(
        `UPDATE gpu_sessions
            SET idle_snooze_until = GREATEST(COALESCE(idle_snooze_until, now()), now())
                                    + make_interval(mins => $2),
                extend_count = extend_count + 1,
                updated_at = now()
          WHERE id = $1
            AND status = 'on'
            AND extend_count < $3
          RETURNING idle_snooze_until, extend_count`,
        [session.id, deps.config.RUNPOD_EXTEND_MINUTES, deps.config.RUNPOD_EXTEND_MAX],
      );
      const row = upd.rows[0];
      if (!row) {
        return { ok: false, ephemeral: true, text: 'Could not extend session (limit reached or session changed).' };
      }
      return {
        ok: true,
        ephemeral: false,
        text: `Idle timer extended by +${deps.config.RUNPOD_EXTEND_MINUTES} min (${row.extend_count}/${deps.config.RUNPOD_EXTEND_MAX}). New snooze until \`${new Date(row.idle_snooze_until).toISOString()}\`.`,
      };
    }

    if (sub === 'make') {
      let parsed: ParsedMakeArgs;
      try {
        parsed = parseMakeCommandArgs(rest);
      } catch (err) {
        return {
          ok: false,
          ephemeral: true,
          text: err instanceof Error ? err.message : 'Invalid /music make flags',
        };
      }

      if (parsed.brief.length > 500) {
        return {
          ok: false,
          ephemeral: true,
          text: `Brief is ${parsed.brief.length} chars (max 500). Please shorten it.`,
        };
      }
      if (!parsed.brief && !parsed.ownedId && parsed.songIds.length === 0 && parsed.assetIds.length === 0) {
        return {
          ok: false,
          ephemeral: true,
          text: 'Provide a brief or flags, e.g. `/music make rap vocal over bass house drop --gear 1`.',
        };
      }

      const drain = getNightlyDrainStatus(
        now,
        deps.config.NIGHTLY_STOP_LOCAL_TIME,
        deps.config.TZ,
        deps.config.NIGHTLY_DRAIN_MINUTES,
      );
      if (drain.inDrainWindow) {
        return {
          ok: false,
          ephemeral: true,
          text: `Nightly stop in ${drain.minutesRemaining} minutes. Try after ${deps.config.NIGHTLY_STOP_LOCAL_TIME}.`,
        };
      }

      let cardTs: string | null = null;
      const targetChannel = ctx.channelId ?? deps.config.SLACK_CHANNEL_GEN;
      if (deps.slack) {
        const posted = await deps.slack.chat.postMessage({
          channel: targetChannel,
          text: `Planning make for <@${actor.actorId}>: "${parsed.brief || '(flagged make)'}"`,
        });
        cardTs = posted.ts ?? null;
      }

      const enq = await enqueueJob(deps.pool, {
        jobType: 'make_plan',
        payload: {
          brief: parsed.brief,
          gear: parsed.gear,
          owned_id: parsed.ownedId,
          owned_element_id: parsed.ownedId,
          song_ids: parsed.songIds,
          pinned_song_ids: parsed.songIds,
          asset_ids: parsed.assetIds,
          pinned_asset_ids: parsed.assetIds,
          sound_edit: parsed.soundEdit,
          actor_type: actor.actorType,
          actor_id: actor.actorId,
        },
        slackChannelId: targetChannel,
        slackMessageTs: cardTs,
        actorType: actor.actorType,
        actorId: actor.actorId,
      });

      return {
        ok: true,
        ephemeral: false,
        text: `Make plan queued (job \`${enq.job.id.slice(0, 8)}\`, gear ${parsed.gear ?? (parsed.ownedId ? 2 : 1)}${parsed.soundEdit ? ', sound-edit' : ''}).`,
      };
    }

    // /music status (default)
    const activeRes = await deps.pool.query<{
      id: string;
      status: string;
      started_by_actor_id: string;
      started_at: Date | string;
      last_activity_at: Date | string;
      idle_snooze_until: Date | string | null;
      hard_cap_at: Date | string | null;
      nightly_boundary_at: Date | string | null;
      extend_count: number;
    }>(
      `SELECT id, status, started_by_actor_id, started_at, last_activity_at,
              idle_snooze_until, hard_cap_at, nightly_boundary_at, extend_count
         FROM gpu_sessions
        WHERE status IN ('starting','on','draining','stopping')
        LIMIT 1`,
    );
    const spend = await queryGpuSpendSummary(deps.pool);
    const session = activeRes.rows[0];
    const dailyCap = deps.config.BUDGET_DAILY_USD + spend.overrideUsd;
    const monthlyCap = deps.config.BUDGET_MONTHLY_USD + spend.overrideUsd;

    if (!session) {
      return {
        ok: true,
        ephemeral: false,
        text:
          `*GPU Studio:* OFF\n` +
          `Today's spend: *$${spend.todayUsd.toFixed(2)}* / $${dailyCap.toFixed(2)} · ` +
          `Month: *$${spend.monthUsd.toFixed(2)}* / $${monthlyCap.toFixed(2)}`,
      };
    }

    const minutesOn = Math.max(
      0,
      Math.round((now.getTime() - new Date(session.started_at).getTime()) / 60_000),
    );
    const idleBase =
      new Date(session.last_activity_at).getTime() + deps.config.RUNPOD_IDLE_MINUTES * 60_000;
    const snoozeMs = session.idle_snooze_until
      ? new Date(session.idle_snooze_until).getTime()
      : 0;
    const idleDeadline = new Date(Math.max(idleBase, snoozeMs)).toISOString();

    return {
      ok: true,
      ephemeral: false,
      text:
        `*GPU Studio:* *${session.status.toUpperCase()}* (\`${session.id.slice(0, 8)}\`)\n` +
        `Started by: <@${session.started_by_actor_id}> · On for: *${minutesOn} min* · Extensions: ${session.extend_count}/${deps.config.RUNPOD_EXTEND_MAX}\n` +
        `Idle deadline: \`${idleDeadline}\` (worst-case crash idle billing ≤ 35 min)\n` +
        `Hard cap: \`${session.hard_cap_at ? new Date(session.hard_cap_at).toISOString() : 'n/a'}\` · ` +
        `Nightly stop: \`${session.nightly_boundary_at ? new Date(session.nightly_boundary_at).toISOString() : 'n/a'}\`\n` +
        `Session: *$${spend.activeSessionUsd.toFixed(2)}* · Today: *$${spend.todayUsd.toFixed(2)}* / $${dailyCap.toFixed(2)} · ` +
        `Month: *$${spend.monthUsd.toFixed(2)}* / $${monthlyCap.toFixed(2)}`,
    };
  }

  // ======================== /review ========================
  if (cmd === '/review') {
    if (sub === 'add') {
      const rawUrl = parts[1];
      if (!rawUrl) {
        return { ok: false, ephemeral: true, text: 'Usage: `/review add <url>`' };
      }
      let canon;
      try {
        canon = validateAndCanonicalizeTrackUrl(rawUrl);
      } catch (err) {
        return {
          ok: false,
          ephemeral: true,
          text: err instanceof Error ? err.message : 'Invalid track URL',
        };
      }

      const dupRes = await deps.pool.query<{ id: string; title: string | null }>(
        `SELECT id, title FROM songs WHERE source_url = $1 AND deleted_at IS NULL LIMIT 1`,
        [canon.canonicalUrl],
      );
      if (dupRes.rows[0]) {
        return {
          ok: true,
          ephemeral: true,
          text: `Track already in library: \`${dupRes.rows[0].id}\` (${dupRes.rows[0].title ?? canon.canonicalUrl}).`,
        };
      }

      const created = await withTransaction(deps.pool, async (client) => {
        const songRes = await client.query<{ id: string }>(
          `INSERT INTO songs (
             external_platform, external_id, source_url,
             progression_status, hydration_status, last_source_kind
           )
           VALUES ($1, $2, $3, 'captured', 'metadata_only', 'review_add')
           RETURNING id`,
          [canon.platform, canon.externalId, canon.canonicalUrl],
        );
        const songId = songRes.rows[0]!.id;

        await client.query(
          `INSERT INTO source_events (
             source_kind, actor_type, actor_id, song_id, external_url, payload
           )
           VALUES ('review_add', $1, $2, $3, $4, $5::jsonb)`,
          [
            actor.actorType,
            actor.actorId,
            songId,
            canon.canonicalUrl,
            JSON.stringify({ platform: canon.platform }),
          ],
        );

        const enq = await enqueueJob(client, {
          jobType: 'ingest_track',
          payload: {
            song_id: songId,
            source_url: canon.canonicalUrl,
            platform: canon.platform,
            append_to_playlist: canon.platform === 'soundcloud',
          },
          idempotencyKey: `ingest:${songId}`,
          slackChannelId: ctx.channelId ?? null,
          actorType: actor.actorType,
          actorId: actor.actorId,
        });

        return { songId, jobId: enq.job.id };
      });

      return {
        ok: true,
        ephemeral: false,
        text: `Captured <${canon.canonicalUrl}|${canon.platform} track> (\`${created.songId.slice(0, 8)}\`) — ingest queued (\`${created.jobId.slice(0, 8)}\`).`,
      };
    }

    if (sub === 'next') {
      const nextRes = await deps.pool.query<{
        id: string;
        title: string | null;
        artist: string | null;
        source_url: string | null;
        progression_status: string;
      }>(
        `SELECT s.id, s.title, s.artist, s.source_url, s.progression_status
           FROM songs s
          WHERE s.progression_status IN ('awaiting_grades', 'pending_curator')
            AND s.deleted_at IS NULL
            AND NOT EXISTS (
              SELECT 1 FROM feedback_events fe
               WHERE fe.target_type = 'song'
                 AND fe.target_id = s.id
                 AND fe.actor_id = $1
            )
          ORDER BY s.created_at ASC
          LIMIT 1`,
        [actor.actorId],
      );
      const next = nextRes.rows[0];
      if (!next) {
        return { ok: true, ephemeral: true, text: 'Queue clear — no ungraded tracks waiting for you!' };
      }
      return {
        ok: true,
        ephemeral: false,
        text: `Next ungraded track: *${next.artist ?? 'Unknown'} — ${next.title ?? 'Untitled'}* (\`${next.id}\`, status: \`${next.progression_status}\`)${next.source_url ? `\n${next.source_url}` : ''}`,
      };
    }

    if (sub === 'archive') {
      const songId = parts[1];
      if (!songId) {
        return { ok: false, ephemeral: true, text: 'Usage: `/review archive <song_id>`' };
      }
      const archived = await withTransaction(deps.pool, async (client) => {
        const res = await client.query<{ id: string; progression_status: string }>(
          `SELECT id, progression_status FROM songs WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`,
          [songId],
        );
        const song = res.rows[0];
        if (!song) return { found: false as const, allowed: false as const };
        if (!['in_library', 'created_from', 'rejected'].includes(song.progression_status)) {
          return { found: true as const, allowed: false as const, status: song.progression_status };
        }
        await client.query(
          `UPDATE songs SET progression_status = 'archived', archived_at = now(), updated_at = now() WHERE id = $1`,
          [songId],
        );
        await client.query(
          `UPDATE library_assets SET active = false, updated_at = now() WHERE song_id = $1`,
          [songId],
        );
        await client.query(
          `UPDATE media_objects
              SET expires_at = now() + interval '30 days'
            WHERE kind IN ('stem', 'slice')
              AND owner_id = $1
              AND deleted_at IS NULL`,
          [songId],
        );
        return { found: true as const, allowed: true as const };
      });
      if (!archived.found) {
        return { ok: false, ephemeral: true, text: `Song \`${songId}\` not found.` };
      }
      if (!archived.allowed) {
        return {
          ok: false,
          ephemeral: true,
          text: `Cannot archive song in status \`${archived.status}\` (allowed: in_library, created_from, rejected).`,
        };
      }
      return {
        ok: true,
        ephemeral: false,
        text: `Archived song \`${songId}\` and deactivated its library assets.`,
      };
    }

    // /review status
    const countsRes = await deps.pool.query<{ progression_status: string; cnt: string }>(
      `SELECT progression_status, count(*)::text AS cnt
         FROM songs
        WHERE deleted_at IS NULL
        GROUP BY progression_status
        ORDER BY progression_status`,
    );
    const lines = countsRes.rows.map((r) => `• *${r.progression_status}*: ${r.cnt}`);
    return {
      ok: true,
      ephemeral: false,
      text: lines.length > 0 ? `*Library review status:*\n${lines.join('\n')}` : 'No songs captured yet.',
    };
  }

  // ======================== /sound ========================
  if (cmd === '/sound') {
    if (sub === 'list' || sub === '') {
      const res = await deps.pool.query<{
        id: string;
        title: string | null;
        status: string;
        distributor: string | null;
        tiktok_sound_url: string | null;
      }>(
        `SELECT id, title, status, distributor, tiktok_sound_url
           FROM official_sounds
          WHERE deleted_at IS NULL AND status <> 'retired'
          ORDER BY created_at DESC
          LIMIT 25`,
      );
      if (res.rows.length === 0) {
        return { ok: true, ephemeral: false, text: 'No active Official Sounds yet.' };
      }
      const lines = res.rows.map(
        (r) =>
          `• \`${r.id.slice(0, 8)}\` *${r.title ?? 'Untitled'}* — \`${r.status}\`${r.distributor ? ` (${r.distributor})` : ''}${r.tiktok_sound_url ? ` <${r.tiktok_sound_url}|TikTok>` : ''}`,
      );
      return { ok: true, ephemeral: false, text: `*Official Sounds:*\n${lines.join('\n')}` };
    }

    if (sub === 'add') {
      const oevId = parts[1];
      const generationId = parts[2];
      if (!oevId || !generationId || parts.length !== 3) {
        return { ok: false, ephemeral: true, text: 'Usage: `/sound add <owned_element_version_id> <sound_edit_generation_id>`' };
      }
      const created = await withTransaction(deps.pool, async (client) => {
        const sourceRes = await client.query<{owned_element_id: string; element_name: string; master_stream_uri: string; duration_ms: number}>(
          `SELECT target_oev.owned_element_id, oe.name AS element_name, source.master_stream_uri, source.duration_ms
             FROM generations source
             JOIN owned_element_versions target_oev ON target_oev.id = $2
             JOIN owned_elements oe ON oe.id = target_oev.owned_element_id AND oe.deleted_at IS NULL
            WHERE source.id = $1 AND ${SOUND_EDIT_SOURCE_PREDICATE}
            FOR UPDATE OF source`, [generationId, oevId]);
        const source = sourceRes.rows[0];
        if (!source) return null;
        const osRes = await client.query<{ id: string }>(
          `INSERT INTO official_sounds (owned_element_version_id, platform, title, status,
             sound_edit_uri, duration_ms, source_generation_id)
           VALUES ($1, 'tiktok', $2, 'draft', $3, $4, $5)
           ON CONFLICT (source_generation_id, owned_element_version_id, platform)
             WHERE source_generation_id IS NOT NULL AND deleted_at IS NULL DO NOTHING RETURNING id`,
          [oevId, source.element_name, source.master_stream_uri, source.duration_ms, generationId]);
        if (!osRes.rows[0]) return {duplicate: true as const};
        const soundId = osRes.rows[0].id;
        await client.query(`INSERT INTO releases (title, status, kind, official_sound_id, owned_element_id, master_uri, generation_id)
          VALUES ($1, 'draft', 'sound_edit', $2, $3, $4, $5)`,
          [source.element_name, soundId, source.owned_element_id, source.master_stream_uri, generationId]);
        return { duplicate: false as const, soundId, name: source.element_name };
      });
      if (!created) return {ok: false, ephemeral: true,
        text: 'Refused: the source must be a completed 62�90 second commercial-clear Sound Edit containing this attested owned element and no borrowed or unclear material.'};

      if (created.duplicate) return {ok: false, ephemeral: true, text: 'This Sound Edit is already registered for that owned element.'};
      return {
        ok: true,
        ephemeral: false,
        text: `Created Official Sound \`${created.soundId}\` (\`draft\`) + sound_edit release for *${created.name}*.`,
      };
    }

    if (sub === 'submitted') {
      const soundId = parts[1];
      const distributor = (parts[2] ?? '').toLowerCase();
      const isrc = parts[3] ?? null;
      if (!soundId || !VALID_DISTRIBUTORS.has(distributor)) {
        return {
          ok: false,
          ephemeral: true,
          text: 'Usage: `/sound submitted <id> <distrokid|soundon|tunecore|other> [isrc]`',
        };
      }
      await withTransaction(deps.pool, async (client) => {
        const upd = await client.query(
          `UPDATE official_sounds
              SET status = 'submitted_to_distro',
                  distributor = $2,
                  isrc = COALESCE($3, isrc),
                  submitted_at = now(),
                  updated_at = now()
            WHERE id = $1 AND status = 'draft'
            RETURNING id`,
          [soundId, distributor, isrc],
        );
        if (upd.rows.length === 0) {
          throw new Error(`Official Sound '${soundId}' not found in 'draft' status`);
        }
        await client.query(
          `UPDATE releases
              SET status = 'distributed', distributor = $2, isrc = COALESCE($3, isrc), updated_at = now()
            WHERE official_sound_id = $1`,
          [soundId, distributor, isrc],
        );
      });
      return {
        ok: true,
        ephemeral: false,
        text: `Official Sound \`${soundId}\` marked \`submitted_to_distro\` via *${distributor}*${isrc ? ` (ISRC \`${isrc}\`)` : ''}.`,
      };
    }

    if (sub === 'live') {
      const soundId = parts[1];
      const tiktokUrl = parts[2] ?? '';
      if (!soundId || !TIKTOK_SOUND_URL_PATTERN.test(tiktokUrl)) {
        return {
          ok: false,
          ephemeral: true,
          text: 'Usage: `/sound live <id> <https://www.tiktok.com/music/... or https://vm.tiktok.com/...>`',
        };
      }

      const deliveredJobIds = await withTransaction(deps.pool, async (client) => {
        const upd = await client.query<{ owned_element_version_id: string | null }>(
          `UPDATE official_sounds
              SET status = 'live_on_tiktok',
                  tiktok_sound_url = $2,
                  live_confirmed_at = now(),
                  live_confirmed_by = $3,
                  updated_at = now()
            WHERE id = $1 AND status = 'submitted_to_distro'
            RETURNING owned_element_version_id`,
          [soundId, tiktokUrl, actor.actorId],
        );
        if (upd.rows.length === 0) {
          throw new Error(`Official Sound '${soundId}' not found in 'submitted_to_distro' status`);
        }
        await client.query(
          `UPDATE releases SET status = 'live', released_at = now(), updated_at = now() WHERE official_sound_id = $1`,
          [soundId],
        );

        const oevId = upd.rows[0]!.owned_element_version_id;
        const jobIds: string[] = [];
        if (oevId) {
          const heldRes = await client.query<{ id: string }>(
            `SELECT DISTINCT g.id
               FROM generations g
               JOIN clip_elements ce ON ce.generation_id = g.id
              WHERE g.publish_gate_status = 'held'
                AND ce.owned_element_version_id = $1`,
            [oevId],
          );
          for (const g of heldRes.rows) {
            const enq = await enqueueJob(client, {
              jobType: 'deliver_generation',
              payload: { generation_id: g.id, trigger: 'sound_live', official_sound_id: soundId },
              idempotencyKey: `deliver:${g.id}:sound:${soundId}`,
              actorType: actor.actorType,
              actorId: actor.actorId,
            });
            jobIds.push(enq.job.id);
          }
        }
        return jobIds;
      });

      return {
        ok: true,
        ephemeral: false,
        text: `Official Sound \`${soundId}\` is now *live_on_tiktok*! Released ${deliveredJobIds.length} held generation(s) for delivery.`,
      };
    }

    if (sub === 'rejected') {
      const soundId = parts[1];
      const reason = parts.slice(2).join(' ').trim();
      if (!soundId || !reason) {
        return { ok: false, ephemeral: true, text: 'Usage: `/sound rejected <id> <reason>`' };
      }
      await withTransaction(deps.pool, async (client) => {
        await client.query(
          `UPDATE official_sounds
              SET status = 'rejected', status_note = $2, updated_at = now()
            WHERE id = $1 AND status = 'submitted_to_distro'`,
          [soundId, reason],
        );
        await client.query(
          `INSERT INTO work_items (title, description, status, source, source_ref_type, source_ref_id)
           VALUES ($1, $2, 'ready', 'bot', 'official_sound', $3)`,
          [`Fix rejected Official Sound ${soundId.slice(0, 8)}`, reason, soundId],
        );
      });
      return {
        ok: true,
        ephemeral: false,
        text: `Official Sound \`${soundId}\` marked \`rejected\` and follow-up work item created.`,
      };
    }

    if (sub === 'takedown') {
      const soundId = parts[1];
      const reason = parts.slice(2).join(' ').trim();
      if (!soundId || !reason) {
        return { ok: false, ephemeral: true, text: 'Usage: `/sound takedown <id> <reason>`' };
      }
      await withTransaction(deps.pool, async (client) => {
        const res = await client.query<{ owned_element_version_id: string | null }>(
          `UPDATE official_sounds
              SET status = 'taken_down', status_note = $2, updated_at = now()
            WHERE id = $1 AND status = 'live_on_tiktok'
            RETURNING owned_element_version_id`,
          [soundId, reason],
        );
        const oevId = res.rows[0]?.owned_element_version_id;
        if (oevId) {
          await client.query(
            `UPDATE generations
                SET publish_gate_status = 'held', updated_at = now()
              WHERE publish_gate_status = 'deliver'
                AND id IN (SELECT generation_id FROM clip_elements WHERE owned_element_version_id = $1)`,
            [oevId],
          );
        }
        await recordIncident(client, {
          severity: 'warn',
          source: 'sound',
          message: `Official Sound ${soundId} taken down: ${reason}`,
          dedupeKey: `sound_takedown:${soundId}`,
        });
      });
      return {
        ok: true,
        ephemeral: false,
        text: `Official Sound \`${soundId}\` marked \`taken_down\`. Clips carrying it are held.`,
      };
    }

    if (sub === 'retire') {
      const soundId = parts[1];
      if (!soundId) {
        return { ok: false, ephemeral: true, text: 'Usage: `/sound retire <id>`' };
      }
      await deps.pool.query(
        `UPDATE official_sounds SET status = 'retired', updated_at = now() WHERE id = $1`,
        [soundId],
      );
      return {
        ok: true,
        ephemeral: false,
        text: `Official Sound \`${soundId}\` retired and excluded from planning.`,
      };
    }

    return {
      ok: false,
      ephemeral: true,
      text: 'Usage: `/sound add|submitted|live|rejected|takedown|retire|list`',
    };
  }

  // ======================== /pop ========================
  if (cmd === '/pop') {
    const postId = parts[0];
    if (!postId) {
      return { ok: false, ephemeral: true, text: 'Usage: `/pop <post_id> [note]`' };
    }
    const note = parts.slice(1).join(' ').trim() || 'Manual pop flag';
    await withTransaction(deps.pool, async (client) => {
      await client.query(
        `INSERT INTO decision_log (decision_type, summary, actor_type, actor_id, payload)
         VALUES ('pop_trigger', $1, $2, $3, $4::jsonb)`,
        [
          `Manual pop flag for post ${postId.slice(0, 8)}: ${note.slice(0, 120)}`,
          actor.actorType,
          actor.actorId,
          JSON.stringify({ post_id: postId, manual: true, note }),
        ],
      );
      await client.query(
        `UPDATE post_scores SET is_pop_candidate = true WHERE post_id = $1`,
        [postId],
      );
    });
    return {
      ok: true,
      ephemeral: false,
      text: `Manual pop flagged for post \`${postId}\`: ${note}`,
      blocks: [
        {
          type: 'section',
          text: {
            type: 'mrkdwn',
            text: `*Pop candidate flagged* for post \`${postId}\` by <@${actor.actorId}>.\nNote: ${note}`,
          },
        },
        {
          type: 'actions',
          elements: [
            {
              type: 'button',
              action_id: 'pop_start_gear2_sprint',
              style: 'primary',
              text: { type: 'plain_text', text: 'Start Gear 2 sprint' },
              value: JSON.stringify({ postId }),
            },
            {
              type: 'button',
              action_id: 'pop_dismiss',
              text: { type: 'plain_text', text: 'Not a pop' },
              value: JSON.stringify({ postId }),
            },
          ],
        },
      ],
    };
  }

  // ======================== /budget ========================
  if (cmd === '/budget') {
    if (sub === 'override') {
      const usd = Number(parts[1]);
      const hours = Number(parts[2]);
      const reason = parts.slice(3).join(' ').trim() || 'Curator budget override';
      if (!Number.isFinite(usd) || usd <= 0 || !Number.isFinite(hours) || hours <= 0) {
        return {
          ok: false,
          ephemeral: true,
          text: 'Usage: `/budget override <usd> <hours> [reason]`',
        };
      }
      const validUntil = new Date(now.getTime() + hours * 3_600_000);
      await withTransaction(deps.pool, async (client) => {
        await client.query(
          `INSERT INTO budget_overrides (extra_usd, valid_until, reason, actor_id)
           VALUES ($1, $2, $3, $4)`,
          [usd, validUntil.toISOString(), reason, actor.actorId],
        );
        await client.query(
          `INSERT INTO decision_log (decision_type, summary, actor_type, actor_id, payload)
           VALUES ('budget_gate', $1, $2, $3, $4::jsonb)`,
          [
            `Curator budget override +$${usd.toFixed(2)} for ${hours}h: ${reason.slice(0, 120)}`,
            actor.actorType,
            actor.actorId,
            JSON.stringify({ extra_usd: usd, hours, valid_until: validUntil.toISOString(), reason }),
          ],
        );
      });
      return {
        ok: true,
        ephemeral: false,
        text: `Budget override recorded: *+$${usd.toFixed(2)}* valid until \`${validUntil.toISOString()}\` (${reason}).`,
      };
    }

    // /budget show
    const spend = await queryGpuSpendSummary(deps.pool);
    const dailyCap = deps.config.BUDGET_DAILY_USD + spend.overrideUsd;
    const monthlyCap = deps.config.BUDGET_MONTHLY_USD + spend.overrideUsd;
    return {
      ok: true,
      ephemeral: false,
      text:
        `*GPU Budget Summary*\n` +
        `• Today (incl. live): *$${spend.todayUsd.toFixed(2)}* / $${dailyCap.toFixed(2)}\n` +
        `• Month-to-date (incl. live): *$${spend.monthUsd.toFixed(2)}* / $${monthlyCap.toFixed(2)}\n` +
        `• Active session live accrual: *$${spend.activeSessionUsd.toFixed(2)}*\n` +
        `• Active curator override allowance: *$${spend.overrideUsd.toFixed(2)}*`,
    };
  }

  // ======================== /ops ========================
  if (cmd === '/ops') {
    if (sub === 'dead') {
      const res = await deps.pool.query<{
        id: string;
        job_type: string;
        fail_reason: string | null;
        error_message: string | null;
        attempts: number;
      }>(
        `SELECT id, job_type, fail_reason, error_message, attempts
           FROM jobs
          WHERE status = 'dead_letter'
          ORDER BY updated_at DESC
          LIMIT 20`,
      );
      if (res.rows.length === 0) {
        return { ok: true, ephemeral: false, text: 'No dead-letter jobs.' };
      }
      const lines = res.rows.map(
        (r) =>
          `• \`${r.id}\` *${r.job_type}* (attempts=${r.attempts}, reason=${r.fail_reason ?? 'error'}): ${(r.error_message ?? '').slice(0, 100)}`,
      );
      return { ok: true, ephemeral: false, text: `*Dead-letter jobs:*\n${lines.join('\n')}` };
    }

    if (sub === 'health' || sub === '') {
      const hbRes = await deps.pool.query<{ service: string; at: Date | string; detail: Record<string, unknown> }>(
        `SELECT service, at, detail FROM service_heartbeats ORDER BY service`,
      );
      const qRes = await deps.pool.query<{ status: string; cnt: string }>(
        `SELECT status, count(*)::text AS cnt
           FROM jobs
          WHERE status IN ('pending', 'claimed', 'running', 'dead_letter')
          GROUP BY status`,
      );
      const hbLines = hbRes.rows.map((r) => {
        const ageSec = Math.round((now.getTime() - new Date(r.at).getTime()) / 1000);
        return `• *${r.service}*: last heartbeat ${ageSec}s ago (\`${JSON.stringify(r.detail)}\`)`;
      });
      const qSummary = qRes.rows.map((r) => `${r.status}=${r.cnt}`).join(', ') || 'idle';
      return {
        ok: true,
        ephemeral: false,
        text:
          `*WFDJ Control Plane Health*\n` +
          (hbLines.length > 0 ? hbLines.join('\n') : 'No heartbeats recorded yet.') +
          `\nQueue: ${qSummary}`,
      };
    }

    if (sub === 'requeue') {
      const jobId = parts[1];
      if (!jobId) return { ok: false, ephemeral: true, text: 'Usage: `/ops requeue <job_id>`' };
      const res = await deps.pool.query<{ id: string; job_type: string }>(
        `UPDATE jobs
            SET status = 'pending',
                attempts = 0,
                run_after = now(),
                claimed_by = NULL,
                claimed_at = NULL,
                lease_expires_at = NULL,
                fail_reason = NULL,
                error_message = NULL,
                finished_at = NULL,
                updated_at = now()
          WHERE id = $1
            AND status IN ('dead_letter', 'failed')
          RETURNING id, job_type`,
        [jobId],
      );
      if (res.rows.length === 0) {
        return { ok: false, ephemeral: true, text: `Job \`${jobId}\` not found in dead_letter/failed status.` };
      }
      return {
        ok: true,
        ephemeral: false,
        text: `Requeued job \`${res.rows[0]!.id}\` (*${res.rows[0]!.job_type}*) with attempts reset to 0.`,
      };
    }

    if (sub === 'cancel') {
      const jobId = parts[1];
      if (!jobId) return { ok: false, ephemeral: true, text: 'Usage: `/ops cancel <job_id>`' };
      const cancelled = await withTransaction(deps.pool, async (client) => {
        const res = await client.query<{ id: string }>(
          `UPDATE jobs
              SET status = 'cancelled', finished_at = now(), updated_at = now()
            WHERE id = $1 AND status = 'pending'
            RETURNING id`,
          [jobId],
        );
        if (res.rows.length === 0) return false;
        await client.query(
          `UPDATE generations
              SET status = 'cancelled', updated_at = now()
            WHERE job_id = $1 AND status IN ('queued', 'running', 'succeeded', 'awaiting_grade')`,
          [jobId],
        );
        return true;
      });
      if (!cancelled) {
        return { ok: false, ephemeral: true, text: `Job \`${jobId}\` not found in pending status.` };
      }
      return { ok: true, ephemeral: false, text: `Cancelled job \`${jobId}\`.` };
    }

    if (sub === 'ack') {
      const incidentId = parts[1];
      if (!incidentId) return { ok: false, ephemeral: true, text: 'Usage: `/ops ack <incident_id>`' };
      const res = await deps.pool.query(
        `UPDATE ops_incidents SET resolved_at = now() WHERE id = $1 AND resolved_at IS NULL RETURNING id`,
        [incidentId],
      );
      if (res.rows.length === 0) {
        return { ok: false, ephemeral: true, text: `Open incident \`${incidentId}\` not found.` };
      }
      return { ok: true, ephemeral: false, text: `Acknowledged and resolved incident \`${incidentId}\`.` };
    }

    if (sub === 'soundcloud-auth') {
      const clientId = deps.soundCloudOAuthConfig?.clientId;
      const redirectUri = deps.soundCloudOAuthConfig?.redirectUri;
      if (!clientId || !redirectUri || !deps.oauthEncryptionKey) return { ok: false, ephemeral: true, text: 'SoundCloud enrollment is not configured.' };
      const pkce = await beginEnrollment(deps.pool, 'soundcloud', deps.oauthEncryptionKey, {id: actor.actorId, type: actor.actorType});
      const authUrl = buildSoundCloudAuthUrl({
        clientId,
        redirectUri,
        codeChallenge: pkce.codeChallenge,
        state: pkce.state,
      });
      return {
        ok: true,
        ephemeral: true,
        text: `SoundCloud OAuth 2.1 PKCE link (state=\`${pkce.state}\`):\n${authUrl}`,
      };
    }

    if (sub === 'tiktok-auth') {
      const clientKey = deps.tiktokOAuthConfig?.clientKey;
      const redirectUri = deps.tiktokOAuthConfig?.redirectUri;
      if (!clientKey || !redirectUri || !deps.oauthEncryptionKey) return { ok: false, ephemeral: true, text: 'TikTok enrollment is not configured.' };
      const { state } = await beginEnrollment(deps.pool, 'tiktok', deps.oauthEncryptionKey, {id: actor.actorId, type: actor.actorType});
      const url = new URL('https://www.tiktok.com/v2/auth/authorize/');
      url.searchParams.set('client_key', clientKey);
      url.searchParams.set('response_type', 'code');
      url.searchParams.set('scope', 'user.info.basic,user.info.stats,video.list');
      url.searchParams.set('redirect_uri', redirectUri);
      url.searchParams.set('state', state);
      return {
        ok: true,
        ephemeral: true,
        text: `TikTok Display API OAuth link (state=\`${state}\`):\n${url.toString()}`,
      };
    }

    if (sub === 'strikes' && (parts[1] ?? '').toLowerCase() === 'clear') {
      const platform = (parts[2] ?? '').toLowerCase();
      const reason = parts.slice(3).join(' ').trim() || 'Curator strike governor clear';
      if (!platform) {
        return { ok: false, ephemeral: true, text: 'Usage: `/ops strikes clear <platform> [reason]`' };
      }
      await withTransaction(deps.pool, async (client) => {
        await client.query(
          `INSERT INTO collab_events (actor_type, actor_id, event_type, channel, payload)
           VALUES ($1, $2, 'strikes_cleared', $3, $4::jsonb)`,
          [
            actor.actorType,
            actor.actorId,
            ctx.channelId ?? null,
            JSON.stringify({ platform, reason }),
          ],
        );
        await client.query(
          `UPDATE ops_incidents
              SET resolved_at = now()
            WHERE resolved_at IS NULL
              AND dedupe_key = $1`,
          [`strike_pause:${platform}`],
        );
      });
      return {
        ok: true,
        ephemeral: false,
        text: `Cleared compliance strike pause for *${platform}* (${reason}).`,
      };
    }

    return {
      ok: false,
      ephemeral: true,
      text: 'Usage: `/ops dead|health|requeue|cancel|ack|soundcloud-auth|tiktok-auth|strikes clear <platform>`',
    };
  }

  // ======================== Work Ledger ========================
  if (cmd === '/goals') {
    if (sub === 'add') {
      const horizon = (parts[1] ?? 'week').toLowerCase();
      const title = parts.slice(2).join(' ').trim();
      if (!title) {
        return { ok: false, ephemeral: true, text: 'Usage: `/goals add <north_star|phase|quarter|month|week> <title>`' };
      }
      const ins = await deps.pool.query<{ id: string }>(
        `INSERT INTO goals (title, horizon, status, owner_slack_user) VALUES ($1, $2, 'active', $3) RETURNING id`,
        [title, horizon, actor.actorId],
      );
      return { ok: true, ephemeral: false, text: `Added goal \`${ins.rows[0]!.id.slice(0, 8)}\` (${horizon}): *${title}*` };
    }
    const res = await deps.pool.query<{ id: string; title: string; horizon: string; target_date: string | null }>(
      `SELECT id, title, horizon, target_date::text
         FROM goals
        WHERE status = 'active' AND deleted_at IS NULL
        ORDER BY horizon, created_at ASC
        LIMIT 20`,
    );
    const lines = res.rows.map(
      (g) => `• \`${g.id.slice(0, 8)}\` [${g.horizon}] *${g.title}*${g.target_date ? ` (target ${g.target_date})` : ''}`,
    );
    return { ok: true, ephemeral: false, text: lines.length ? `*Active Goals:*\n${lines.join('\n')}` : 'No active goals.' };
  }

  if (cmd === '/work') {
    if (sub === 'add') {
      const title = rest;
      if (!title) return { ok: false, ephemeral: true, text: 'Usage: `/work add <title>`' };
      const ins = await deps.pool.query<{ id: string }>(
        `INSERT INTO work_items (title, status, assignee_slack_user, source) VALUES ($1, 'ready', $2, 'manual') RETURNING id`,
        [title, actor.actorId],
      );
      return { ok: true, ephemeral: false, text: `Added work item \`${ins.rows[0]!.id.slice(0, 8)}\`: *${title}*` };
    }
    if (sub === 'done' && parts[1]) {
      await deps.pool.query(
        `UPDATE work_items SET status = 'done', completed_at = now(), updated_at = now() WHERE id = $1`,
        [parts[1]],
      );
      return { ok: true, ephemeral: false, text: `Marked work item \`${parts[1]}\` done.` };
    }
    const res = await deps.pool.query<{ id: string; title: string; status: string; priority: number }>(
      `SELECT id, title, status, priority
         FROM work_items
        WHERE status IN ('ready', 'in_progress', 'blocked') AND deleted_at IS NULL
        ORDER BY priority ASC, created_at ASC
        LIMIT 20`,
    );
    const lines = res.rows.map((w) => `• \`${w.id.slice(0, 8)}\` [${w.status}] ${w.title}`);
    return { ok: true, ephemeral: false, text: lines.length ? `*Open Work Items:*\n${lines.join('\n')}` : 'No open work items.' };
  }

  if (cmd === '/blocked') {
    if (parts[0] && parts.length >= 2) {
      const itemId = parts[0];
      const reason = parts.slice(1).join(' ');
      await deps.pool.query(
        `UPDATE work_items SET status = 'blocked', blocked_reason = $2, updated_at = now() WHERE id = $1`,
        [itemId, reason],
      );
      return { ok: true, ephemeral: false, text: `Marked \`${itemId}\` blocked: ${reason}` };
    }
    const res = await deps.pool.query<{ id: string; title: string; blocked_reason: string | null }>(
      `SELECT id, title, blocked_reason
         FROM work_items
        WHERE status = 'blocked' AND deleted_at IS NULL
        ORDER BY updated_at DESC
        LIMIT 20`,
    );
    const lines = res.rows.map(
      (w) => `• \`${w.id.slice(0, 8)}\` *${w.title}* — ${w.blocked_reason ?? 'no reason listed'}`,
    );
    return { ok: true, ephemeral: false, text: lines.length ? `*Blocked Items:*\n${lines.join('\n')}` : 'No blocked items.' };
  }

  if (cmd === '/checkin') {
    const segments = trimmed.split('|').map((s) => s.trim());
    const doneSummary = segments[0] || null;
    const blockedSummary = segments[1] || null;
    const nextSummary = segments[2] || null;
    const weekStart = getCurrentMondayIsoDate(now);
    const ins = await deps.pool.query<{ id: string }>(
      `INSERT INTO work_checkins (
         week_start, author_slack_user, actor_type, done_summary, blocked_summary, next_summary
       )
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id`,
      [weekStart, actor.actorId, actor.actorType, doneSummary, blockedSummary, nextSummary],
    );
    return {
      ok: true,
      ephemeral: false,
      text: `Check-in recorded for week of ${weekStart} (\`${ins.rows[0]!.id.slice(0, 8)}\`).`,
    };
  }

  return { ok: false, ephemeral: true, text: `Unhandled command: ${ctx.command}` };
}

const REGISTERED_COMMANDS = [
  '/music',
  '/review',
  '/sound',
  '/pop',
  '/budget',
  '/ops',
  '/goals',
  '/work',
  '/blocked',
  '/checkin',
] as const;

/**
 * Registers all WFDJ slash commands on a Bolt `App` instance.
 */
export function registerBotCommands(app: App, deps: BotCommandDeps): void {
  for (const commandName of REGISTERED_COMMANDS) {
    app.command(commandName, async ({ command, ack, respond }) => {
      await timedAck(() => ack(), deps.ackBuffer);
      try {
        const res = await handleSlashCommand(
          {
            command: command.command,
            text: command.text ?? '',
            teamId: command.team_id,
            userId: command.user_id,
            channelId: command.channel_id,
          },
          deps,
        );
        await respond({
          response_type: res.ephemeral ? 'ephemeral' : 'in_channel',
          text: res.text,
          ...(res.blocks ? { blocks: res.blocks as never } : {}),
        });
      } catch (err) {
        deps.logger.error('slash_command_error', {
          command: command.command,
          userId: command.user_id,
          channelId: command.channel_id,
          err,
        });
        await respond({
          response_type: 'ephemeral',
          text: `Command failed: ${err instanceof Error ? err.message : 'unexpected error'}`,
        });
      }
    });
  }
}
