/**
 * Interactive Slack button, modal submission, `file_shared`, and `#wfdj-ingest`
 * message handlers for `wfdj-bot` (WFDJ-PRD.md §3.3, §3.4, §6.1–§6.3, §6.6,
 * §8.4, §9.2–§9.4, §11.5).
 *
 * Every action enforces the §3.3 AuthZ matrix (`authorizeAndAudit`) BEFORE any
 * state change or job enqueue.
 */

import { randomBytes } from 'node:crypto';
import type { App } from '@slack/bolt';
import type pg from 'pg';
import {
  enqueueJob,
  formatMediaUri,
  parseCamelot,
  recordIncident,
  withTransaction,
  type BotConfig,
  type Logger,
  type MasterSource,
  type MediaStore,
  type PostPlatform,
} from '../shared/index.js';
import { validateAndCanonicalizeTrackUrl } from '../worker/clients/soundcloud.js';
import { authorizeAndAudit, isAllowedChannel, type AuthzAction } from './authz.js';
import { timedAck, type AckLatencyRingBuffer, type CardUpdater } from './card-updater.js';
import {
  ZERO_HIGHLIGHTS_NOTICE,
  applyTwoPartnerGrade,
  buildAddHighlightModalView,
  buildHydrationPromptBlocks,
  buildMixSetup,
  buildRubricModalView,
  parseMixSetupParamsString,
  parseMomentLines,
  rubricSubmissionSchema,
  type RubricModalMetadata,
} from './rubric.js';

export interface ActionSlackClient {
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
  views: {
    open(args: { trigger_id: string; view: Record<string, unknown> }): Promise<unknown>;
  };
  files?: {
    info(args: { file: string }): Promise<{
      file?: {
        id?: string;
        name?: string;
        mimetype?: string;
        size?: number;
        url_private?: string;
        shares?: Record<string, Record<string, Array<{ ts?: string; thread_ts?: string }>>>;
      };
    }>;
  };
}

export interface BotActionDeps {
  pool: pg.Pool;
  config: BotConfig;
  logger: Logger;
  slack?: ActionSlackClient;
  cardUpdater?: CardUpdater;
  mediaStore?: MediaStore;
  r2BucketMedia?: string;
  ackBuffer?: AckLatencyRingBuffer;
  strikePauseCount?: number;
  strikeWindowDays?: number;
  now?: () => Date;
}

export interface ButtonActionContext {
  actionId: string;
  value: string;
  teamId: string | undefined;
  userId: string | undefined;
  channelId: string | undefined;
  messageTs?: string | undefined;
  threadTs?: string | undefined;
  triggerId?: string | undefined;
}

export interface ActionResult {
  ok: boolean;
  ephemeral: boolean;
  text: string;
  blocks?: Record<string, unknown>[];
  data?: Record<string, unknown>;
}

const VALID_MASTER_SOURCES: ReadonlySet<string> = new Set<MasterSource>([
  'beatport',
  'bandcamp',
  'dj_pool',
  'own_recording',
  'other',
]);

function safeParseJson<T extends Record<string, unknown>>(raw: string | undefined): T {
  if (!raw) return {} as T;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as T) : ({} as T);
  } catch {
    return {} as T;
  }
}

function extractRawScalarValue(raw: string | undefined): string {
  const trimmed = (raw ?? '').trim();
  if (!trimmed || trimmed.startsWith('{') || trimmed.startsWith('[')) return '';
  return trimmed;
}

function mapActionIdToAuthz(actionId: string): AuthzAction {
  switch (actionId) {
    case 'rubric_open_grade':
    case 'rubric_open_highlight':
      return 'rubric:submit';
    case 'hydration_get_upload_link':
    case 'hydration_uploaded_r2':
    case 'hydration_select_master_source':
      return 'hydration:upload';
    case 'broll_uploaded':
      return 'music:make';
    case 'make_override_answerability':
    case 'make_override_jev_degraded':
      return 'spend:override';
    case 'publish_gate_override_open':
      return 'publish:override';
    case 'post_mark_posted_open':
      return 'post:mark_posted';
    case 'post_report_mute_removal':
    case 'post_confirm_human_deleted':
      return 'post:status';
    case 'pop_start_gear2_sprint':
    case 'pop_dismiss':
      return 'pop:flag';
    case 'lesson_approve':
    case 'lesson_reject':
    case 'lesson_retire':
      return 'lesson:decide';
    case 'tool_gate_approve':
    case 'tool_gate_deny':
      return 'tool_gate:decide';
    case 'asset_commercial_clear_open':
      return 'asset:commercial_clear';
    case 'gpu_extend_session':
      return 'gpu:extend';
    case 'gpu_stop_confirm_yes':
    case 'gpu_stop_confirm_no':
      return 'gpu:stop_confirm';
    default:
      return 'card:helper';
  }
}

/**
 * Pure, directly testable interactive button/select handler enforcing §3.3 AuthZ.
 */
