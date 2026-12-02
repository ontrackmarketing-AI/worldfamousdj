/**
 * `wfdj-watchdog` service entrypoint (WFDJ-PRD.md §10.2–§10.5, §12.1).
 *
 * Compiles to `dist/watchdog/main.js`.
 * Hosts the sole DST-safe scheduler, queue/generation/audio-embed sweepers,
 * RunPod GPU session state machine & orphan reconciler, incident Slack relay,
 * stale heartbeat monitor, Neon-down webhook fallback, and 60 s dead-man ping.
 */

import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type pg from 'pg';
import {
  closePool,
  createDbPool,
  createLogger,
  loadWatchdogConfig,
  upsertServiceHeartbeat,
  type Logger,
  type WatchdogConfig,
} from '../shared/index.js';
import {
  HttpRunPodClient,
  StubRunPodClient,
  type RunPodClient,
} from '../worker/clients/runpod.js';
import { GpuWatchdog } from './gpu-watchdog.js';
import { IncidentRelay, type SlackSender } from './incident-relay.js';
import { WatchdogScheduler } from './scheduler.js';
import { WatchdogSweeper } from './sweeper.js';

export interface WatchdogRuntimeOverrides {
  pool?: pg.Pool;
  runpod?: RunPodClient;
  logger?: Logger;
  slack?: SlackSender;
  fetchImpl?: typeof fetch;
}

export interface WatchdogRuntime {
  cfg: WatchdogConfig;
  logger: Logger;
  pool: pg.Pool;
  runpod: RunPodClient;
  scheduler: WatchdogScheduler;
  sweeper: WatchdogSweeper;
  gpuWatchdog: GpuWatchdog;
  incidentRelay: IncidentRelay;
  start(): void;
  runOnce(): Promise<void>;
  stop(): Promise<void>;
}

export function createWatchdogRuntime(
  cfg: WatchdogConfig,
  overrides: WatchdogRuntimeOverrides = {},
): WatchdogRuntime {
  const logger =
    overrides.logger ??
    createLogger('wfdj-watchdog', {
      level: cfg.LOG_LEVEL,
      redactValues: [
        cfg.DATABASE_URL,
        cfg.SLACK_BOT_TOKEN,
        cfg.SLACK_ALERT_WEBHOOK_URL,
        cfg.RUNPOD_API_KEY,
        cfg.HEALTHCHECK_PING_URL,
      ],
    });

  const pool =
    overrides.pool ??
    createDbPool(cfg.DATABASE_URL, logger, {
      applicationName: 'wfdj-watchdog',
      stub: cfg.WFDJ_STUB,
    });

  const runpod: RunPodClient =
    overrides.runpod ??
    (cfg.WFDJ_STUB
      ? new StubRunPodClient()
      : new HttpRunPodClient({
          apiKey: cfg.RUNPOD_API_KEY,
          apiBase: cfg.RUNPOD_API_BASE,
          logger,
        }));

  const scheduler = new WatchdogScheduler({ pool, cfg, logger });
  const sweeper = new WatchdogSweeper({
    pool,
    logger,
    slackBotToken: cfg.WFDJ_STUB ? undefined : cfg.SLACK_BOT_TOKEN,
    fetchImpl: overrides.fetchImpl,
  });
  const gpuWatchdog = new GpuWatchdog({ pool, runpod, cfg, logger });
  const incidentRelay = new IncidentRelay({
    pool,
    cfg,
    logger,
    slack: overrides.slack,
    fetchImpl: overrides.fetchImpl,
  });

  const timers: NodeJS.Timeout[] = [];
  const inFlight = new Set<Promise<void>>();
  let stopping = false;

  const track = (name: string, fn: () => Promise<void>): void => {
    if (stopping) return;
    const p = fn()
      .catch((err) => {
        logger.error('watchdog_loop_error', { loop: name, err });
      })
      .finally(() => {
        inFlight.delete(p);
      });
    inFlight.add(p);
  };

  let busy5s = false;
  let busy10s = false;
  let busy30s = false;
  let busy60s = false;

  const run5s = async (): Promise<void> => {
    if (busy5s || stopping) return;
    busy5s = true;
    try {
      await incidentRelay.relayPendingIncidents();
    } finally {
      busy5s = false;
    }
  };

  const run10s = async (): Promise<void> => {
    if (busy10s || stopping) return;
    busy10s = true;
    try {
      await gpuWatchdog.reconcileActiveSession();
      await sweeper.sweepGenerationFinalize();
    } finally {
      busy10s = false;
    }
  };

  const run30s = async (): Promise<void> => {
    if (busy30s || stopping) return;
    busy30s = true;
    try {
      await sweeper.sweepStuckJobs();
      await sweeper.sweepAudioEmbeddings();
      await scheduler.tick();
      await incidentRelay.checkServiceHeartbeats();
      await upsertServiceHeartbeat(pool, 'wfdj-watchdog', {
        pid: process.pid,
        uptime_sec: Math.round(process.uptime()),
      });
    } finally {
      busy30s = false;
    }
  };

  const run60s = async (): Promise<void> => {
    if (busy60s || stopping) return;
    busy60s = true;
    try {
      await gpuWatchdog.reconcileOrphans();
      await incidentRelay.sendDeadManPing();
    } finally {
      busy60s = false;
    }
  };

  return {
    cfg,
    logger,
    pool,
    runpod,
    scheduler,
    sweeper,
    gpuWatchdog,
    incidentRelay,

    start(): void {
      stopping = false;

      // Boot pass: orphan reconciler runs immediately at boot (§10.5 Layer 2),
      // along with initial heartbeat, active session check, and dead-man ping.
      track('boot_60s', run60s);
      track('boot_10s', run10s);
      track('boot_30s', run30s);
      track('boot_5s', run5s);

      const t5 = setInterval(() => track('relay_5s', run5s), 5_000);
      const t10 = setInterval(() => track('gpu_gen_10s', run10s), 10_000);
      const t30 = setInterval(() => track('sweep_sched_30s', run30s), 30_000);
      const t60 = setInterval(
        () => track('orphan_deadman_60s', run60s),
        cfg.RUNPOD_RECONCILE_SEC * 1_000,
      );

      for (const t of [t5, t10, t30, t60]) {
        t.unref?.();
        timers.push(t);
      }

      logger.info('watchdog_started', {
        reconcileSec: cfg.RUNPOD_RECONCILE_SEC,
        tz: cfg.TZ,
      });
    },

    async runOnce(): Promise<void> {
      await run60s();
      await run10s();
      await run30s();
      await run5s();
    },

    async stop(): Promise<void> {
      if (stopping) return;
      stopping = true;
      for (const t of timers.splice(0, timers.length)) {
        clearInterval(t);
      }
      if (inFlight.size > 0) {
        await Promise.allSettled([...inFlight]);
      }
      await closePool(pool, logger);
      logger.info('watchdog_stopped');
    },
  };
}

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<void> {
  const once = argv.includes('--once');
  const cfg = loadWatchdogConfig();
  const runtime = createWatchdogRuntime(cfg);

  if (once) {
    try {
      await runtime.runOnce();
      runtime.logger.info('watchdog_once_completed');
    } finally {
      await runtime.stop();
    }
    return;
  }

  let shuttingDown = false;
  const handleSignal = (signal: string): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    runtime.logger.info('watchdog_received_signal', { signal });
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
    process.stderr.write(
      `wfdj-watchdog fatal startup error: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    process.exit(1);
  });
}
