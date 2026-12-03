/**
 * `wfdj-worker` service entrypoint (WFDJ-PRD.md §10.2, §10.3, Amendment #10).
 *
 * Compiles to `dist/worker/main.js`.
 * Wires ALL 19 `run_on='ttt-ci'` job handlers across Waves 3, 4, 6, 7, and 8
 * (10 interactive + 9 batch), wires Jev J8 into the independent 1 s tool-gate loop,
 * supports `--once` CLI smoke runs, 30 s `service_heartbeats`, and 50 s SIGTERM drain.
 */

import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type pg from 'pg';
import {
  closePool,
  createDbPool,
  createLogger,
  createMediaStore,
  loadWorkerConfig,
  upsertServiceHeartbeat,
  type Logger,
  type MediaStore,
  type WorkerConfig,
} from '../shared/index.js';
import { createEmbedEntityHandler } from '../rag/embed.js';
import { createExportDatasetHandler } from '../learning/export-dataset.js';
import {
  createLessonSynthesisHandler,
  createOpsLlmClient,
  type OpsLlmClient,
} from '../learning/lesson-synthesis.js';
import {
  createMonthlyHygieneHandler,
  createNightlyRollupHandler,
} from '../learning/rollup-and-hygiene.js';
import { createScorePostsHandler, type SlackPoster } from '../learning/score-posts.js';
import { createGeminiClient, type GeminiClient } from './clients/gemini.js';
import {
  createJevClient,
  createJevToolGateEvaluator,
  type JevClient,
} from './clients/jev.js';
import {
  HttpRunPodClient,
  StubRunPodClient,
  StubTailscaleOAuthClient,
  TailscaleOAuthClient,
  type RunPodClient,
  type TailscaleAuthKeyMinter,
} from './clients/runpod.js';
import {
  HttpSoundCloudClient,
  StubSoundCloudClient,
  type SoundCloudClient,
} from './clients/soundcloud.js';
import {
  StubTikTokDisplayClient,
  createTikTokDisplayClient,
  type TikTokDisplayClient,
} from './clients/tiktok.js';
import { assertDirectOAuthDatabaseUrl } from './clients/oauth-refresh.js';
import { createGpuStartHandler } from './gpu-session.js';
import { DeconstructTransferLoop } from './deconstruct-transfer.js';
import { createBackupDumpHandler } from './handlers/backup-and-rotation.js';
import { createCachePruneHandler } from './handlers/cache-prune.js';
import {
  createMakePlanHandler,
  type UpdateMakeCardFn,
} from './handlers/make-plan.js';
import {
  createPackagingHandlers,
  type PackagingSlackClient,
} from './handlers/packaging.js';
import {
  createProgressionHandlers,
  type WorkerJobHandler,
} from './handlers/progression.js';
import {
  LaneBoundedWorker,
  type JobContext,
  type JobHandler,
  type JobHandlerRegistry,
} from './registry.js';
import {
  ToolGateLoop,
  type EvaluateToolGateFn,
  type PostToolGateApprovalCardFn,
} from './tool-gate-loop.js';

export interface WorkerSlackClient extends PackagingSlackClient, SlackPoster {
  updateCard: UpdateMakeCardFn;
}

export interface WorkerRuntimeDeps {
  cfg: WorkerConfig;
  logger: Logger;
  pool: pg.Pool;
  oauthPool?: pg.Pool;
  mediaStore: MediaStore;
  runpod: RunPodClient;
  tailscale: TailscaleAuthKeyMinter;
  gemini: GeminiClient;
  jev: JevClient;
  soundCloud: SoundCloudClient;
  tiktok: TikTokDisplayClient;
  opsLlm: OpsLlmClient;
  slack: WorkerSlackClient;
}

export interface WorkerRuntimeOverrides {
  extraHandlers?: JobHandlerRegistry;
  evaluateToolGate?: EvaluateToolGateFn;
  postToolGateCard?: PostToolGateApprovalCardFn;
  pool?: pg.Pool;
  mediaStore?: MediaStore;
  runpod?: RunPodClient;
  tailscale?: TailscaleAuthKeyMinter;
  gemini?: GeminiClient;
  jev?: JevClient;
  soundCloud?: SoundCloudClient;
  tiktok?: TikTokDisplayClient;
  opsLlm?: OpsLlmClient;
  slack?: WorkerSlackClient;
  logger?: Logger;
}