export async function handleButtonAction(
  ctx: ButtonActionContext,
  deps: BotActionDeps,
): Promise<ActionResult> {
  const authzAction = mapActionIdToAuthz(ctx.actionId);
  const decision = await authorizeAndAudit(
    deps.pool,
    {
      teamId: ctx.teamId,
      userId: ctx.userId,
      channelId: ctx.channelId,
      action: authzAction,
      detail: { action_id: ctx.actionId },
    },
    deps.config,
  );

  if (!decision.allowed) {
    return { ok: false, ephemeral: true, text: decision.message };
  }

  const actor = decision.actor;
  const payload = safeParseJson<Record<string, unknown>>(ctx.value);

  if (ctx.actionId === 'broll_uploaded') {
    const uploadId = String(payload.uploadId ?? '');
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(uploadId)) return {ok:false, ephemeral:true, text:'Invalid b-roll upload.'};
    const result = await withTransaction(deps.pool, async client => {
      const found = await client.query<{actor_id:string; actor_type:string; status:string; media_object_id:string|null; expires_at:Date|string; staging_uri:string|null}>(
        'SELECT actor_id, actor_type, status, media_object_id, expires_at, staging_uri FROM broll_upload_intents WHERE id=$1 FOR UPDATE', [uploadId]);
      const row = found.rows[0];
      if (!row || row.actor_id !== actor.actorId || row.actor_type !== actor.actorType) return {error:'This upload belongs to another operator.'};
      if (row.status === 'registered') return {already:true};
      if (!row.staging_uri) return {error:'The private upload link is not ready.'};
      if (new Date(row.expires_at).getTime() <= Date.now()) return {error:'This upload request has expired; create another.'};
      const enq = await enqueueJob(client, {jobType:'video_prep', payload:{operation:'register_broll', broll_upload_id:uploadId},
        idempotencyKey:`register_broll:${uploadId}`, actorType:actor.actorType, actorId:actor.actorId,
        slackChannelId:ctx.channelId ?? null, slackMessageTs:ctx.messageTs ?? null});
      await client.query("UPDATE broll_upload_intents SET status='queued' WHERE id=$1", [uploadId]);
      return {jobId:enq.job.id};
    });
    if ('error' in result) return {ok:false, ephemeral:true, text:result.error!};
    if ('already' in result) return {ok:true, ephemeral:true, text:'This b-roll is already registered.'};
    return {ok:true, ephemeral:true, text:`B-roll validation queued (job ${result.jobId!.slice(0,8)}).`};
  }

  // 1. Open Rubric Grade modal
  if (ctx.actionId === 'rubric_open_grade') {
    const targetType = payload.targetType === 'generation' ? 'generation' : 'song';
    const targetId = String(payload.targetId ?? '');
    if (!targetId) return { ok: false, ephemeral: true, text: 'Missing targetId.' };

    const genresRes =
      targetType === 'song'
        ? await deps.pool.query<{ id: string; name: string }>(
            `SELECT id, name FROM genres WHERE deleted_at IS NULL ORDER BY name ASC LIMIT 50`,
          )
        : { rows: [] };

    const view = buildRubricModalView(
      {
        targetType,
        targetId,
        channelId: ctx.channelId ?? null,
        messageTs: ctx.messageTs ?? null,
        rubricResponseId:
          typeof payload.rubricResponseId === 'string' ? payload.rubricResponseId : null,
      },
      genresRes.rows,
    );
    if (deps.slack && ctx.triggerId) {
      await deps.slack.views.open({ trigger_id: ctx.triggerId, view });
    }
    return { ok: true, ephemeral: true, text: 'Opened rubric modal.', data: { view } };
  }

  // 2. Open Add Highlight modal
  if (ctx.actionId === 'rubric_open_highlight') {
    const songId = String(payload.targetId ?? payload.songId ?? '');
    if (!songId) return { ok: false, ephemeral: true, text: 'Missing songId.' };
    const view = buildAddHighlightModalView({
      songId,
      channelId: ctx.channelId ?? null,
      messageTs: ctx.messageTs ?? null,
    });
    if (deps.slack && ctx.triggerId) {
      await deps.slack.views.open({ trigger_id: ctx.triggerId, view });
    }
    return { ok: true, ephemeral: true, text: 'Opened add-highlight modal.', data: { view } };
  }

  // 3. "Get lossless upload link" -> mint 15-min R2 presigned PUT URL (§6.3)
  if (ctx.actionId === 'hydration_get_upload_link') {
    const songId = String(payload.songId ?? '');
    if (!songId) return { ok: false, ephemeral: true, text: 'Missing songId.' };

    const bucket = deps.r2BucketMedia ?? 'wfdj-media';
    const uploadToken = randomBytes(6).toString('hex');
    const stagingUri = formatMediaUri(bucket, `media/masters/${songId}/staging/${uploadToken}`);

    if (!deps.mediaStore) {
      const channelId = ctx.channelId ?? deps.config.SLACK_CHANNEL_GRADES;
      const threadTs = ctx.threadTs ?? ctx.messageTs ?? null;
      const enq = await enqueueJob(deps.pool, {
        jobType: 'hydrate_track',
        payload: {
          song_id: songId,
          source: 'presign_request',
          staging_uri: stagingUri,
          channel_id: channelId,
          thread_ts: threadTs,
          uploaded_by: actor.actorId,
        },
        idempotencyKey: `presign:${songId}:${uploadToken}`,
        slackChannelId: channelId,
        slackMessageTs: threadTs,
        actorType: actor.actorType,
        actorId: actor.actorId,
      });
      return {
        ok: true,
        ephemeral: true,
        text: `Minting 15-minute R2 lossless upload link (job \`${enq.job.id.slice(0, 8)}\`) — posting in this thread in a few seconds...`,
        data: { jobId: enq.job.id, stagingUri },
      };
    }

    const putUrl = await deps.mediaStore.presignPut(stagingUri, { expiresInSec: 900 });
    const blocks: Record<string, unknown>[] = [
      {
        type: 'section',
        text: {
          type: 'mrkdwn',
          text:
            `*15-minute R2 Lossless Upload Link* (WAV / AIFF / FLAC, ≤ 400 MB):\n` +
            `\`\`\`\ncurl -X PUT --upload-file /path/to/track.wav "${putUrl}"\n\`\`\`\n` +
            `Once the upload finishes, click *Uploaded to R2* below.`,
        },
      },
      {
        type: 'actions',
        elements: [
          {
            type: 'button',
            action_id: 'hydration_uploaded_r2',
            style: 'primary',
            text: { type: 'plain_text', text: 'Uploaded to R2' },
            value: JSON.stringify({
              songId,
              stagingUri,
              channelId: ctx.channelId ?? deps.config.SLACK_CHANNEL_GRADES,
              threadTs: ctx.threadTs ?? ctx.messageTs ?? null,
            }),
          },
        ],
      },
    ];
    return {
      ok: true,
      ephemeral: true,
      text: `15-minute upload URL minted for song ${songId}.`,
      blocks,
      data: { stagingUri, putUrl },
    };
  }

  // 4. "Uploaded to R2" -> enqueue `hydrate_track` (§6.3)
  if (ctx.actionId === 'hydration_uploaded_r2') {
    const songId = String(payload.songId ?? '');
    const stagingUri = String(payload.stagingUri ?? '');
    if (!songId || !stagingUri) {
      return { ok: false, ephemeral: true, text: 'Missing songId or stagingUri.' };
    }
    const enq = await enqueueJob(deps.pool, {
      jobType: 'hydrate_track',
      payload: {
        song_id: songId,
        source: 'r2_staging',
        staging_uri: stagingUri,
        channel_id: String(payload.channelId ?? ctx.channelId ?? deps.config.SLACK_CHANNEL_GRADES),
        thread_ts: (payload.threadTs as string | null) ?? ctx.threadTs ?? ctx.messageTs ?? null,
        uploaded_by: actor.actorId,
      },
      idempotencyKey: `hydrate:${songId}:${stagingUri}`,
      slackChannelId: ctx.channelId ?? null,
      slackMessageTs: ctx.threadTs ?? ctx.messageTs ?? null,
      actorType: actor.actorType,
      actorId: actor.actorId,
    });
    return {
      ok: true,
      ephemeral: false,
      text: `Validating lossless upload from R2 (job \`${enq.job.id.slice(0, 8)}\`)...`,
      data: { jobId: enq.job.id },
    };
  }

  // 5. 5-option `master_source` selector (`beatport | bandcamp | dj_pool | own_recording | other`)
  if (ctx.actionId === 'hydration_select_master_source') {
    const songId = String(payload.songId ?? '');
    const source = String(payload.source ?? '');
    if (!songId || !VALID_MASTER_SOURCES.has(source)) {
      return { ok: false, ephemeral: true, text: 'Invalid master_source selection.' };
    }
    await deps.pool.query(
      `UPDATE songs SET master_source = $2, updated_at = now() WHERE id = $1`,
      [songId, source],
    );
    return {
      ok: true,
      ephemeral: false,
      text: `Recorded master source: *${source}* for song \`${songId.slice(0, 8)}\`.`,
    };
  }

  // 6. "Retry" hydration (`failed`/`hydrated` -> `awaiting_deconstruct`, pending job, NO GPU boot)
  if (ctx.actionId === 'hydration_retry') {
    const songId = String(payload.songId ?? '');
    if (!songId) return { ok: false, ephemeral: true, text: 'Missing songId.' };

    const jobId = await withTransaction(deps.pool, async (client) => {
      const res = await client.query<{ master_uri: string | null; master_sha256: string | null }>(
        `UPDATE songs
            SET hydration_status = 'awaiting_deconstruct',
                hydration_error = NULL,
                updated_at = now()
          WHERE id = $1
            AND hydration_status IN ('failed', 'hydrated')
          RETURNING master_uri, master_sha256`,
        [songId],
      );
      const row = res.rows[0];
      if (!row?.master_uri) {
        throw new Error(`Song '${songId}' has no stored master_uri to retry deconstruction`);
      }
      const enq = await enqueueJob(client, {
        jobType: 'deconstruct_track',
        payload: {
          song_id: songId,
          master_uri: row.master_uri,
          master_sha256: row.master_sha256,
          retry: true,
        },
        slackChannelId: ctx.channelId ?? null,
        slackMessageTs: ctx.threadTs ?? ctx.messageTs ?? null,
        actorType: actor.actorType,
        actorId: actor.actorId,
      });
      return enq.job.id;
    });
    return {
      ok: true,
      ephemeral: false,
      text: `Re-queued \`deconstruct_track\` (\`${jobId.slice(0, 8)}\`) for next GPU session.`,
      data: { jobId },
    };
  }

  // 7. "Use it anyway?" duration mismatch override -> re-enqueue `hydrate_track`
  if (ctx.actionId === 'hydration_duration_override') {
    const songId = String(payload.songId ?? '');
    if (!songId) return { ok: false, ephemeral: true, text: 'Missing songId.' };
    const enq = await enqueueJob(deps.pool, {
      jobType: 'hydrate_track',
      payload: {
        song_id: songId,
        staging_uri: payload.stagingUri ?? null,
        url_private: payload.urlPrivate ?? null,
        filename: payload.filename ?? null,
        channel_id: payload.channelId ?? ctx.channelId ?? deps.config.SLACK_CHANNEL_GRADES,
        thread_ts: payload.threadTs ?? ctx.threadTs ?? ctx.messageTs ?? null,
        uploaded_by: actor.actorId,
        ignore_duration_mismatch: true,
      },
      actorType: actor.actorType,
      actorId: actor.actorId,
    });
    return {
      ok: true,
      ephemeral: false,
      text: `Duration check overridden — re-running hydration (job \`${enq.job.id.slice(0, 8)}\`).`,
      data: { jobId: enq.job.id },
    };
  }

  // 8. "Set key" button -> opens Camelot key modal
  if (ctx.actionId === 'song_set_key_open') {
    const songId = String(payload.songId ?? '');
    const view: Record<string, unknown> = {
      type: 'modal',
      callback_id: 'song_set_key_submit',
      private_metadata: JSON.stringify({ songId, channelId: ctx.channelId ?? null }),
      title: { type: 'plain_text', text: 'Set Camelot Key' },
      submit: { type: 'plain_text', text: 'Save Key' },
      close: { type: 'plain_text', text: 'Cancel' },
      blocks: [
        {
          type: 'input',
          block_id: 'camelot',
          label: { type: 'plain_text', text: 'Camelot code (e.g. 8A, 11B)' },
          element: { type: 'plain_text_input', action_id: 'value' },
        },
      ],
    };
    if (deps.slack && ctx.triggerId) {
      await deps.slack.views.open({ trigger_id: ctx.triggerId, view });
    }
    return { ok: true, ephemeral: true, text: 'Opened Set key modal.', data: { view } };
  }

  // 9. Curator-only Spend Override buttons ("Make anyway" / "Run with unranked retrieval?") -> resume `make_plan`
  if (
    ctx.actionId === 'make_override_answerability' ||
    ctx.actionId === 'make_override_jev_degraded'
  ) {
    const planningSessionId = String(payload.planningSessionId ?? payload.planning_session_id ?? '');
    if (!planningSessionId) {
      return { ok: false, ephemeral: true, text: 'Missing planningSessionId.' };
    }
    const overrideKind =
      ctx.actionId === 'make_override_answerability' ? 'low_answerability' : 'jev_degraded';

    const enq = await enqueueJob(deps.pool, {
      jobType: 'make_plan',
      payload: {
        resume_planning_session_id: planningSessionId,
        override_kind: overrideKind,
        overridden_by: actor.actorId,
        actor_type: actor.actorType,
        actor_id: actor.actorId,
      },
      idempotencyKey: `make_resume:${planningSessionId}:${overrideKind}`,
      slackChannelId: ctx.channelId ?? deps.config.SLACK_CHANNEL_GEN,
      slackMessageTs: ctx.messageTs ?? null,
      actorType: actor.actorType,
      actorId: actor.actorId,
    });
    return {
      ok: true,
      ephemeral: false,
      text: `Curator override (${overrideKind}) accepted — resuming \`make_plan\` (job \`${enq.job.id.slice(0, 8)}\`).`,
      data: { jobId: enq.job.id },
    };
  }

  if (ctx.actionId === 'make_cancel_plan') {
    const planningSessionId = String(payload.planningSessionId ?? payload.planning_session_id ?? '');
    if (planningSessionId) {
      await deps.pool.query(
        `UPDATE planning_sessions SET status = 'cancelled', closed_at = now() WHERE id = $1`,
        [planningSessionId],
      );
    }
    return { ok: true, ephemeral: false, text: `Cancelled planning session \`${planningSessionId}\`.` };
  }

  // 10. Curator-only Publish Gate "Override and deliver" -> opens reason modal
  if (ctx.actionId === 'publish_gate_override_open') {
    const generationId = String(payload.generationId ?? '');
    if (!generationId) return { ok: false, ephemeral: true, text: 'Missing generationId.' };
    const view: Record<string, unknown> = {
      type: 'modal',
      callback_id: 'publish_gate_override_submit',
      private_metadata: JSON.stringify({
        generationId,
        channelId: ctx.channelId ?? deps.config.SLACK_CHANNEL_GEN,
        messageTs: ctx.messageTs ?? null,
      }),
      title: { type: 'plain_text', text: 'Override Publish Gate' },
      submit: { type: 'plain_text', text: 'Override & Deliver' },
      close: { type: 'plain_text', text: 'Cancel' },
      blocks: [
        {
          type: 'input',
          block_id: 'reason',
          label: { type: 'plain_text', text: 'Typed override reason (logged to decision_log)' },
          element: { type: 'plain_text_input', action_id: 'value', multiline: true },
        },
      ],
    };
    if (deps.slack && ctx.triggerId) {
      await deps.slack.views.open({ trigger_id: ctx.triggerId, view });
    }
    return { ok: true, ephemeral: true, text: 'Opened publish-gate override modal.', data: { view } };
  }

  // 11. "Refresh download links" -> enqueue `deliver_generation` refresh
  if (ctx.actionId === 'generation_refresh_links') {
    const generationId = String(payload.generationId ?? '');
    if (!generationId) return { ok: false, ephemeral: true, text: 'Missing generationId.' };
    const enq = await enqueueJob(deps.pool, {
      jobType: 'deliver_generation',
      payload: {
        generation_id: generationId,
        trigger: 'refresh_links',
        refresh_links_only: true,
        actor_id: actor.actorId,
      },
      slackChannelId: ctx.channelId ?? deps.config.SLACK_CHANNEL_GEN,
      slackMessageTs: ctx.messageTs ?? null,
      actorType: actor.actorType,
      actorId: actor.actorId,
    });
    return {
      ok: true,
      ephemeral: true,
      text: `Refreshing download links (job \`${enq.job.id.slice(0, 8)}\`)...`,
      data: { jobId: enq.job.id },
    };
  }

  // 12. "Mark posted" button -> checks `approved` status and opens modal
  if (ctx.actionId === 'post_mark_posted_open') {
    const generationId = String(payload.generationId ?? '');
    if (!generationId) return { ok: false, ephemeral: true, text: 'Missing generationId.' };
    const genRes = await deps.pool.query<{ status: string }>(
      `SELECT status FROM generations WHERE id = $1`,
      [generationId],
    );
    if (genRes.rows[0]?.status !== 'approved') {
      return {
        ok: false,
        ephemeral: true,
        text: `Only 'approved' generations can be marked posted (current status: '${genRes.rows[0]?.status ?? 'not found'}').`,
      };
    }
    const view: Record<string, unknown> = {
      type: 'modal',
      callback_id: 'post_mark_posted_submit',
      private_metadata: JSON.stringify({
        generationId,
        channelId: ctx.channelId ?? deps.config.SLACK_CHANNEL_GEN,
        threadTs: ctx.messageTs ?? null,
      }),
      title: { type: 'plain_text', text: 'Mark Posted' },
      submit: { type: 'plain_text', text: 'Save Post' },
      close: { type: 'plain_text', text: 'Cancel' },
      blocks: [
        {
          type: 'input',
          block_id: 'platform',
          label: { type: 'plain_text', text: 'Platform' },
          element: {
            type: 'static_select',
            action_id: 'value',
            options: [
              { text: { type: 'plain_text', text: 'TikTok' }, value: 'tiktok' },
              { text: { type: 'plain_text', text: 'Instagram Reels' }, value: 'instagram_reels' },
              { text: { type: 'plain_text', text: 'YouTube Shorts' }, value: 'youtube_shorts' },
            ],
          },
        },
        {
          type: 'input',
          block_id: 'url',
          label: { type: 'plain_text', text: 'Post URL' },
          element: { type: 'plain_text_input', action_id: 'value' },
        },
        {
          type: 'input',
          block_id: 'sound_selected',
          label: { type: 'plain_text', text: 'Did you select the Official Sound?' },
          element: {
            type: 'static_select',
            action_id: 'value',
            options: [
              { text: { type: 'plain_text', text: 'Yes' }, value: 'true' },
              { text: { type: 'plain_text', text: 'No' }, value: 'false' },
            ],
          },
        },
      ],
    };
    if (deps.slack && ctx.triggerId) {
      await deps.slack.views.open({ trigger_id: ctx.triggerId, view });
    }
    return { ok: true, ephemeral: true, text: 'Opened Mark posted modal.', data: { view } };
  }

  // 13. "Add stats screenshot" -> enqueues `ocr_stats` (or instructs drop in thread)
  if (ctx.actionId === 'stats_add_screenshot') {
    const postId = typeof payload.postId === 'string' ? payload.postId : null;
    const officialSoundId =
      typeof payload.officialSoundId === 'string' ? payload.officialSoundId : null;
    const evidenceUri = typeof payload.evidenceUri === 'string' ? payload.evidenceUri : null;
    if (evidenceUri) {
      const enq = await enqueueJob(deps.pool, {
        jobType: 'ocr_stats',
        payload: {
          scope: officialSoundId ? 'sound' : 'post',
          post_id: postId,
          official_sound_id: officialSoundId,
          evidence_uri: evidenceUri,
        },
        slackChannelId: ctx.channelId ?? deps.config.SLACK_CHANNEL_STATS,
        slackMessageTs: ctx.messageTs ?? null,
        actorType: actor.actorType,
        actorId: actor.actorId,
      });
      return {
        ok: true,
        ephemeral: false,
        text: `Stats screenshot queued for Gemini OCR (job \`${enq.job.id.slice(0, 8)}\`).`,
        data: { jobId: enq.job.id },
      };
    }
    return {
      ok: true,
      ephemeral: true,
      text: 'Drop the TikTok Studio / Official Sound screenshot image in this thread to run Gemini OCR.',
    };
  }

  // 14. "Report mute/removal" -> marks post muted/removed + Strike Governor check
  if (ctx.actionId === 'post_report_mute_removal') {
    const postId = String(payload.postId ?? '');
    const status = payload.status === 'muted' ? 'muted' : 'removed';
    if (!postId) return { ok: false, ephemeral: true, text: 'Missing postId.' };

    const strikeInfo = await withTransaction(deps.pool, async (client) => {
      const upd = await client.query<{ platform: PostPlatform }>(
        `UPDATE posts SET status = $2, updated_at = now() WHERE id = $1 RETURNING platform`,
        [postId, status],
      );
      const platform = upd.rows[0]?.platform ?? 'tiktok';
      await client.query(
        `INSERT INTO collab_events (actor_type, actor_id, event_type, channel, payload)
         VALUES ($1, $2, 'post_mute_or_removal', $3, $4::jsonb)`,
        [
          actor.actorType,
          actor.actorId,
          ctx.channelId ?? null,
          JSON.stringify({ post_id: postId, status, platform }),
        ],
      );
      const windowDays = deps.strikeWindowDays ?? 90;
      const pauseCount = deps.strikePauseCount ?? 2;
      const cntRes = await client.query<{ cnt: string }>(
        `SELECT count(*)::text AS cnt
           FROM posts
          WHERE platform = $1
            AND status IN ('removed', 'muted')
            AND updated_at >= now() - make_interval(days => $2)`,
        [platform, windowDays],
      );
      const strikes = Number(cntRes.rows[0]?.cnt ?? 0);
      const paused = strikes >= pauseCount;
      if (paused) {
        await recordIncident(client, {
          severity: 'critical',
          source: 'compliance',
          message: `Strike Governor PAUSED ${platform}: ${strikes} removals/mutes in ${windowDays}d. Clear via /ops strikes clear ${platform}.`,
          dedupeKey: `strike_pause:${platform}`,
        });
      }
      return { platform, strikes, paused };
    });

    return {
      ok: true,
      ephemeral: false,
      text:
        `Marked post \`${postId}\` as *${status}* (${strikeInfo.platform}).` +
        (strikeInfo.paused ? ` *STRIKE GOVERNOR PAUSED* (${strikeInfo.strikes} strikes).` : ''),
      data: strikeInfo,
    };
  }

  // 14b. "Human Deleted (No Strike)" -> marks post deleted without triggering Strike Governor
  if (ctx.actionId === 'post_confirm_human_deleted') {
    const postId = String(payload.postId ?? payload.post_id ?? '');
    if (!postId) return { ok: false, ephemeral: true, text: 'Missing postId.' };

    await withTransaction(deps.pool, async (client) => {
      await client.query(
        `UPDATE posts SET status = 'deleted', updated_at = now() WHERE id = $1`,
        [postId],
      );
      await client.query(
        `INSERT INTO collab_events (actor_type, actor_id, event_type, channel, payload)
         VALUES ($1, $2, 'post_human_deleted', $3, $4::jsonb)`,
        [
          actor.actorType,
          actor.actorId,
          ctx.channelId ?? null,
          JSON.stringify({ post_id: postId, status: 'deleted' }),
        ],
      );
    });
    return {
      ok: true,
      ephemeral: false,
      text: `Marked post \`${postId}\` as *deleted* by human (not counted as a copyright strike).`,
    };
  }

  // 14c. Nightly reconcile "Which generation is this?" select -> link untracked TikTok video to generation
  if (ctx.actionId === 'reconcile_link_generation') {
    const generationId = String(payload.generationId ?? payload.generation_id ?? '');
    const tiktokVideoId = String(payload.tiktokVideoId ?? payload.tiktok_video_id ?? '');
    const shareUrl = typeof payload.shareUrl === 'string' ? payload.shareUrl : null;
    if (!generationId || !tiktokVideoId) {
      return { ok: false, ephemeral: true, text: 'Missing generationId or tiktokVideoId.' };
    }

    const now = (deps.now ?? (() => new Date()))();
    const postId = await withTransaction(deps.pool, async (client) => {
      const existing = await client.query<{ id: string }>(
        `SELECT id FROM posts WHERE platform = 'tiktok' AND external_id = $1 AND deleted_at IS NULL LIMIT 1`,
        [tiktokVideoId],
      );
      if (existing.rows[0]) {
        await client.query(
          `UPDATE posts SET generation_id = $2, updated_at = now() WHERE id = $1`,
          [existing.rows[0].id, generationId],
        );
        return existing.rows[0].id;
      }
      const pRes = await client.query<{ id: string }>(
        `INSERT INTO posts (
           platform, external_id, url, generation_id, published_at, status, posted_by
         )
         VALUES ('tiktok', $1, $2, $3, $4, 'posted', $5)
         RETURNING id`,
        [tiktokVideoId, shareUrl, generationId, now.toISOString(), actor.actorId],
      );
      return pRes.rows[0]!.id;
    });
    return {
      ok: true,
      ephemeral: false,
      text: `Linked TikTok video \`${tiktokVideoId}\` to generation \`${generationId.slice(0, 8)}\` (post \`${postId.slice(0, 8)}\`).`,
      data: { postId, generationId, tiktokVideoId },
    };
  }

  // 14d. Manual OCR fallback / edit modal openers (§9.4)
  if (ctx.actionId === 'stats_enter_manual_open' || ctx.actionId === 'stats_edit_ocr_open') {
    const callbackId =
      ctx.actionId === 'stats_edit_ocr_open' ? 'stats_edit_ocr_submit' : 'stats_enter_manual_submit';
    const scope = payload.scope === 'sound' ? 'sound' : 'post';
    const view: Record<string, unknown> = {
      type: 'modal',
      callback_id: callbackId,
      private_metadata: JSON.stringify({
        scope,
        postId: payload.postId ?? payload.post_id ?? null,
        officialSoundId: payload.officialSoundId ?? payload.official_sound_id ?? null,
        evidenceUri: payload.evidenceUri ?? payload.evidence_uri ?? null,
        snapshotId: payload.snapshotId ?? null,
        channelId: ctx.channelId ?? deps.config.SLACK_CHANNEL_STATS,
      }),
      title: {
        type: 'plain_text',
        text: ctx.actionId === 'stats_edit_ocr_open' ? 'Edit OCR Stats' : 'Enter Stats Manually',
      },
      submit: { type: 'plain_text', text: 'Save Stats' },
      close: { type: 'plain_text', text: 'Cancel' },
      blocks:
        scope === 'sound'
          ? [
              {
                type: 'input',
                block_id: 'fan_videos',
                label: { type: 'plain_text', text: 'Official Sound video count (fan_videos)' },
                element: { type: 'plain_text_input', action_id: 'value' },
              },
            ]
          : [
              {
                type: 'input',
                block_id: 'views',
                optional: true,
                label: { type: 'plain_text', text: 'Views' },
                element: { type: 'plain_text_input', action_id: 'value' },
              },
              {
                type: 'input',
                block_id: 'likes',
                optional: true,
                label: { type: 'plain_text', text: 'Likes' },
                element: { type: 'plain_text_input', action_id: 'value' },
              },
              {
                type: 'input',
                block_id: 'comments',
                optional: true,
                label: { type: 'plain_text', text: 'Comments' },
                element: { type: 'plain_text_input', action_id: 'value' },
              },
              {
                type: 'input',
                block_id: 'shares',
                optional: true,
                label: { type: 'plain_text', text: 'Shares' },
                element: { type: 'plain_text_input', action_id: 'value' },
              },
              {
                type: 'input',
                block_id: 'saves',
                optional: true,
                label: { type: 'plain_text', text: 'Saves / Bookmarks' },
                element: { type: 'plain_text_input', action_id: 'value' },
              },
            ],
    };
    if (deps.slack && ctx.triggerId) {
      await deps.slack.views.open({ trigger_id: ctx.triggerId, view });
    }
    return {
      ok: true,
      ephemeral: true,
      text: `Opened ${callbackId} modal.`,
      data: { view },
    };
  }

  // 15. Lesson Approve / Reject / Retire (curator-only)
  if (
    ctx.actionId === 'lesson_approve' ||
    ctx.actionId === 'lesson_reject' ||
    ctx.actionId === 'lesson_retire'
  ) {
    const lessonId = String(
      payload.lessonId ?? payload.lesson_id ?? extractRawScalarValue(ctx.value),
    );
    if (!lessonId) return { ok: false, ephemeral: true, text: 'Missing lessonId.' };

    await withTransaction(deps.pool, async (client) => {
      if (ctx.actionId === 'lesson_approve') {
        await client.query(
          `UPDATE lessons
              SET status = 'probation', approved_by = $2, approved_at = now(), updated_at = now()
            WHERE id = $1`,
          [lessonId, actor.actorId],
        );
        await client.query(
          `INSERT INTO learning_events (kind, lesson_id, summary, actor_type, actor_id)
           VALUES ('lesson_approved', $1, 'Curator approved lesson to probation', $2, $3)`,
          [lessonId, actor.actorType, actor.actorId],
        );
        await enqueueJob(client, {
          jobType: 'embed_entity',
          payload: { source_table: 'lessons', source_id: lessonId, modality: 'text' },
          idempotencyKey: `embed:lessons:${lessonId}:probation`,
          actorType: actor.actorType,
          actorId: actor.actorId,
        });
      } else if (ctx.actionId === 'lesson_reject') {
        await client.query(
          `UPDATE lessons SET status = 'rejected', updated_at = now() WHERE id = $1`,
          [lessonId],
        );
      } else {
        await client.query(
          `UPDATE lessons SET status = 'retired', retired_at = now(), updated_at = now() WHERE id = $1`,
          [lessonId],
        );
        await client.query(
          `INSERT INTO learning_events (kind, lesson_id, summary, actor_type, actor_id)
           VALUES ('lesson_retired', $1, 'Curator retired lesson', $2, $3)`,
          [lessonId, actor.actorType, actor.actorId],
        );
      }
    });
    return {
      ok: true,
      ephemeral: false,
      text: `Lesson \`${lessonId.slice(0, 8)}\` updated via *${ctx.actionId}*.`,
    };
  }

  // 16. Tool-gate Approve / Deny (curator-only, §8.4)
  if (ctx.actionId === 'tool_gate_approve' || ctx.actionId === 'tool_gate_deny') {
    const requestId = String(
      payload.requestId ??
        payload.toolGateRequestId ??
        payload.id ??
        extractRawScalarValue(ctx.value),
    );
    if (!requestId) return { ok: false, ephemeral: true, text: 'Missing tool_gate requestId.' };
    const nextStatus = ctx.actionId === 'tool_gate_approve' ? 'allowed' : 'denied';
    const upd = await deps.pool.query<{ id: string }>(
      `UPDATE tool_gate_requests
          SET status = $2, decided_by = $3, decided_at = now()
        WHERE id = $1 AND status IN ('pending', 'asked')
        RETURNING id`,
      [requestId, nextStatus, actor.actorId],
    );
    if (upd.rows.length === 0) {
      return {
        ok: false,
        ephemeral: true,
        text: `Tool-gate request \`${requestId}\` already decided or expired.`,
      };
    }
    return {
      ok: true,
      ephemeral: false,
      text: `Tool-gate request \`${requestId.slice(0, 8)}\` *${nextStatus}* by <@${actor.actorId}>.`,
    };
  }

  // 17. Curator-only Set `commercial_track='commercial_clear'` on library asset
  if (ctx.actionId === 'asset_commercial_clear_open') {
    const assetId = String(payload.assetId ?? '');
    const view: Record<string, unknown> = {
      type: 'modal',
      callback_id: 'asset_commercial_clear_submit',
      private_metadata: JSON.stringify({ assetId, channelId: ctx.channelId ?? null }),
      title: { type: 'plain_text', text: 'Mark Commercial Clear' },
      submit: { type: 'plain_text', text: 'Confirm Clear' },
      close: { type: 'plain_text', text: 'Cancel' },
      blocks: [
        {
          type: 'input',
          block_id: 'licence_note',
          label: { type: 'plain_text', text: 'Typed licence / ownership note (required)' },
          element: { type: 'plain_text_input', action_id: 'value', multiline: true },
        },
      ],
    };
    if (deps.slack && ctx.triggerId) {
      await deps.slack.views.open({ trigger_id: ctx.triggerId, view });
    }
    return { ok: true, ephemeral: true, text: 'Opened commercial_clear modal.', data: { view } };
  }

  // 18. GPU Extend / Stop confirm buttons
  if (ctx.actionId === 'gpu_extend_session') {
    const sessionId = String(payload.sessionId ?? '');
    const upd = await deps.pool.query<{ extend_count: number }>(
      `UPDATE gpu_sessions
          SET idle_snooze_until = GREATEST(COALESCE(idle_snooze_until, now()), now())
                                  + make_interval(mins => $2),
              extend_count = extend_count + 1,
              updated_at = now()
        WHERE id = $1 AND status = 'on' AND extend_count < $3
        RETURNING extend_count`,
      [sessionId, deps.config.RUNPOD_EXTEND_MINUTES, deps.config.RUNPOD_EXTEND_MAX],
    );
    if (upd.rows.length === 0) {
      return { ok: false, ephemeral: true, text: 'Cannot extend GPU session (limit reached or not on).' };
    }
    return {
      ok: true,
      ephemeral: false,
      text: `Extended GPU session by +${deps.config.RUNPOD_EXTEND_MINUTES} min (${upd.rows[0]!.extend_count}/${deps.config.RUNPOD_EXTEND_MAX}).`,
    };
  }

  if (ctx.actionId === 'gpu_stop_confirm_yes') {
    const sessionId = String(payload.sessionId ?? '');
    await deps.pool.query(
      `UPDATE gpu_sessions
          SET stop_requested_at = now(), stop_reason = 'manual', updated_at = now()
        WHERE id = $1 AND status IN ('starting','on','draining')`,
      [sessionId],
    );
    return { ok: true, ephemeral: false, text: `Force stop requested for GPU session \`${sessionId.slice(0, 8)}\`.` };
  }

  if (ctx.actionId === 'gpu_stop_confirm_no') {
    return { ok: true, ephemeral: true, text: 'GPU session kept running.' };
  }

  // Pop Gear 2 sprint
  if (ctx.actionId === 'pop_start_gear2_sprint') {
    const postId = String(
      payload.postId ?? payload.post_id ?? extractRawScalarValue(ctx.value),
    );
    const goalId = await withTransaction(deps.pool, async (client) => {
      const gRes = await client.query<{ id: string }>(
        `INSERT INTO goals (title, horizon, status, owner_slack_user)
         VALUES ($1, 'week', 'active', $2)
         RETURNING id`,
        [`Gear 2 Sprint for pop post ${postId.slice(0, 8)}`, actor.actorId],
      );
      const gid = gRes.rows[0]!.id;
      const tasks = [
        'Workflow B full-single Gear 2 make',
        'Finishing night & ear sign-off',
        'Cover artwork',
        'Distributor upload (DistroKid)',
        'Lock release date (7–14 days)',
      ];
      for (let i = 0; i < tasks.length; i++) {
        await client.query(
          `INSERT INTO work_items (goal_id, title, status, priority, assignee_slack_user, source, source_ref_type, source_ref_id)
           VALUES ($1, $2, 'ready', $3, $4, 'bot', 'post', $5)`,
          [gid, tasks[i], (i + 1) * 10, actor.actorId, postId || null],
        );
      }
      return gid;
    });
    return {
      ok: true,
      ephemeral: false,
      text: `Started Gear 2 sprint goal \`${goalId.slice(0, 8)}\` with 5 checklist items.`,
      data: { goalId, postId },
    };
  }

  // Pop Dismiss ("Not a pop")
  if (ctx.actionId === 'pop_dismiss') {
    const postId = String(
      payload.postId ?? payload.post_id ?? extractRawScalarValue(ctx.value),
    );
    if (postId) {
      await withTransaction(deps.pool, async (client) => {
        await client.query(
          `UPDATE post_scores SET is_pop_candidate = false WHERE post_id = $1`,
          [postId],
        );
        await client.query(
          `INSERT INTO decision_log (decision_type, summary, actor_type, actor_id, payload)
           VALUES ('pop_trigger', $1, $2, $3, $4::jsonb)`,
          [
            `Pop dismissed for post ${postId.slice(0, 8)}`,
            actor.actorType,
            actor.actorId,
            JSON.stringify({ post_id: postId, action: 'dismissed' }),
          ],
        );
      });
    }
    return {
      ok: true,
      ephemeral: false,
      text: `Dismissed pop alert for post \`${postId.slice(0, 8)}\`.`,
      data: { postId },
    };
  }

  return { ok: true, ephemeral: true, text: `Action '${ctx.actionId}' acknowledged.` };
}

