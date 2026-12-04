/**
 * `wfdj-bot` Slack Socket Mode entrypoint (WFDJ-PRD.md §10.2, §10.7).
 *
 * - Compiles to `dist/bot/main.js`
 * - Strict Socket Mode ONLY — NEVER binds an HTTP `PORT`!
 * - Loads config via `loadBotConfig()` (fails fatally on missing prod vars)
 * - Upserts `service_heartbeats` every 30 s with `{ socket, ack_p99_1h_ms }`
 * - Clean `SIGTERM` / `SIGINT` graceful stop
 * - `WFDJ_STUB=1` safe offline mode (zero Slack socket / Neon network calls)
 */

import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import bolt from '@slack/bolt';
import {
  closePool,
  createDbPool,
  createLogger,
  createMediaStore,
  loadBotConfig,
  upsertServiceHeartbeat,
  type BotConfig,
  type MediaStore,
} from '../shared/index.js';
import { registerBotActions, type ActionSlackClient } from './actions.js';
import {
  AckLatencyRingBuffer,
  CardUpdater,
  type SlackChatUpdateClient,
} from './card-updater.js';
import { registerBotCommands, type CommandSlackClient } from './commands.js';

const { App, SocketModeReceiver } = bolt;

export type BotSocketState = 'connecting' | 'connected' | 'reconnecting' | 'disconnected' | 'stub';

export interface BotRuntimeHandle {
  config: BotConfig;
  getSocketState: () => BotSocketState;
  getAckP99Ms: () => number | null;
  stop: () => Promise<void>;
}

const HEARTBEAT_INTERVAL_MS = 30_000;

function maybeCreateBotMediaStore(cfg: BotConfig, env: NodeJS.ProcessEnv): MediaStore | undefined {
  if (cfg.WFDJ_STUB) {
    return createMediaStore({ WFDJ_STUB: true });
  }
  if (env.R2_ACCOUNT_ID && env.R2_ACCESS_KEY_ID && env.R2_SECRET_ACCESS_KEY) {
    return createMediaStore({
      R2_ACCOUNT_ID: env.R2_ACCOUNT_ID,
      R2_ACCESS_KEY_ID: env.R2_ACCESS_KEY_ID,
      R2_SECRET_ACCESS_KEY: env.R2_SECRET_ACCESS_KEY,
    });
  }
  return undefined;
}

/**
 * Boots `wfdj-bot` in Socket Mode (no HTTP port) and starts its 30 s heartbeat loop.
 */