export interface WorkerRuntime {
  deps: WorkerRuntimeDeps;
  handlers: JobHandlerRegistry;
  worker: LaneBoundedWorker;
  toolGateLoop: ToolGateLoop;
  start(): void;
  runOnce(): Promise<number>;
  stop(): Promise<void>;
}

/**
 * Adapts a Wave 3 `WorkerJobHandler` (expecting `pg.Pool`) into a lane-bounded `JobHandler`.
 */
function adaptWorkerJobHandler(pool: pg.Pool, handler: WorkerJobHandler): JobHandler {
  return (ctx: JobContext) =>
    handler({
      job: ctx.job,
      pool,
      logger: ctx.logger,
      signal: ctx.signal,
      progress: ctx.progress,
    });
}

/**
 * Creates a lightweight Slack Web API client for worker handlers (stubbed when `WFDJ_STUB=1`).
 */
export function createWorkerSlackClient(
  cfg: Pick<WorkerConfig, 'SLACK_BOT_TOKEN' | 'WFDJ_STUB'>,
  logger: Logger,
  fetchImpl: typeof fetch = globalThis.fetch,
): WorkerSlackClient {
  let stubSeq = 0;

  if (cfg.WFDJ_STUB) {
    return {
      chat: {
        async postEphemeral(args) { logger.debug('slack_stub_ephemeral', {channel:args.channel, user:args.user}); return {}; },
        async postMessage(args) {
          stubSeq += 1;
          logger.debug('slack_stub_post_message', { channel: args.channel, text: args.text.slice(0, 120) });
          return { ts: `1700000000.${String(stubSeq).padStart(6, '0')}`, channel: args.channel };
        },
        async update(args) {
          logger.debug('slack_stub_chat_update', { channel: args.channel, ts: args.ts });
          return { ts: args.ts, channel: args.channel };
        },
      },
      files: {
        async getUploadURLExternal(args) {
          stubSeq += 1;
          return {
            ok: true,
            upload_url: `https://files.slack.stub/upload/${stubSeq}/${encodeURIComponent(args.filename)}`,
            file_id: `F_STUB_${stubSeq}`,
          };
        },
        async completeUploadExternal() {
          return { ok: true };
        },
      },
      async postMessage(params) {
        stubSeq += 1;
        logger.debug('slack_stub_poster', { channel: params.channel, text: params.text.slice(0, 120) });
        return { ts: `1700000000.${String(stubSeq).padStart(6, '0')}` };
      },
      async updateCard(args) {
        logger.debug('slack_stub_update_card', {
          channelId: args.channelId,
          messageTs: args.messageTs ?? null,
        });
      },
    };
  }

  const callSlackApi = async <T extends Record<string, unknown>>(
    method: string,
    body: Record<string, unknown>,
  ): Promise<T> => {
    const resp = await fetchImpl(`https://slack.com/api/${method}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cfg.SLACK_BOT_TOKEN}`,
        'Content-Type': 'application/json; charset=utf-8',
      },
      body: JSON.stringify(body),
    });
    if (!resp.ok) {
      throw new Error(`Slack ${method} HTTP ${resp.status}`);
    }
    const json = (await resp.json()) as T & { ok?: boolean; error?: string };
    if (!json.ok) {
      throw new Error(`Slack ${method} failed: ${json.error ?? 'unknown_error'}`);
    }
    return json;
  };

  const postMessageRaw = async (args: {
    channel: string;
    text: string;
    thread_ts?: string;
    blocks?: unknown[];
  }): Promise<{ ts?: string; channel?: string }> => {
    const res = await callSlackApi<{ ts?: string; channel?: string }>('chat.postMessage', {
      channel: args.channel,
      text: args.text,
      ...(args.thread_ts ? { thread_ts: args.thread_ts } : {}),
      ...(args.blocks ? { blocks: args.blocks } : {}),
    });
    return { ts: res.ts, channel: res.channel };
  };

  const updateRaw = async (args: {
    channel: string;
    ts: string;
    text: string;
    blocks?: unknown[];
  }): Promise<{ ts?: string; channel?: string }> => {
    const res = await callSlackApi<{ ts?: string; channel?: string }>('chat.update', {
      channel: args.channel,
      ts: args.ts,
      text: args.text,
      ...(args.blocks ? { blocks: args.blocks } : {}),
    });
    return { ts: res.ts, channel: res.channel };
  };

  return {
    chat: {
      async postEphemeral(args) { await callSlackApi('chat.postEphemeral', args); },
      postMessage: postMessageRaw,
      update: updateRaw,
    },
    files: {
      async getUploadURLExternal(args) {
        const form = new URLSearchParams({
          filename: args.filename,
          length: String(args.length),
        });
        const resp = await fetchImpl('https://slack.com/api/files.getUploadURLExternal', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${cfg.SLACK_BOT_TOKEN}`,
            'Content-Type': 'application/x-www-form-urlencoded; charset=utf-8',
          },
          body: form.toString(),
        });
        if (!resp.ok) {
          throw new Error(`Slack files.getUploadURLExternal HTTP ${resp.status}`);
        }
        const json = (await resp.json()) as {
          ok?: boolean;
          upload_url?: string;
          file_id?: string;
          error?: string;
        };
        if (!json.ok || !json.upload_url || !json.file_id) {
          throw new Error(`Slack files.getUploadURLExternal failed: ${json.error ?? 'unknown_error'}`);
        }
        return { ok: true, upload_url: json.upload_url, file_id: json.file_id };
      },
      async completeUploadExternal(args) {
        await callSlackApi('files.completeUploadExternal', {
          files: args.files,
          channel_id: args.channel_id,
          ...(args.thread_ts ? { thread_ts: args.thread_ts } : {}),
          ...(args.initial_comment ? { initial_comment: args.initial_comment } : {}),
        });
        return { ok: true };
      },
    },
    async postMessage(params) {
      const res = await postMessageRaw({
        channel: params.channel,
        text: params.text,
        thread_ts: params.threadTs,
        blocks: params.blocks,
      });
      return { ts: res.ts };
    },
    async updateCard(args) {
      if (args.messageTs) {
        await updateRaw({
          channel: args.channelId,
          ts: args.messageTs,
          text: args.text,
          blocks: args.blocks,
        });
      } else {
        await postMessageRaw({
          channel: args.channelId,
          text: args.text,
          blocks: args.blocks,
        });
      }
    },
  };
}

/**
 * Builds the complete 19-handler `ttt-ci` worker registry covering 100% of
 * `INTERACTIVE_JOB_TYPES` (10) + `BATCH_JOB_TYPES` (9):
 * - Wave 3: `sc_poll`, `ingest_track`, `hydrate_track`, `token_refresh`, `embed_entity`
 * - Wave 4: `gpu_start`, `cache_prune`
 * - Wave 6: `make_plan`
 * - Wave 7: `video_prep`, `deliver_generation`, `sound_status_check`, `stats_pull`, `ocr_stats`
 * - Wave 8: `score_posts`, `nightly_rollup`, `monthly_hygiene`, `lesson_synthesis`, `export_dataset`, `backup_dump`
 */
export function buildWorkerHandlerRegistry(
  deps: WorkerRuntimeDeps,
  extraHandlers: JobHandlerRegistry = {},
): JobHandlerRegistry {
  const progression = createProgressionHandlers({
    config: deps.cfg,
    mediaStore: deps.mediaStore,
    soundCloud: deps.soundCloud,
    oauthPool: deps.oauthPool,
    soundCloudDisabled: !deps.cfg.WFDJ_STUB && !(deps.cfg.SOUNDCLOUD_CLIENT_ID && deps.cfg.SOUNDCLOUD_CLIENT_SECRET),
    slack: deps.slack,
  });

  const embedEntity = createEmbedEntityHandler({
    gemini: deps.gemini,
    mediaStore: deps.mediaStore,
  });

  const packaging = createPackagingHandlers({
    pool: deps.pool,
    mediaStore: deps.mediaStore,
    gemini: deps.gemini,
    tiktok: deps.tiktok,
    oauthPool: deps.oauthPool,
    tiktokDisabled: !deps.cfg.WFDJ_STUB && !(deps.cfg.TIKTOK_CLIENT_KEY && deps.cfg.TIKTOK_CLIENT_SECRET),
    slack: deps.slack,
    cfg: deps.cfg,
    logger: deps.logger,
  });

  return {
    // Wave 3 (Progression & Hybrid RAG Indexing)
    sc_poll: adaptWorkerJobHandler(deps.pool, progression.sc_poll),
    ingest_track: adaptWorkerJobHandler(deps.pool, progression.ingest_track),
    hydrate_track: adaptWorkerJobHandler(deps.pool, progression.hydrate_track),
    token_refresh: adaptWorkerJobHandler(deps.pool, progression.token_refresh),
    embed_entity: adaptWorkerJobHandler(deps.pool, embedEntity),

    // Wave 4 (GPU Lifecycle & Cache Hygiene)
    gpu_start: createGpuStartHandler({
      pool: deps.pool,
      runpod: deps.runpod,
      tailscale: deps.tailscale,
      cfg: deps.cfg,
      logger: deps.logger,
    }),
    cache_prune: createCachePruneHandler({
      pool: deps.pool,
      mediaStore: deps.mediaStore,
      cfg: deps.cfg,
      logger: deps.logger,
    }),

    // Wave 6 (RAG + Jev Planning)
    make_plan: createMakePlanHandler({
      pool: deps.pool,
      cfg: deps.cfg,
      logger: deps.logger,
      gemini: deps.gemini,
      jev: deps.jev,
      mediaStore: deps.mediaStore,
      runpod: deps.runpod,
      tailscale: deps.tailscale,
      updateCard: deps.slack.updateCard,
    }),

    // Wave 7 (Packaging, Publish Gate, TikTok Stats & OCR)
    video_prep: packaging.video_prep,
    deliver_generation: packaging.deliver_generation,
    sound_status_check: packaging.sound_status_check,
    stats_pull: packaging.stats_pull,
    ocr_stats: packaging.ocr_stats,

    // Wave 8 (Learning Loop, Proof Law, Exports & Backups)
    score_posts: createScorePostsHandler({
      pool: deps.pool,
      logger: deps.logger,
      slack: deps.slack,
      channels: {
        stats: deps.cfg.SLACK_CHANNEL_STATS,
        brain: deps.cfg.SLACK_CHANNEL_BRAIN,
        ops: deps.cfg.SLACK_CHANNEL_OPS,
      },
    }),
    nightly_rollup: createNightlyRollupHandler({
      pool: deps.pool,
      logger: deps.logger,
      timeZone: deps.cfg.TZ,
    }),
    monthly_hygiene: createMonthlyHygieneHandler({
      pool: deps.pool,
      logger: deps.logger,
    }),
    lesson_synthesis: createLessonSynthesisHandler({
      pool: deps.pool,
      llmClient: deps.opsLlm,
      logger: deps.logger,
      slack: deps.slack,
      brainChannel: deps.cfg.SLACK_CHANNEL_BRAIN,
      lessonModel: deps.cfg.LESSON_MODEL,
      soundBufferMin: deps.cfg.SOUND_BUFFER_MIN,
    }),
    export_dataset: createExportDatasetHandler({
      pool: deps.pool,
      mediaStore: deps.mediaStore,
      logger: deps.logger,
      privateBucket: deps.cfg.R2_BUCKET_PRIVATE,
    }),
    backup_dump: createBackupDumpHandler({
      pool: deps.pool,
      mediaStore: deps.mediaStore,
      cfg: deps.cfg,
      logger: deps.logger,
    }),

    ...extraHandlers,
  };
}

/** Disabled integrations must never fabricate provider responses in production. */
function disabledProvider<T extends object>(name: string): T {
  return new Proxy({} as T, {
    get() { return () => { throw new Error(`${name} integration is disabled`); }; },
  });
}

export function createWorkerRuntime(
  cfg: WorkerConfig,
  overrides: WorkerRuntimeOverrides = {},
): WorkerRuntime {
  const logger =
    overrides.logger ??
    createLogger('wfdj-worker', {
      level: cfg.LOG_LEVEL,
      redactValues: [
        cfg.DATABASE_URL,
        cfg.DATABASE_URL_APP_DIRECT,
        cfg.DATABASE_URL_MUSIC,
        cfg.SLACK_BOT_TOKEN,
        cfg.RUNPOD_API_KEY,
        ...(cfg.GEMINI_API_KEY ? [cfg.GEMINI_API_KEY] : []),
        ...(cfg.VERTEX_SA_JSON_B64 ? [cfg.VERTEX_SA_JSON_B64] : []),
        cfg.NEON_AI_GATEWAY_TOKEN,
        cfg.WFDJ_TOKEN_ENC_KEY,
        ...(cfg.WFDJ_TOKEN_ENC_KEY_PREV ? [cfg.WFDJ_TOKEN_ENC_KEY_PREV] : []),
        ...(cfg.R2_SECRET_ACCESS_KEY ? [cfg.R2_SECRET_ACCESS_KEY] : []),
        ...(cfg.TAILSCALE_OAUTH_CLIENT_SECRET ? [cfg.TAILSCALE_OAUTH_CLIENT_SECRET] : []),
        ...(cfg.SOUNDCLOUD_CLIENT_SECRET ? [cfg.SOUNDCLOUD_CLIENT_SECRET] : []),
        ...(cfg.TIKTOK_CLIENT_SECRET ? [cfg.TIKTOK_CLIENT_SECRET] : []),
        ...(cfg.ANTHROPIC_API_KEY ? [cfg.ANTHROPIC_API_KEY] : []),
      ],
    });

  const pool =
    overrides.pool ??
    createDbPool(cfg.DATABASE_URL, logger, {
      applicationName: `wfdj-worker:${cfg.WORKER_ID}`,
      stub: cfg.WFDJ_STUB,
    });

  if (!cfg.WFDJ_STUB && !overrides.pool) assertDirectOAuthDatabaseUrl(cfg.DATABASE_URL_APP_DIRECT);
  const oauthPool = overrides.pool ?? createDbPool(cfg.DATABASE_URL_APP_DIRECT, logger, { applicationName: `wfdj-worker-oauth:${cfg.WORKER_ID}`, stub: cfg.WFDJ_STUB });

  const mediaStore = overrides.mediaStore ?? createMediaStore(cfg);

  const runpod: RunPodClient =
    overrides.runpod ??
    (cfg.WFDJ_STUB
      ? new StubRunPodClient()
      : new HttpRunPodClient({
          apiKey: cfg.RUNPOD_API_KEY,
          apiBase: cfg.RUNPOD_API_BASE,
          logger,
        }));

  const tailscale: TailscaleAuthKeyMinter =
    overrides.tailscale ??
    (!cfg.WFDJ_STUB && cfg.TAILSCALE_OAUTH_CLIENT_ID && cfg.TAILSCALE_OAUTH_CLIENT_SECRET
      ? new TailscaleOAuthClient({
          clientId: cfg.TAILSCALE_OAUTH_CLIENT_ID,
          clientSecret: cfg.TAILSCALE_OAUTH_CLIENT_SECRET,
        })
      : new StubTailscaleOAuthClient());

  const gemini: GeminiClient = overrides.gemini ?? createGeminiClient(cfg);

  const jev: JevClient =
    overrides.jev ??
    createJevClient({
      WFDJ_STUB: cfg.WFDJ_STUB,
      JEV_ENABLED: cfg.JEV_ENABLED,
      NEON_AI_GATEWAY_BASE_URL: cfg.NEON_AI_GATEWAY_BASE_URL,
      NEON_AI_GATEWAY_TOKEN: cfg.NEON_AI_GATEWAY_TOKEN,
      JEV_PATH: cfg.JEV_PATH,
      JEV_MODEL: cfg.JEV_MODEL,
      JEV_TIMEOUT_MS: cfg.JEV_TIMEOUT_MS,
      db: pool,
      logger,
    });

  const soundCloud: SoundCloudClient =
    overrides.soundCloud ??
    (!cfg.WFDJ_STUB && cfg.SOUNDCLOUD_CLIENT_ID && cfg.SOUNDCLOUD_CLIENT_SECRET
      ? new HttpSoundCloudClient({
          clientId: cfg.SOUNDCLOUD_CLIENT_ID,
          clientSecret: cfg.SOUNDCLOUD_CLIENT_SECRET,
          redirectUri:
            cfg.SOUNDCLOUD_REDIRECT_URI ?? 'https://localhost/oauth/soundcloud/callback',
        })
      : cfg.WFDJ_STUB ? new StubSoundCloudClient() : disabledProvider<SoundCloudClient>('SoundCloud'));

  const tiktok: TikTokDisplayClient =
    overrides.tiktok ??
    (!cfg.WFDJ_STUB && cfg.TIKTOK_CLIENT_KEY && cfg.TIKTOK_CLIENT_SECRET
      ? createTikTokDisplayClient(cfg)
      : cfg.WFDJ_STUB ? new StubTikTokDisplayClient() : disabledProvider<TikTokDisplayClient>('TikTok'));

  const opsLlm: OpsLlmClient =
    overrides.opsLlm ?? createOpsLlmClient(cfg, { logger });

  const slack: WorkerSlackClient =
    overrides.slack ?? createWorkerSlackClient(cfg, logger);

  const deps: WorkerRuntimeDeps = {
    cfg,
    logger,
    pool,
    oauthPool,
    mediaStore,
    runpod,
    tailscale,
    gemini,
    jev,
    soundCloud,
    tiktok,
    opsLlm,
    slack,
  };

  const handlers = buildWorkerHandlerRegistry(deps, overrides.extraHandlers);

  const worker = new LaneBoundedWorker({
    pool,
    logger,
    handlers,
    workerId: cfg.WORKER_ID,
    runOn: 'ttt-ci',
    pollMs: cfg.WORKER_POLL_MS,
    leaseTtlSec: cfg.WORKER_LEASE_TTL_SEC,
    heartbeatIntervalMs: 30_000,
    interactiveSlots: 2,
    batchSlots: 1,
    shutdownGraceMs: 50_000,
  });

  // Wire Jev J8 tool-gate evaluator (fail-closed on any outage) and post asked cards to #wfdj-ops (§3.3, §8.4).
  const evaluateToolGate: EvaluateToolGateFn =
    overrides.evaluateToolGate ??
    createJevToolGateEvaluator(jev, pool, logger, {
      allowMin: cfg.JEV_GATE_ALLOW_MIN,
    });

  const toolGateLoop = new ToolGateLoop({
    pool,
    logger,
    intervalMs: 1_000,
    evaluateToolGate,
    postApprovalCard: overrides.postToolGateCard,
    slackBotToken: cfg.WFDJ_STUB ? undefined : cfg.SLACK_BOT_TOKEN,
    slackChannelId: cfg.SLACK_CHANNEL_OPS,
  });

  const transferLoop = new DeconstructTransferLoop(pool, mediaStore, logger, cfg.R2_BUCKET_MEDIA);
  let heartbeatTimer: NodeJS.Timeout | null = null;
  let stopped = false;

  const emitHeartbeat = async (): Promise<void> => {
    try {
      const m = worker.getMetrics();
      await upsertServiceHeartbeat(pool, 'wfdj-worker', {
        worker_id: m.workerId,
        interactive_active: m.interactiveActive,
        batch_active: m.batchActive,
        registered_handlers: Object.keys(handlers),
      });
    } catch (err) {
      logger.warn('worker_service_heartbeat_error', { err });
    }
  };

  return {
    deps,
    handlers,
    worker,
    toolGateLoop,

    start(): void {
      stopped = false;
      void emitHeartbeat();
      heartbeatTimer = setInterval(() => {
        void emitHeartbeat();
      }, 30_000);
      heartbeatTimer.unref?.();
      toolGateLoop.start();
      transferLoop.start();
      worker.start();
    },

    async runOnce(): Promise<number> {
      await emitHeartbeat();
      await toolGateLoop.tick();
      await transferLoop.tick();
      return worker.runOnce();
    },

    async stop(): Promise<void> {
      if (stopped) return;
      stopped = true;
      if (heartbeatTimer) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
      transferLoop.stop();
      await toolGateLoop.stop();
      await worker.stop(50_000);
      if (oauthPool !== pool) await closePool(oauthPool, logger);
      await closePool(pool, logger);
    },
  };
}

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<void> {
  const once = argv.includes('--once');
  const cfg = loadWorkerConfig();
  const runtime = createWorkerRuntime(cfg);

  if (once) {
    try {
      const count = await runtime.runOnce();
      runtime.deps.logger.info('worker_once_completed', { jobsLaunched: count });
    } finally {
      await runtime.stop();
    }
    return;
  }

  let shuttingDown = false;
  const handleSignal = (signal: string): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    runtime.deps.logger.info('worker_received_signal', { signal });
    void runtime.stop().finally(() => {
      process.exit(0);
    });
  };

  process.on('SIGTERM', () => handleSignal('SIGTERM'));
  process.on('SIGINT', () => handleSignal('SIGINT'));

  runtime.start();
}

function canonicalPath(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
}

const isEntrypoint =
  process.argv[1] !== undefined &&
  canonicalPath(fileURLToPath(import.meta.url)) === canonicalPath(process.argv[1]);

if (isEntrypoint) {
  void main().catch((err) => {
    process.stderr.write(`wfdj-worker fatal startup error: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  });
}