// --- Modal Submission Handlers ---

export type ModalValues = Record<
  string,
  Record<
    string,
    {
      value?: string | null;
      selected_option?: { value: string } | null;
    }
  >
>;

function readModalField(values: ModalValues, blockId: string): string | undefined {
  const block = values[blockId];
  if (!block) return undefined;
  const field = block.value ?? Object.values(block)[0];
  if (!field) return undefined;
  if (field.selected_option) return field.selected_option.value;
  return field.value ?? undefined;
}

export interface ModalSubmissionContext {
  callbackId: string;
  teamId: string | undefined;
  userId: string | undefined;
  privateMetadata: string;
  values: ModalValues;
}

export type ModalSubmissionResult =
  | { ok: true; text: string; data?: Record<string, unknown> }
  | { ok: false; errors?: Record<string, string>; text: string };

export async function handleModalSubmission(
  ctx: ModalSubmissionContext,
  deps: BotActionDeps,
): Promise<ModalSubmissionResult> {
  const meta = safeParseJson<Record<string, unknown>>(ctx.privateMetadata);
  const channelId = typeof meta.channelId === 'string' ? meta.channelId : null;

  const authzAction: AuthzAction =
    ctx.callbackId === 'publish_gate_override_submit'
      ? 'publish:override'
      : ctx.callbackId === 'post_mark_posted_submit'
        ? 'post:mark_posted'
        : ctx.callbackId === 'asset_commercial_clear_submit'
          ? 'asset:commercial_clear'
          : ctx.callbackId === 'song_set_key_submit' ||
              ctx.callbackId === 'stats_enter_manual_submit' ||
              ctx.callbackId === 'stats_edit_ocr_submit'
            ? 'card:helper'
            : 'rubric:submit';

  const decision = await authorizeAndAudit(
    deps.pool,
    {
      teamId: ctx.teamId,
      userId: ctx.userId,
      channelId,
      action: authzAction,
      detail: { callback_id: ctx.callbackId },
    },
    deps.config,
  );
  if (!decision.allowed) {
    return { ok: false, text: decision.message };
  }
  const actor = decision.actor;

  // 1. 10-field ADR Rubric Grade submission
  if (ctx.callbackId === 'rubric_grade_submit') {
    const rubricMeta = meta as unknown as RubricModalMetadata;
    const momentsRaw = readModalField(ctx.values, 'best_moments_raw') ?? '';
    const momentCheck = parseMomentLines(momentsRaw);
    if (!momentCheck.ok) {
      return {
        ok: false,
        errors: { best_moments_raw: momentCheck.errors.join(' | ').slice(0, 200) },
        text: 'Invalid best moments',
      };
    }

    const mixNotes = readModalField(ctx.values, 'mix_setup_notes');
    const mixParamsRaw = readModalField(ctx.values, 'mix_setup_params');
    const rawSubmission = {
      hook_strength: Number(readModalField(ctx.values, 'hook_strength')),
      dancefloor_energy: Number(readModalField(ctx.values, 'dancefloor_energy')),
      brand_fit: Number(readModalField(ctx.values, 'brand_fit')),
      release_ready: readModalField(ctx.values, 'release_ready') === 'true',
      overall: Number(readModalField(ctx.values, 'overall')),
      why_picked: readModalField(ctx.values, 'why_picked') ?? '',
      best_moments_raw: momentsRaw,
      mix_setup: parseMixSetupParamsString(mixParamsRaw, mixNotes),
      reference_use: readModalField(ctx.values, 'reference_use') ?? 'learn',
      decision: readModalField(ctx.values, 'decision') ?? 'abstain',
      primary_genre_id: readModalField(ctx.values, 'primary_genre_id') ?? null,
    };

    const parsed = rubricSubmissionSchema.safeParse(rawSubmission);
    if (!parsed.success) {
      const errors: Record<string, string> = {};
      for (const issue of parsed.error.issues) {
        const key = String(issue.path[0] ?? 'why_picked');
        errors[key] = issue.message;
      }
      return { ok: false, errors, text: 'Validation failed' };
    }

    const gradeResult = await withTransaction(deps.pool, (client) =>
      applyTwoPartnerGrade(client, {
        targetType: rubricMeta.targetType,
        targetId: rubricMeta.targetId,
        actor,
        submission: parsed.data,
        rubricResponseId: rubricMeta.rubricResponseId ?? null,
        allowCollabPublishApprove: deps.config.ALLOW_COLLAB_PUBLISH_APPROVE,
        slackChannelId: rubricMeta.channelId,
        slackMessageTs: rubricMeta.messageTs,
      }),
    );

    // Post follow-up thread messages outside TX (zero highlights notice / R2 hydration prompt).
    if (deps.slack && rubricMeta.channelId && rubricMeta.messageTs) {
      if (gradeResult.zeroHighlightsNotice) {
        await deps.slack.chat.postMessage({
          channel: rubricMeta.channelId,
          thread_ts: rubricMeta.messageTs,
          text: ZERO_HIGHLIGHTS_NOTICE,
        });
      }
      if (gradeResult.shouldPromptHydration) {
        await deps.slack.chat.postMessage({
          channel: rubricMeta.channelId,
          thread_ts: rubricMeta.messageTs,
          text: 'Upload a purchased lossless master via R2 link or thread drop.',
          blocks: buildHydrationPromptBlocks(rubricMeta.targetId),
        });
      }
    }

    if (deps.cardUpdater && rubricMeta.channelId && rubricMeta.messageTs) {
      await deps.cardUpdater.scheduleUpdate({
        channel: rubricMeta.channelId,
        ts: rubricMeta.messageTs,
        text: `Updated status: *${gradeResult.newStatus}* (graded by <@${actor.actorId}>)`,
      });
    }

    return {
      ok: true,
      text: `Grade saved (${gradeResult.previousStatus} → ${gradeResult.newStatus}).`,
      data: { ...gradeResult },
    };
  }

  // 2. Add Highlight modal
  if (ctx.callbackId === 'rubric_highlight_submit') {
    const songId = String(meta.songId ?? '');
    const momentsRaw = readModalField(ctx.values, 'best_moments_raw') ?? '';
    const momentCheck = parseMomentLines(momentsRaw);
    if (!momentCheck.ok || momentCheck.moments.length === 0) {
      return {
        ok: false,
        errors: {
          best_moments_raw: momentCheck.ok
            ? 'Enter at least one moment line (m:ss-m:ss label [note])'
            : momentCheck.errors.join(' | ').slice(0, 200),
        },
        text: 'Invalid highlights',
      };
    }

    const mixSetup = buildMixSetup({ notes: readModalField(ctx.values, 'mix_setup_notes') });

    const createdAssets = await withTransaction(deps.pool, async (client) => {
      const assetIds: string[] = [];
      for (const m of momentCheck.moments) {
        const hl = await client.query<{ id: string }>(
          `INSERT INTO song_highlights (song_id, actor_type, actor_id, start_ms, end_ms, label, note)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           RETURNING id`,
          [songId, actor.actorType, actor.actorId, m.startMs, m.endMs, m.label, m.note],
        );
        const asset = await client.query<{ id: string }>(
          `INSERT INTO library_assets (
             song_id, song_highlight_id, kind, label, note, start_ms, end_ms,
             mix_setup, commercial_track, audio_ready, actor_type, actor_id, active
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, 'research_only', false, $9, $10, true)
           RETURNING id`,
          [
            songId,
            hl.rows[0]!.id,
            m.label,
            m.label,
            m.note,
            m.startMs,
            m.endMs,
            JSON.stringify(mixSetup),
            actor.actorType,
            actor.actorId,
          ],
        );
        const assetId = asset.rows[0]!.id;
        assetIds.push(assetId);
        await enqueueJob(client, {
          jobType: 'embed_entity',
          payload: { source_table: 'library_assets', source_id: assetId, modality: 'text' },
          idempotencyKey: `embed:library_assets:${assetId}:text:hl`,
          actorType: actor.actorType,
          actorId: actor.actorId,
        });
      }
      return assetIds;
    });

    return {
      ok: true,
      text: `Added ${createdAssets.length} highlight asset(s) to song \`${songId.slice(0, 8)}\`.`,
      data: { createdAssets },
    };
  }

  // 3. Set Key modal
  if (ctx.callbackId === 'song_set_key_submit') {
    const songId = String(meta.songId ?? '');
    const rawKey = readModalField(ctx.values, 'camelot') ?? '';
    let parsedKey;
    try {
      parsedKey = parseCamelot(rawKey);
    } catch {
      return {
        ok: false,
        errors: { camelot: 'Invalid Camelot code (expected 1A–12A or 1B–12B)' },
        text: 'Invalid Camelot key',
      };
    }
    await deps.pool.query(
      `UPDATE songs SET camelot = $2, key_confidence = 1.000, updated_at = now() WHERE id = $1`,
      [songId, parsedKey.code],
    );
    return { ok: true, text: `Updated song key to *${parsedKey.code}*.` };
  }

  // 4. Curator-only Publish Gate Override modal
  if (ctx.callbackId === 'publish_gate_override_submit') {
    const generationId = String(meta.generationId ?? '');
    const reason = (readModalField(ctx.values, 'reason') ?? '').trim();
    if (!reason) {
      return { ok: false, errors: { reason: 'Typed reason is required.' }, text: 'Reason required' };
    }
    const result = await withTransaction(deps.pool, async (client) => {
      const enq = await enqueueJob(client, {
        jobType: 'deliver_generation',
        payload: {
          generation_id: generationId,
          trigger: 'curator_override',
          override_reason: reason,
          actor_id: actor.actorId,
        },
        idempotencyKey: `deliver:${generationId}:override`,
        slackChannelId: channelId,
        slackMessageTs: typeof meta.messageTs === 'string' ? meta.messageTs : null,
        actorType: actor.actorType,
        actorId: actor.actorId,
      });
      if (enq.inserted) await client.query(
        `INSERT INTO decision_log (generation_id, job_id, decision_type, summary, actor_type, actor_id, payload)
         VALUES ($1, $2, 'publish_gate', $3, $4, $5, $6::jsonb)`,
        [generationId, enq.job.id, `Curator overrode publish gate for generation ${generationId.slice(0, 8)}`,
          actor.actorType, actor.actorId, JSON.stringify({ generation_id: generationId, action: 'override_deliver', reason })],
      );
      return {jobId: enq.job.id, inserted: enq.inserted};
    });
    return {
      ok: true,
      text: result.inserted ? `Curator override recorded; delivery queued (job ${result.jobId.slice(0, 8)}).` : `Override delivery already queued or completed (job ${result.jobId.slice(0, 8)}).`,
      data: { jobId: result.jobId },
    };
  }

  // 5. Mark Posted modal (`approved` generations only, schedules T+24h/72h/7d `stats_pull`)
  if (ctx.callbackId === 'post_mark_posted_submit') {
    const generationId = String(meta.generationId ?? '');
    const platform = (readModalField(ctx.values, 'platform') ?? 'tiktok') as PostPlatform;
    const postUrl = (readModalField(ctx.values, 'url') ?? '').trim();
    const soundSelected = readModalField(ctx.values, 'sound_selected') === 'true';
    if (!postUrl) {
      return { ok: false, errors: { url: 'Post URL is required.' }, text: 'URL required' };
    }
    const now = (deps.now ?? (() => new Date()))();
    const externalId = extractPostExternalId(postUrl);

    const postId = await withTransaction(deps.pool, async (client) => {
      const genRes = await client.query<{
        status: string;
        is_exploration: boolean;
        official_sound_id: string | null;
        clip_element_id: string | null;
      }>(
        `SELECT g.status,
                COALESCE(ps.is_exploration, false) AS is_exploration,
                (
                  SELECT os.id
                    FROM clip_elements ce
                    JOIN official_sounds os ON os.owned_element_version_id = ce.owned_element_version_id
                   WHERE ce.generation_id = g.id
                   ORDER BY os.created_at DESC
                   LIMIT 1
                ) AS official_sound_id,
                (
                  SELECT ce.id FROM clip_elements ce WHERE ce.generation_id = g.id LIMIT 1
                ) AS clip_element_id
           FROM generations g
           LEFT JOIN planning_sessions ps ON ps.id = g.planning_session_id
          WHERE g.id = $1
          FOR UPDATE`,
        [generationId],
      );
      const gen = genRes.rows[0];
      if (!gen || gen.status !== 'approved') {
        throw new Error(`Generation '${generationId}' must be 'approved' before marking posted`);
      }

      const pRes = await client.query<{ id: string }>(
        `INSERT INTO posts (
           platform, external_id, url, generation_id, clip_element_id, official_sound_id,
           published_at, is_exploration, status, sound_selected, posted_by, slack_thread_ts
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'posted', $9, $10, $11)
         RETURNING id`,
        [
          platform,
          externalId,
          postUrl,
          generationId,
          gen.clip_element_id,
          gen.official_sound_id,
          now.toISOString(),
          gen.is_exploration,
          soundSelected,
          actor.actorId,
          typeof meta.threadTs === 'string' ? meta.threadTs : null,
        ],
      );
      const pid = pRes.rows[0]!.id;

      await client.query(
        `INSERT INTO ship_calendar_entries (planned_at, platform, title, status, post_id)
         VALUES ($1, $2, $3, 'shipped', $4)`,
        [now.toISOString(), platform, `Posted generation ${generationId.slice(0, 8)}`, pid],
      );
      await client.query(
        `INSERT INTO provenance_events (entity_type, entity_id, event_type, actor_type, actor_id, payload)
         VALUES ('post', $1, 'created', $2, $3, $4::jsonb)`,
        [
          pid,
          actor.actorType,
          actor.actorId,
          JSON.stringify({ generation_id: generationId, platform, sound_selected: soundSelected }),
        ],
      );

      for (const horizonHours of [24, 72, 168]) {
        const horizon = horizonHours === 24 ? '24h' : horizonHours === 72 ? '72h' : '7d';
        const runAfter = new Date(now.getTime() + horizonHours * 3_600_000);
        await enqueueJob(client, {
          jobType: 'stats_pull',
          payload: {
            mode: 'post_horizon',
            post_id: pid,
            platform,
            horizon,
            horizon_hours: horizonHours,
          },
          runAfter,
          idempotencyKey: `stats_pull:${pid}:${horizonHours}h`,
          actorType: actor.actorType,
          actorId: actor.actorId,
        });
      }

      return pid;
    });

    return {
      ok: true,
      text: `Registered post \`${postId}\` and scheduled T+24h / T+72h / T+7d stats pulls.`,
      data: { postId },
    };
  }

  // 6. Curator-only Commercial Clear modal
  if (ctx.callbackId === 'asset_commercial_clear_submit') {
    const assetId = String(meta.assetId ?? '');
    const licenceNote = (readModalField(ctx.values, 'licence_note') ?? '').trim();
    if (!licenceNote) {
      return {
        ok: false,
        errors: { licence_note: 'A typed licence or ownership note is required.' },
        text: 'Licence note required',
      };
    }
    await withTransaction(deps.pool, async (client) => {
      await client.query(
        `UPDATE library_assets
            SET commercial_track = 'commercial_clear',
                licence_note = $2,
                updated_at = now()
          WHERE id = $1`,
        [assetId, licenceNote],
      );
      await client.query(
        `INSERT INTO provenance_events (
           entity_type, entity_id, event_type, commercial_track, actor_type, actor_id, payload
         )
         VALUES ('library_asset', $1, 'transformed', 'commercial_clear', $2, $3, $4::jsonb)`,
        [assetId, actor.actorType, actor.actorId, JSON.stringify({ licence_note: licenceNote })],
      );
    });
    return {
      ok: true,
      text: `Asset \`${assetId.slice(0, 8)}\` marked *commercial_clear* with licence note recorded.`,
    };
  }

  // 7. Manual OCR fallback / edit modal submission (append-only `post_stat_snapshots` row + `score_posts`)
  if (
    ctx.callbackId === 'stats_enter_manual_submit' ||
    ctx.callbackId === 'stats_edit_ocr_submit'
  ) {
    const scope = meta.scope === 'sound' ? 'sound' : 'post';
    const postId = typeof meta.postId === 'string' && meta.postId ? meta.postId : null;
    const officialSoundId =
      typeof meta.officialSoundId === 'string' && meta.officialSoundId
        ? meta.officialSoundId
        : null;
    const evidenceUri =
      typeof meta.evidenceUri === 'string' && meta.evidenceUri ? meta.evidenceUri : null;
    const now = (deps.now ?? (() => new Date()))();

    const parseOptInt = (key: string): number | null => {
      const raw = (readModalField(ctx.values, key) ?? '').trim().replace(/,/g, '');
      if (!raw) return null;
      const n = Number(raw);
      return Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
    };

    const views = parseOptInt('views');
    const likes = parseOptInt('likes');
    const comments = parseOptInt('comments');
    const shares = parseOptInt('shares');
    const saves = parseOptInt('saves');
    const fanVideos = parseOptInt('fan_videos');

    if (
      views === null &&
      likes === null &&
      comments === null &&
      shares === null &&
      saves === null &&
      fanVideos === null
    ) {
      return {
        ok: false,
        errors: {
          [scope === 'sound' ? 'fan_videos' : 'views']: 'Enter at least one non-negative integer metric.',
        },
        text: 'At least one stat value is required.',
      };
    }

    const snapRes = await deps.pool.query<{ id: string }>(
      `INSERT INTO post_stat_snapshots (
         post_id, official_sound_id, scope, captured_at,
         views, likes, comments, shares, saves, fan_videos,
         capture_method, evidence_uri, raw
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'manual', $11, $12::jsonb)
       RETURNING id`,
      [
        scope === 'post' ? postId : null,
        scope === 'sound' ? officialSoundId : null,
        scope,
        now.toISOString(),
        views,
        likes,
        comments,
        shares,
        saves,
        fanVideos,
        evidenceUri,
        JSON.stringify({
          entered_by: actor.actorId,
          callback_id: ctx.callbackId,
          supersedes_snapshot_id: meta.snapshotId ?? null,
        }),
      ],
    );
    const snapshotId = snapRes.rows[0]?.id ?? null;

    const targetId = scope === 'post' ? postId : officialSoundId;
    if (targetId) {
      await enqueueJob(deps.pool, {
        jobType: 'score_posts',
        payload:
          scope === 'post'
            ? { post_id: targetId, chain_nightly_rollup: false }
            : { official_sound_id: targetId, chain_nightly_rollup: false },
        idempotencyKey: `score_posts:manual:${snapshotId ?? `${targetId}:${now.getTime()}`}`,
        actorType: actor.actorType,
        actorId: actor.actorId,
      });
    }

    return {
      ok: true,
      text: `Saved manual ${scope} stats snapshot${snapshotId ? ` (\`${snapshotId.slice(0, 8)}\`)` : ''} and queued \`score_posts\`.`,
      data: { snapshotId, scope, postId, officialSoundId },
    };
  }

  return { ok: false, text: `Unhandled modal callback: ${ctx.callbackId}` };
}