export async function startBot(env: NodeJS.ProcessEnv = process.env): Promise<BotRuntimeHandle> {
  const config = loadBotConfig(env);
  const logger = createLogger('wfdj-bot', {
    level: config.LOG_LEVEL,
    redactValues: [config.SLACK_BOT_TOKEN, config.SLACK_APP_TOKEN, config.DATABASE_URL],
  });

  const pool = createDbPool(config.DATABASE_URL, logger, {
    applicationName: 'wfdj-bot',
    stub: config.WFDJ_STUB,
  });

  const ackBuffer = new AckLatencyRingBuffer();
  let socketState: BotSocketState = config.WFDJ_STUB ? 'stub' : 'connecting';
  let stopped = false;

  let app: InstanceType<typeof App> | null = null;
  let cardUpdater: CardUpdater | null = null;

  if (!config.WFDJ_STUB) {
    const receiver = new SocketModeReceiver({ appToken: config.SLACK_APP_TOKEN });
    receiver.client.on('connected', () => { socketState = 'connected'; });
    receiver.client.on('reconnecting', () => { socketState = 'reconnecting'; });
    receiver.client.on('disconnected', () => { socketState = 'disconnected'; });
    app = new App({
      token: config.SLACK_BOT_TOKEN,
      receiver,
      socketMode: true,
    });

    cardUpdater = new CardUpdater(app.client as unknown as SlackChatUpdateClient, {
      minIntervalMs: 3_000,
      logger,
    });

    const mediaStore = maybeCreateBotMediaStore(config, env);

    registerBotCommands(app, {
      pool,
      config,
      logger,
      slack: app.client as unknown as CommandSlackClient,
      ackBuffer,
      oauthEncryptionKey: env.WFDJ_OAUTH_CALLBACK_ENABLED === '1' ? env.WFDJ_TOKEN_ENC_KEY : undefined,
      soundCloudOAuthConfig: {
        clientId: env.SOUNDCLOUD_CLIENT_ID,
        redirectUri: env.SOUNDCLOUD_REDIRECT_URI,
      },
      tiktokOAuthConfig: {
        clientKey: env.TIKTOK_CLIENT_KEY,
        redirectUri: env.TIKTOK_REDIRECT_URI,
      },
    });

    registerBotActions(app, {
      pool,
      config,
      logger,
      slack: app.client as unknown as ActionSlackClient,
      cardUpdater,
      mediaStore,
      r2BucketMedia: env.R2_BUCKET_MEDIA ?? 'wfdj-media',
      ackBuffer,
    });
  } else {
    // Offline stub mode: instantiate stub mediaStore/cardUpdater with zero network I/O.
    void maybeCreateBotMediaStore(config, env);
    cardUpdater = new CardUpdater(
      {
        chat: {
          update: async () => undefined,
        },
      },
      { minIntervalMs: 3_000, logger },
    );
  }

  const emitHeartbeat = async (): Promise<void> => {
    try {
      await upsertServiceHeartbeat(pool, 'wfdj-bot', {
        socket: socketState,
        ack_p99_1h_ms: ackBuffer.getP99Ms(),
        pid: process.pid,
      });
    } catch (err) {
      logger.warn('bot_heartbeat_failed', { err });
    }
  };

  if (app && !config.WFDJ_STUB) {
    // Strictly Socket Mode: call `app.start()` with ZERO port argument (§10.7).
    await app.start();
    logger.info('wfdj_bot_started', { mode: 'socket_mode', teamId: config.SLACK_TEAM_ID });
  } else {
    logger.info('wfdj_bot_started_stub', { mode: 'stub', teamId: config.SLACK_TEAM_ID });
  }

  await emitHeartbeat();
  const heartbeatTimer = setInterval(() => {
    void emitHeartbeat();
  }, HEARTBEAT_INTERVAL_MS);
  if (typeof heartbeatTimer.unref === 'function') {
    heartbeatTimer.unref();
  }

  const stop = async (): Promise<void> => {
    if (stopped) return;
    stopped = true;
    clearInterval(heartbeatTimer);
    socketState = 'disconnected';
    cardUpdater?.close();
    if (app && !config.WFDJ_STUB) {
      try {
        await app.stop();
      } catch (err) {
        logger.warn('wfdj_bot_stop_error', { err });
      }
    }
    await closePool(pool, logger);
    logger.info('wfdj_bot_stopped');
  };

  return {
    config,
    getSocketState: () => socketState,
    getAckP99Ms: () => ackBuffer.getP99Ms(),
    stop,
  };
}

// Direct process entrypoint (`node dist/bot/main.js` — resolves /opt/wfdj/app symlinks)
function canonicalPath(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
}

const isDirectRun =
  process.argv[1] !== undefined &&
  canonicalPath(process.argv[1]) === canonicalPath(fileURLToPath(import.meta.url));

if (isDirectRun) {
  startBot()
    .then((handle) => {
      const shutdown = (signal: string) => {
        void handle.stop().finally(() => {
          process.exit(0);
        });
        void signal;
      };
      process.on('SIGTERM', () => shutdown('SIGTERM'));
      process.on('SIGINT', () => shutdown('SIGINT'));
    })
    .catch((err) => {
      process.stderr.write(
        `${JSON.stringify({ ts: new Date().toISOString(), level: 'error', service: 'wfdj-bot', msg: 'fatal_startup_error', err: err instanceof Error ? err.message : String(err) })}\n`,
      );
      process.exit(1);
    });
}
