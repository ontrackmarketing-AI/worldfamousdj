/**
 * Slack bot skeleton — ingest → rubric → grades → Neon.
 * Run: npm run dev:bot
 *
 * TODO: enable Socket Mode once SLACK_* tokens exist; persist via db/client.
 */
import { App } from '@slack/bolt';
import { config, actorTypeForSlackUser } from '../config.js';
import { formatRubricPrompt, rubricSchema } from './rubric.js';

const canStart = Boolean(
  config.SLACK_BOT_TOKEN && config.SLACK_APP_TOKEN && config.SLACK_SIGNING_SECRET,
);

if (!canStart) {
  console.error(
    '[slack] Missing SLACK_BOT_TOKEN / SLACK_APP_TOKEN / SLACK_SIGNING_SECRET — copy .env.example and create a Slack app.',
  );
  console.error('[slack] Stub mode: handlers defined but app will not start.');
}

/** Shared handler logic testable without live Slack. */
export async function handleIngestMessage(input: {
  teamId: string;
  channelId: string;
  messageTs: string;
  userId?: string;
  text?: string;
  hasFile: boolean;
}): Promise<{ ingestItemId: string; rubricText: string }> {
  // TODO: INSERT slack_messages + slack_ingest_items; download file/url to media/
  const ingestItemId = `pending-${input.messageTs}`;
  const actor = actorTypeForSlackUser(input.userId);
  console.log('[ingest]', { actor, ...input, ingestItemId });
  return {
    ingestItemId,
    rubricText: formatRubricPrompt({ ingestItemId, title: input.text }),
  };
}

export async function handleRubricGrade(input: {
  userId: string;
  payload: unknown;
}): Promise<{ ok: boolean; actor: string }> {
  const actor = actorTypeForSlackUser(input.userId);
  const parsed = rubricSchema.safeParse(input.payload);
  if (!parsed.success) {
    return { ok: false, actor };
  }
  // TODO: INSERT rubric_grades + feedback_events (append-only); enqueue generate on accept
  console.log('[grade]', { actor, grade: parsed.data });
  return { ok: true, actor };
}

if (canStart) {
  const app = new App({
    token: config.SLACK_BOT_TOKEN,
    appToken: config.SLACK_APP_TOKEN,
    signingSecret: config.SLACK_SIGNING_SECRET,
    socketMode: true,
  });

  app.message(async ({ message, say }) => {
    if (message.subtype === 'bot_message' || !('user' in message)) return;
    const channel = 'channel' in message ? message.channel : undefined;
    if (config.SLACK_CHANNEL_INGEST && channel !== config.SLACK_CHANNEL_INGEST) {
      return;
    }
    const hasFile = 'files' in message && Array.isArray(message.files) && message.files.length > 0;
    const teamId =
      'team' in message && typeof message.team === 'string'
        ? message.team
        : 'unknown';
    const result = await handleIngestMessage({
      teamId,
      channelId: channel ?? 'unknown',
      messageTs: message.ts ?? String(Date.now()),
      userId: message.user,
      text: 'text' in message ? message.text : undefined,
      hasFile,
    });
    await say({
      text: result.rubricText,
      thread_ts: message.ts,
    });
  });

  // Placeholder command — wire Block Kit modal in a follow-up
  app.command('/wfdj-grade', async ({ command, ack, respond }) => {
    await ack();
    await respond({
      text: `TODO: open rubric modal. Actor would be *${actorTypeForSlackUser(command.user_id)}*.`,
      response_type: 'ephemeral',
    });
  });

  const port = Number(process.env.PORT ?? 3000);
  await app.start(port);
  console.log(`[slack] World Famous DJ bot running on :${port}`);
} else {
  console.log('[slack] Env incomplete — export handlers only (see handleIngestMessage / handleRubricGrade).');
}