function extractPostExternalId(url: string): string | null {
  const tiktokMatch = /\/video\/(\d+)/.exec(url);
  if (tiktokMatch) return tiktokMatch[1]!;
  const ytMatch = /(?:shorts\/|[?&]v=|youtu\.be\/)([A-Za-z0-9_-]{6,})/.exec(url);
  if (ytMatch) return ytMatch[1]!;
  const igMatch = /\/(?:reel|p)\/([A-Za-z0-9_-]+)/.exec(url);
  if (igMatch) return igMatch[1]!;
  return null;
}

// --- `file_shared` Thread Hydration Fallback & `#wfdj-ingest` Message Paste ---

export interface FileSharedInput {
  teamId: string | undefined;
  userId: string | undefined;
  channelId: string | undefined;
  threadTs: string | undefined;
  fileId: string;
  urlPrivate: string;
  filename: string;
  mimeType?: string;
  sizeBytes?: number;
}

export async function handleFileSharedEvent(
  input: FileSharedInput,
  deps: BotActionDeps,
): Promise<ActionResult> {
  const isStatsImage =
    input.channelId === deps.config.SLACK_CHANNEL_STATS ||
    (input.mimeType?.startsWith('image/') ?? false);

  const authzAction: AuthzAction = isStatsImage ? 'card:helper' : 'hydration:upload';
  const decision = await authorizeAndAudit(
    deps.pool,
    {
      teamId: input.teamId,
      userId: input.userId,
      channelId: input.channelId,
      action: authzAction,
      detail: { event: 'file_shared', file_id: input.fileId },
    },
    deps.config,
  );
  if (!decision.allowed) {
    return { ok: false, ephemeral: true, text: decision.message };
  }
  const actor = decision.actor;

  if (isStatsImage) {
    const enq = await enqueueJob(deps.pool, {
      jobType: 'ocr_stats',
      payload: {
        scope: input.channelId === deps.config.SLACK_CHANNEL_STATS ? 'sound' : 'post',
        slack_file_id: input.fileId,
        url_private: input.urlPrivate,
        filename: input.filename,
        mime_type: input.mimeType ?? 'image/png',
        channel_id: input.channelId,
        thread_ts: input.threadTs ?? null,
      },
      slackChannelId: input.channelId ?? null,
      slackMessageTs: input.threadTs ?? null,
      actorType: actor.actorType,
      actorId: actor.actorId,
    });
    return {
      ok: true,
      ephemeral: false,
      text: `Screenshot queued for OCR (job \`${enq.job.id.slice(0, 8)}\`).`,
      data: { jobId: enq.job.id },
    };
  }

  // Resolve target song from rubric card thread in `#wfdj-grades`, or create captured song in `#wfdj-ingest`.
  let songId: string | null = null;
  if (input.threadTs && input.channelId === deps.config.SLACK_CHANNEL_GRADES) {
    const rrRes = await deps.pool.query<{ song_id: string | null }>(
      `SELECT si.song_id
         FROM rubric_responses rr
         JOIN slack_ingest_items si ON si.id = rr.slack_ingest_item_id
        WHERE rr.slack_channel_id = $1 AND rr.slack_message_ts = $2
        ORDER BY rr.created_at DESC
        LIMIT 1`,
      [input.channelId, input.threadTs],
    );
    songId = rrRes.rows[0]?.song_id ?? null;
  }

  if (!songId && input.channelId === deps.config.SLACK_CHANNEL_INGEST) {
    songId = await withTransaction(deps.pool, async (client) => {
      const sRes = await client.query<{ id: string }>(
        `INSERT INTO songs (title, progression_status, hydration_status, last_source_kind)
         VALUES ($1, 'captured', 'metadata_only', 'slack_file')
         RETURNING id`,
        [input.filename.replace(/\.[^.]+$/, '')],
      );
      const sid = sRes.rows[0]!.id;
      await client.query(
        `INSERT INTO source_events (source_kind, actor_type, actor_id, song_id, payload)
         VALUES ('slack_file', $1, $2, $3, $4::jsonb)`,
        [actor.actorType, actor.actorId, sid, JSON.stringify({ file_id: input.fileId })],
      );
      await enqueueJob(client, {
        jobType: 'ingest_track',
        payload: { song_id: sid },
        idempotencyKey: `ingest:${sid}`,
        actorType: actor.actorType,
        actorId: actor.actorId,
      });
      return sid;
    });
  }

  if (!songId) {
    return {
      ok: false,
      ephemeral: true,
      text: 'Could not associate file upload with a song card thread.',
    };
  }

  const enq = await enqueueJob(deps.pool, {
    jobType: 'hydrate_track',
    payload: {
      song_id: songId,
      source: 'slack_file',
      slack_file_id: input.fileId,
      url_private: input.urlPrivate,
      filename: input.filename,
      channel_id: input.channelId,
      thread_ts: input.threadTs ?? null,
      uploaded_by: actor.actorId,
    },
    idempotencyKey: `hydrate:${songId}:slack:${input.fileId}`,
    slackChannelId: input.channelId ?? null,
    slackMessageTs: input.threadTs ?? null,
    actorType: actor.actorType,
    actorId: actor.actorId,
  });

  return {
    ok: true,
    ephemeral: false,
    text: `Lossless file received — hydration queued (job \`${enq.job.id.slice(0, 8)}\`).`,
    data: { songId, jobId: enq.job.id },
  };
}

/**
 * Handles URL pastes in `#wfdj-ingest` (§6.1 Path C).
 */
export async function handleIngestMessageEvent(
  input: {
    teamId: string | undefined;
    userId: string | undefined;
    channelId: string | undefined;
    text: string;
    ts: string;
  },
  deps: BotActionDeps,
): Promise<ActionResult | null> {
  if (input.channelId !== deps.config.SLACK_CHANNEL_INGEST) return null;
  const urlMatch = /https?:\/\/[^\s>|]+/i.exec(input.text);
  if (!urlMatch) return null;

  const decision = await authorizeAndAudit(
    deps.pool,
    {
      teamId: input.teamId,
      userId: input.userId,
      channelId: input.channelId,
      action: 'review:add',
      detail: { event: 'ingest_paste' },
    },
    deps.config,
  );
  if (!decision.allowed) {
    return { ok: false, ephemeral: true, text: decision.message };
  }

  let canon;
  try {
    canon = validateAndCanonicalizeTrackUrl(urlMatch[0]);
  } catch (err) {
    return {
      ok: false,
      ephemeral: true,
      text: err instanceof Error ? err.message : 'Unsupported track URL',
    };
  }

  const dupRes = await deps.pool.query<{ id: string }>(
    `SELECT id FROM songs WHERE source_url = $1 AND deleted_at IS NULL LIMIT 1`,
    [canon.canonicalUrl],
  );
  if (dupRes.rows[0]) {
    return { ok: true, ephemeral: true, text: `Duplicate URL — existing song \`${dupRes.rows[0].id}\`.` };
  }

  const created = await withTransaction(deps.pool, async (client) => {
    const sRes = await client.query<{ id: string }>(
      `INSERT INTO songs (
         external_platform, external_id, source_url,
         progression_status, hydration_status, last_source_kind
       )
       VALUES ($1, $2, $3, 'captured', 'metadata_only', 'slack_paste')
       RETURNING id`,
      [canon.platform, canon.externalId, canon.canonicalUrl],
    );
    const songId = sRes.rows[0]!.id;
    await client.query(
      `INSERT INTO source_events (source_kind, actor_type, actor_id, song_id, external_url, payload)
       VALUES ('slack_paste', $1, $2, $3, $4, $5::jsonb)`,
      [
        decision.actor.actorType,
        decision.actor.actorId,
        songId,
        canon.canonicalUrl,
        JSON.stringify({ slack_ts: input.ts }),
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
      slackChannelId: input.channelId,
      slackMessageTs: input.ts,
      actorType: decision.actor.actorType,
      actorId: decision.actor.actorId,
    });
    return { songId, jobId: enq.job.id };
  });

  return {
    ok: true,
    ephemeral: false,
    text: `Captured <${canon.canonicalUrl}|track> (\`${created.songId.slice(0, 8)}\`) — ingest queued.`,
    data: created,
  };
}

export const REGISTERED_ACTION_IDS = [
  'rubric_open_grade',
  'rubric_open_highlight',
  'hydration_get_upload_link',
  'hydration_uploaded_r2',
  'broll_uploaded',
  'hydration_select_master_source',
  'hydration_retry',
  'hydration_duration_override',
  'song_set_key_open',
  'make_override_answerability',
  'make_override_jev_degraded',
  'make_cancel_plan',
  'publish_gate_override_open',
  'generation_refresh_links',
  'post_mark_posted_open',
  'stats_add_screenshot',
  'stats_enter_manual_open',
  'stats_edit_ocr_open',
  'post_report_mute_removal',
  'post_confirm_human_deleted',
  'reconcile_link_generation',
  'lesson_approve',
  'lesson_reject',
  'lesson_retire',
  'tool_gate_approve',
  'tool_gate_deny',
  'asset_commercial_clear_open',
  'gpu_extend_session',
  'gpu_stop_confirm_yes',
  'gpu_stop_confirm_no',
  'pop_start_gear2_sprint',
  'pop_dismiss',
] as const;

export const REGISTERED_VIEW_CALLBACKS = [
  'rubric_grade_submit',
  'rubric_highlight_submit',
  'song_set_key_submit',
  'publish_gate_override_submit',
  'post_mark_posted_submit',
  'asset_commercial_clear_submit',
  'stats_enter_manual_submit',
  'stats_edit_ocr_submit',
] as const;

/**
 * Registers all interactive buttons, selects, modal submissions, `file_shared`,
 * and `#wfdj-ingest` message handlers on a Bolt `App`.
 */
export function registerBotActions(app: App, deps: BotActionDeps): void {
  for (const actionId of REGISTERED_ACTION_IDS) {
    app.action(actionId, async ({ ack, body, action, client }) => {
      await timedAck(() => ack(), deps.ackBuffer);
      const b = body as unknown as {
        team?: { id?: string };
        user?: { id?: string };
        channel?: { id?: string };
        message?: { ts?: string; thread_ts?: string };
        trigger_id?: string;
      };
      const act = action as unknown as {
        value?: string;
        selected_option?: { value?: string };
      };
      const value = act.selected_option?.value ?? act.value ?? '{}';
      const channelId = b.channel?.id;
      const userId = b.user?.id;

      try {
        const res = await handleButtonAction(
          {
            actionId,
            value,
            teamId: b.team?.id,
            userId,
            channelId,
            messageTs: b.message?.ts,
            threadTs: b.message?.thread_ts,
            triggerId: b.trigger_id,
          },
          { ...deps, slack: deps.slack ?? (client as unknown as ActionSlackClient) },
        );

        if (channelId && userId && res.ephemeral && !res.data?.view) {
          await client.chat.postEphemeral({
            channel: channelId,
            user: userId,
            text: res.text,
            ...(res.blocks ? { blocks: res.blocks as never } : {}),
          });
        } else if (channelId && !res.ephemeral) {
          await client.chat.postMessage({
            channel: channelId,
            thread_ts: b.message?.thread_ts ?? b.message?.ts,
            text: res.text,
            ...(res.blocks ? { blocks: res.blocks as never } : {}),
          });
        }
      } catch (err) {
        deps.logger.error('bot_action_error', { actionId, userId, channelId, err });
      }
    });
  }

  for (const callbackId of REGISTERED_VIEW_CALLBACKS) {
    app.view(callbackId, async ({ ack, body, view, client }) => {
      const b = body as unknown as {
        team?: { id?: string };
        user?: { id?: string };
      };
      try {
        const res = await handleModalSubmission(
          {
            callbackId,
            teamId: b.team?.id,
            userId: b.user?.id,
            privateMetadata: view.private_metadata ?? '{}',
            values: (view.state?.values ?? {}) as unknown as ModalValues,
          },
          { ...deps, slack: deps.slack ?? (client as unknown as ActionSlackClient) },
        );

        if (!res.ok && res.errors) {
          await timedAck(
            () => ack({ response_action: 'errors', errors: res.errors! }),
            deps.ackBuffer,
          );
          return;
        }
        await timedAck(() => ack(), deps.ackBuffer);
      } catch (err) {
        deps.logger.error('bot_modal_error', { callbackId, err });
        await timedAck(() => ack(), deps.ackBuffer);
      }
    });
  }

  // `file_shared` event for Slack thread hydration fallback & stats screenshots
  app.event('file_shared', async ({ event, body, client }) => {
    const channelId = event.channel_id;
    if (!isAllowedChannel(channelId, deps.config)) return;
    const slackClient = deps.slack ?? (client as unknown as ActionSlackClient);
    const info = await slackClient.files?.info({ file: event.file_id });
    const f = info?.file;
    if (!f?.url_private) return;

    const shareEntry =
      f.shares?.public?.[channelId]?.[0] ?? f.shares?.private?.[channelId]?.[0];
    const res = await handleFileSharedEvent(
      {
        teamId: body.team_id,
        userId: event.user_id,
        channelId,
        threadTs: shareEntry?.thread_ts ?? shareEntry?.ts,
        fileId: event.file_id,
        urlPrivate: f.url_private,
        filename: f.name ?? 'upload.wav',
        mimeType: f.mimetype,
        sizeBytes: f.size,
      },
      { ...deps, slack: slackClient },
    );

    if (channelId) {
      if (res.ephemeral && event.user_id) {
        await client.chat.postEphemeral({
          channel: channelId,
          user: event.user_id,
          text: res.text,
        });
      } else if (!res.ephemeral) {
        await client.chat.postMessage({
          channel: channelId,
          thread_ts: shareEntry?.thread_ts ?? shareEntry?.ts,
          text: res.text,
        });
      }
    }
  });

  // `#wfdj-ingest` URL paste capture
  app.message(async ({ message, body, client }) => {
    const msg = message as unknown as {
      subtype?: string;
      channel?: string;
      user?: string;
      text?: string;
      ts?: string;
    };
    if (msg.subtype || !msg.text || !msg.channel || !msg.ts) return;
    if (msg.channel !== deps.config.SLACK_CHANNEL_INGEST) return;

    const res = await handleIngestMessageEvent(
      {
        teamId: body.team_id,
        userId: msg.user,
        channelId: msg.channel,
        text: msg.text,
        ts: msg.ts,
      },
      { ...deps, slack: deps.slack ?? (client as unknown as ActionSlackClient) },
    );
    if (!res) return;
    if (res.ephemeral && msg.user) {
      await client.chat.postEphemeral({
        channel: msg.channel,
        user: msg.user,
        text: res.text,
      });
    } else if (!res.ephemeral) {
      await client.chat.postMessage({
        channel: msg.channel,
        thread_ts: msg.ts,
        text: res.text,
      });
    }
  });
}
