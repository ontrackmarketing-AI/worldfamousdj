/**
 * Per-service strict Zod configuration loaders (WFDJ-PRD.md §4.3 & §18)
 * and Slack actor resolution (F-071 fix: unknown users rejected, never mapped to 'system').
 */

import { z } from 'zod';
import type { LogLevel } from './logger.js';
import type { SlackHumanActor } from './types.js';

export class ConfigError extends Error {
  readonly service: string;
  readonly missingOrInvalid: string[];

  constructor(service: string, missingOrInvalid: string[], detail: string) {
    super(
      `Invalid ${service} configuration — missing or invalid env vars: ${missingOrInvalid.join(', ')}\n${detail}`,
    );
    this.name = 'ConfigError';
    this.service = service;
    this.missingOrInvalid = missingOrInvalid;
  }
}

const LOG_LEVELS = ['debug', 'info', 'warn', 'error'] as const;

function envBool(defaultValue: boolean) {
  return z.preprocess((val) => {
    if (val === undefined || val === null || val === '') return defaultValue;
    if (typeof val === 'boolean') return val;
    if (typeof val === 'string') {
      const lower = val.trim().toLowerCase();
      if (lower === 'true' || lower === '1' || lower === 'yes') return true;
      if (lower === 'false' || lower === '0' || lower === 'no') return false;
    }
    return val;
  }, z.boolean());
}

const requiredNonEmpty = z.string().trim().min(1, 'required');
const optionalNonEmpty = z.preprocess(
  (val) => (typeof val === 'string' && val.trim() === '' ? undefined : val),
  z.string().trim().min(1).optional(),
);

const localTimeSchema = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'must be HH:MM (24h)');

const base64Key32Schema = z.string().refine(
  (val) => {
    try {
      return Buffer.from(val, 'base64').length === 32;
    } catch {
      return false;
    }
  },
  { message: 'must be a base64-encoded 32-byte key' },
);

const optionalBase64Key32Schema = z.preprocess(
  (val) => (typeof val === 'string' && val.trim() === '' ? undefined : val),
  base64Key32Schema.optional(),
);

export function isStubEnv(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env.WFDJ_STUB?.trim().toLowerCase();
  return raw === '1' || raw === 'true';
}

// 32 deterministic zero-filled/labeled bytes in base64 for WFDJ_STUB=1 only.
const STUB_ENC_KEY_B64 = Buffer.from(
  'wfdj-dev-stub-key-not-for-prod!!',
  'utf8',
).toString('base64');

const BOT_STUB_DEFAULTS: Record<string, string> = {
  DATABASE_URL: 'stub://wfdj_app@localhost/wfdj',
  SLACK_BOT_TOKEN: 'xoxb-stub-bot-token',
  SLACK_APP_TOKEN: 'xapp-stub-app-token',
  SLACK_TEAM_ID: 'T_STUB_TEAM',
  SLACK_CHANNEL_INGEST: 'C_STUB_INGEST',
  SLACK_CHANNEL_GRADES: 'C_STUB_GRADES',
  SLACK_CHANNEL_GEN: 'C_STUB_GEN',
  SLACK_CHANNEL_STATS: 'C_STUB_STATS',
  SLACK_CHANNEL_OPS: 'C_STUB_OPS',
  SLACK_CHANNEL_BRAIN: 'C_STUB_BRAIN',
  SLACK_USER_BRYSON: 'U_STUB_BRYSON',
  SLACK_USER_GRAYSON: 'U_STUB_GRAYSON',
};

const WORKER_STUB_DEFAULTS: Record<string, string> = {
  ...BOT_STUB_DEFAULTS,
  DATABASE_URL_APP_DIRECT: 'stub://wfdj_app_direct@localhost/wfdj',
  DATABASE_URL_MUSIC: 'stub://wfdj_music@localhost/wfdj',
  RUNPOD_API_KEY: 'rpa_stub_key',
  RUNPOD_TEMPLATE_ID: 'tpl_stub',
  WFDJ_VITAL_ARCHIVE_SHA256: 'a'.repeat(64),
  RUNPOD_NETWORK_VOLUME_ID: 'vol_stub',
  RUNPOD_DATACENTER_ID: 'US-TX-3',
  GEMINI_API_KEY: 'stub_gemini_key',
  NEON_AI_GATEWAY_TOKEN: 'stub_gateway_token',
  NEON_AI_GATEWAY_BASE_URL: 'https://gateway.stub.local',
  WFDJ_TOKEN_ENC_KEY: STUB_ENC_KEY_B64,
  BACKUP_AGE_PUBLIC_KEY: 'age1stubpublickey000000000000000000000000000000000000000000000',
  R2_ACCOUNT_ID: 'stub_r2_account',
  R2_ACCESS_KEY_ID: 'stub_r2_access_key',
  R2_SECRET_ACCESS_KEY: 'stub_r2_secret_key',
};

const WATCHDOG_STUB_DEFAULTS: Record<string, string> = {
  DATABASE_URL: 'stub://wfdj_app@localhost/wfdj',
  SLACK_BOT_TOKEN: 'xoxb-stub-bot-token',
  SLACK_CHANNEL_OPS: 'C_STUB_OPS',
  SLACK_CHANNEL_BRAIN: 'C_STUB_BRAIN',
  SLACK_USER_BRYSON: 'U_STUB_BRYSON',
  SLACK_ALERT_WEBHOOK_URL: 'https://hooks.slack.stub.local/services/T0/B0/stub',
  RUNPOD_API_KEY: 'rpa_stub_key',
  HEALTHCHECK_PING_URL: 'https://hc-ping.stub.local/00000000-0000-0000-0000-000000000000',
};

function mergeStubDefaults(
  env: NodeJS.ProcessEnv,
  defaults: Record<string, string>,
): Record<string, string | undefined> {
  const merged: Record<string, string | undefined> = {};
  if (isStubEnv(env)) {
    for (const [k, v] of Object.entries(defaults)) {
      merged[k] = v;
    }
  }
  for (const [k, v] of Object.entries(env)) {
    if (v !== undefined && v !== '') {
      merged[k] = v;
    }
  }
  return merged;
}

function parseOrThrow<T>(
  service: string,
  schema: z.ZodType<T>,
  input: Record<string, string | undefined>,
): T {
  const result = schema.safeParse(input);
  if (result.success) {
    return result.data;
  }
  const fields = Array.from(
    new Set(
      result.error.issues.map((issue) =>
        issue.path.length > 0 ? issue.path.join('.') : 'root',
      ),
    ),
  );
  const detail = result.error.issues
    .map((issue) => `  - ${issue.path.join('.') || 'root'}: ${issue.message}`)
    .join('\n');
  throw new ConfigError(service, fields, detail);
}

const botConfigSchema = z.object({
  DATABASE_URL: requiredNonEmpty,
  SLACK_BOT_TOKEN: requiredNonEmpty,
  SLACK_APP_TOKEN: requiredNonEmpty,
  SLACK_SIGNING_SECRET: optionalNonEmpty,
  SLACK_TEAM_ID: requiredNonEmpty,
  SLACK_CHANNEL_INGEST: requiredNonEmpty,
  SLACK_CHANNEL_GRADES: requiredNonEmpty,
  SLACK_CHANNEL_GEN: requiredNonEmpty,
  SLACK_CHANNEL_STATS: requiredNonEmpty,
  SLACK_CHANNEL_OPS: requiredNonEmpty,
  SLACK_CHANNEL_BRAIN: requiredNonEmpty,
  SLACK_USER_BRYSON: requiredNonEmpty,
  SLACK_USER_GRAYSON: requiredNonEmpty,
  ALLOW_COLLAB_PUBLISH_APPROVE: envBool(false),
  HYDRATION_MAX_BYTES: z.coerce.number().int().positive().default(419_430_400),
  NIGHTLY_STOP_LOCAL_TIME: localTimeSchema.default('02:00'),
  NIGHTLY_DRAIN_MINUTES: z.coerce.number().int().positive().default(15),
  BUDGET_DAILY_USD: z.coerce.number().positive().default(25),
  BUDGET_MONTHLY_USD: z.coerce.number().positive().default(300),
  BUDGET_WARN_PCT: z.coerce.number().min(1).max(100).default(80),
  RUNPOD_IDLE_MINUTES: z.coerce.number().int().positive().default(20),
  RUNPOD_IDLE_WARN_MINUTES: z.coerce.number().int().positive().default(5),
  RUNPOD_HARD_CAP_MINUTES: z.coerce.number().int().positive().default(240),
  RUNPOD_EXTEND_MINUTES: z.coerce.number().int().positive().default(20),
  RUNPOD_EXTEND_MAX: z.coerce.number().int().min(0).default(3),
  TZ: z.string().min(1).default('America/Chicago'),
  LOG_LEVEL: z.enum(LOG_LEVELS).default('info'),
  WFDJ_STUB: envBool(false),
});

export type BotConfig = z.infer<typeof botConfigSchema> & { LOG_LEVEL: LogLevel };

const workerConfigBaseSchema = z.object({
  DATABASE_URL: requiredNonEmpty,
  DATABASE_URL_APP_DIRECT: requiredNonEmpty,
  DATABASE_URL_MUSIC: requiredNonEmpty,
  SLACK_BOT_TOKEN: requiredNonEmpty,
  SLACK_TEAM_ID: optionalNonEmpty,
  SLACK_CHANNEL_INGEST: requiredNonEmpty,
  SLACK_CHANNEL_GRADES: requiredNonEmpty,
  SLACK_CHANNEL_GEN: requiredNonEmpty,
  SLACK_CHANNEL_STATS: requiredNonEmpty,
  SLACK_CHANNEL_OPS: requiredNonEmpty,
  SLACK_CHANNEL_BRAIN: requiredNonEmpty,
  SLACK_USER_BRYSON: requiredNonEmpty,
  SLACK_USER_GRAYSON: requiredNonEmpty,
  MEDIA_STORE_DRIVER: z.enum(['r2', 'gdrive']).default('r2'),
  R2_ACCOUNT_ID: optionalNonEmpty,
  R2_BUCKET_MEDIA: z.string().min(1).default('wfdj-media'),
  R2_BUCKET_PRIVATE: z.string().min(1).default('wfdj-private'),
  R2_ACCESS_KEY_ID: optionalNonEmpty,
  R2_SECRET_ACCESS_KEY: optionalNonEmpty,
  GDRIVE_SHARED_DRIVE_ID: optionalNonEmpty,
  GDRIVE_PRIVATE_DRIVE_ID: optionalNonEmpty,
  GOOGLE_APPLICATION_CREDENTIALS: optionalNonEmpty,
  BACKUP_AGE_PUBLIC_KEY: requiredNonEmpty,
  VIDEO_SAFE_ZONE_BOX: z.string().min(1).default('90,300,840,1000'),
  LOCAL_MEDIA_ROOT: z.string().min(1).default('/var/lib/wfdj/media'),
  CACHE_ROOT: z.string().min(1).default('/var/cache/wfdj'),
  CACHE_SLACK_FILES_TTL_DAYS: z.coerce.number().int().positive().default(7),
  CACHE_EXPORTS_TTL_DAYS: z.coerce.number().int().positive().default(2),
  CACHE_HTTP_TTL_DAYS: z.coerce.number().int().positive().default(1),
  CACHE_VIDEO_TTL_DAYS: z.coerce.number().int().positive().default(3),
  CACHE_MAX_GB: z.coerce.number().positive().default(10),
  DISK_FREE_MIN_PCT: z.coerce.number().min(1).max(99).default(15),
  HYDRATION_MAX_BYTES: z.coerce.number().int().positive().default(419_430_400),
  TAILSCALE_OAUTH_CLIENT_ID: optionalNonEmpty,
  TAILSCALE_OAUTH_CLIENT_SECRET: optionalNonEmpty,
  RUNPOD_API_KEY: requiredNonEmpty,
  RUNPOD_API_BASE: z.string().url().default('https://api.runpod.io/v2'),
  RUNPOD_TEMPLATE_ID: z.string().trim().default(''),
  WFDJ_VITAL_ARCHIVE_SHA256: z.preprocess(
    (val) => (typeof val === 'string' && val.trim() === '' ? undefined : val),
    z.string().regex(/^[0-9a-f]{64}$/, 'must be a lowercase SHA-256 digest').optional(),
  ),
  RUNPOD_NETWORK_VOLUME_ID: z.string().trim().default(''),
  RUNPOD_DATACENTER_ID: z.string().trim().default(''),
  RUNPOD_REGISTRY_AUTH_ID: optionalNonEmpty,
  RUNPOD_GPU_TYPE: z
    .string()
    .min(1)
    .default('NVIDIA RTX PRO 6000 Blackwell Server Edition'),
  RUNPOD_GPU_FALLBACKS: z
    .string()
    .default('NVIDIA RTX PRO 6000 Blackwell Workstation Edition'),
  RUNPOD_FALLBACK_HOURLY_RATES_USD: z.string().default('{}'),
  RUNPOD_CLOUD: z.enum(['SECURE']).default('SECURE'),
  RUNPOD_HOURLY_RATE_USD: z.coerce.number().positive().default(2.69),
  RUNPOD_IDLE_MINUTES: z.coerce.number().int().positive().default(20),
  RUNPOD_IDLE_WARN_MINUTES: z.coerce.number().int().positive().default(5),
  RUNPOD_HARD_CAP_MINUTES: z.coerce.number().int().positive().default(240),
  RUNPOD_PROVISION_TIMEOUT_SEC: z.coerce.number().int().positive().default(420),
  RUNPOD_HEALTH_TIMEOUT_SEC: z.coerce.number().int().positive().default(300),
  RUNPOD_STOCK_RETRY_MAX: z.coerce.number().int().min(0).default(3),
  RUNPOD_STOCK_BACKOFF_SEC: z.string().default('30,60,120'),
  RUNPOD_POD_PREFIX: z.string().min(1).default('wfdj-studio-'),
  NIGHTLY_STOP_LOCAL_TIME: localTimeSchema.default('02:00'),
  NIGHTLY_DRAIN_MINUTES: z.coerce.number().int().positive().default(15),
  BUDGET_DAILY_USD: z.coerce.number().positive().default(25),
  BUDGET_MONTHLY_USD: z.coerce.number().positive().default(300),
  BUDGET_WARN_PCT: z.coerce.number().min(1).max(100).default(80),
  SOUNDCLOUD_CLIENT_ID: optionalNonEmpty,
  SOUNDCLOUD_CLIENT_SECRET: optionalNonEmpty,
  SOUNDCLOUD_REDIRECT_URI: optionalNonEmpty,
  SOUNDCLOUD_REVIEW_PLAYLIST_ID: optionalNonEmpty,
  TIKTOK_CLIENT_KEY: optionalNonEmpty,
  TIKTOK_CLIENT_SECRET: optionalNonEmpty,
  TIKTOK_REDIRECT_URI: optionalNonEmpty,
  WFDJ_TOKEN_ENC_KEY: base64Key32Schema,
  WFDJ_TOKEN_ENC_KEY_PREV: optionalBase64Key32Schema,
  GEMINI_API_KEY: optionalNonEmpty,
  VERTEX_PROJECT_ID: optionalNonEmpty,
  VERTEX_LOCATION: z.string().min(1).default('global'),
  VERTEX_SA_JSON_B64: optionalNonEmpty,
  GOOGLE_EMBEDDING_MODEL: z.string().min(1).default('gemini-embedding-2'),
  GOOGLE_EMBEDDING_DIM: z.coerce.number().int().positive().default(1536),
  GEMINI_OCR_MODEL: z.string().min(1).default('gemini-2.5-flash'),
  RAG_AUDIO_LEG: envBool(true),
  RAG_K: z.coerce.number().int().positive().default(40),
  RAG_KEEP: z.coerce.number().int().positive().default(8),
  RAG_EF_SEARCH: z.coerce.number().int().positive().default(100),
  NEON_AI_GATEWAY_TOKEN: requiredNonEmpty,
  NEON_AI_GATEWAY_BASE_URL: z.string().url(),
  NEON_AI_GATEWAY_CHAT_BASE_URL: optionalNonEmpty,
  JEV_PATH: z.string().min(1).default('/typesafe/v1/systemone'),
  JEV_MODEL: z.string().min(1).default('typesafeai-jev-1-14-0'),
  JEV_ENABLED: envBool(true),
  JEV_MIN_RELEVANCE: z.coerce.number().min(0).max(1).default(0.35),
  JEV_ANSWERABLE_MIN: z.coerce.number().min(0).max(1).default(0.5),
  JEV_RERANK_CANDIDATES: z.coerce.number().int().positive().default(40),
  JEV_GATE_ALLOW_MIN: z.coerce.number().min(0).max(1).default(0.8),
  JEV_TIMEOUT_MS: z.coerce.number().int().positive().default(4000),
  EXPLORE_RATE: z.coerce.number().min(0).max(1).default(0.175),
  MAKE_MAX_PENDING: z.coerce.number().int().positive().default(3),
  LESSON_MODEL: z.string().min(1).default('anthropic/claude-sonnet-4-5'),
  ANTHROPIC_API_KEY: optionalNonEmpty,
  OPENAI_API_KEY: optionalNonEmpty,
  SCALEDOWN_API_KEY: optionalNonEmpty,
  CDM_COMPRESS_ENABLED: envBool(false),
  CDM_EXTRACT_ENABLED: envBool(false),
  GATEWAY_CREDIT_WARN_USD: z.coerce.number().nonnegative().default(5),
  SOUND_INGEST_WARN_DAYS: z.coerce.number().int().positive().default(10),
  SOUND_BUFFER_TARGET: z.coerce.number().int().positive().default(5),
  SOUND_BUFFER_MIN: z.coerce.number().int().positive().default(3),
  STRIKE_PAUSE_COUNT: z.coerce.number().int().positive().default(2),
  STRIKE_WINDOW_DAYS: z.coerce.number().int().positive().default(90),
  WORKER_ID: z.string().min(1).default('ttt-ci-1'),
  WORKER_POLL_MS: z.coerce.number().int().positive().default(2000),
  WORKER_LEASE_TTL_SEC: z.coerce.number().int().positive().default(120),
  TZ: z.string().min(1).default('America/Chicago'),
  LOG_LEVEL: z.enum(LOG_LEVELS).default('info'),
  WFDJ_STUB: envBool(false),
});

const workerConfigSchema = workerConfigBaseSchema
  .superRefine((data, ctx) => {
    if (!data.WFDJ_STUB && !data.VERTEX_PROJECT_ID && !data.GEMINI_API_KEY) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['VERTEX_PROJECT_ID'],
        message: 'Either VERTEX_PROJECT_ID (Vertex AI) or GEMINI_API_KEY is required',
      });
    }
  })
  .transform((data) => ({
    ...data,
    NEON_AI_GATEWAY_CHAT_BASE_URL:
      data.NEON_AI_GATEWAY_CHAT_BASE_URL ??
      `${data.NEON_AI_GATEWAY_BASE_URL.replace(/\/+$/, '')}/v1`,
  }));

const workerConfigR2Schema = workerConfigBaseSchema
  .extend({
    R2_ACCOUNT_ID: requiredNonEmpty,
    R2_ACCESS_KEY_ID: requiredNonEmpty,
    R2_SECRET_ACCESS_KEY: requiredNonEmpty,
  })
  .superRefine((data, ctx) => {
    if (!data.WFDJ_STUB && !data.VERTEX_PROJECT_ID && !data.GEMINI_API_KEY) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['VERTEX_PROJECT_ID'],
        message: 'Either VERTEX_PROJECT_ID (Vertex AI) or GEMINI_API_KEY is required',
      });
    }
  })
  .transform((data) => ({
    ...data,
    NEON_AI_GATEWAY_CHAT_BASE_URL:
      data.NEON_AI_GATEWAY_CHAT_BASE_URL ??
      `${data.NEON_AI_GATEWAY_BASE_URL.replace(/\/+$/, '')}/v1`,
  }));

export type WorkerConfig = z.infer<typeof workerConfigSchema> & { LOG_LEVEL: LogLevel };

const watchdogConfigSchema = z.object({
  DATABASE_URL: requiredNonEmpty,
  SLACK_BOT_TOKEN: requiredNonEmpty,
  SLACK_CHANNEL_OPS: requiredNonEmpty,
  SLACK_CHANNEL_BRAIN: requiredNonEmpty,
  SLACK_USER_BRYSON: requiredNonEmpty,
  SLACK_ALERT_WEBHOOK_URL: z.string().url(),
  RUNPOD_API_KEY: requiredNonEmpty,
  RUNPOD_API_BASE: z.string().url().default('https://api.runpod.io/v2'),
  RUNPOD_HOURLY_RATE_USD: z.coerce.number().positive().default(2.69),
  RUNPOD_IDLE_MINUTES: z.coerce.number().int().positive().default(20),
  RUNPOD_IDLE_WARN_MINUTES: z.coerce.number().int().positive().default(5),
  RUNPOD_HARD_CAP_MINUTES: z.coerce.number().int().positive().default(240),
  RUNPOD_EXTEND_MINUTES: z.coerce.number().int().positive().default(20),
  RUNPOD_EXTEND_MAX: z.coerce.number().int().min(0).default(3),
  RUNPOD_PROVISION_TIMEOUT_SEC: z.coerce.number().int().positive().default(420),
  RUNPOD_HEALTH_TIMEOUT_SEC: z.coerce.number().int().positive().default(300),
  RUNPOD_RECONCILE_SEC: z.coerce.number().int().positive().default(60),
  RUNPOD_ORPHAN_GRACE_SEC: z.coerce.number().int().positive().default(300),
  RUNPOD_STOP_VERIFY_SEC: z.coerce.number().int().positive().default(120),
  RUNPOD_POD_PREFIX: z.string().min(1).default('wfdj-studio-'),
  NIGHTLY_STOP_LOCAL_TIME: localTimeSchema.default('02:00'),
  NIGHTLY_DRAIN_MINUTES: z.coerce.number().int().positive().default(15),
  BUDGET_DAILY_USD: z.coerce.number().positive().default(25),
  BUDGET_MONTHLY_USD: z.coerce.number().positive().default(300),
  BUDGET_WARN_PCT: z.coerce.number().min(1).max(100).default(80),
  HEALTHCHECK_PING_URL: z.string().url(),
  SOUNDCLOUD_POLL_SECONDS: z.coerce.number().int().positive().default(180),
  GATEWAY_CREDIT_WARN_USD: z.coerce.number().nonnegative().default(5),
  SOUND_INGEST_WARN_DAYS: z.coerce.number().int().positive().default(10),
  SOUND_BUFFER_TARGET: z.coerce.number().int().positive().default(5),
  SOUND_BUFFER_MIN: z.coerce.number().int().positive().default(3),
  CACHE_ROOT: z.string().min(1).default('/var/cache/wfdj'),
  CACHE_MAX_GB: z.coerce.number().positive().default(10),
  DISK_FREE_MIN_PCT: z.coerce.number().min(1).max(99).default(15),
  WORKER_LEASE_TTL_SEC: z.coerce.number().int().positive().default(120),
  TZ: z.string().min(1).default('America/Chicago'),
  LOG_LEVEL: z.enum(LOG_LEVELS).default('info'),
  WFDJ_STUB: envBool(false),
});

export type WatchdogConfig = z.infer<typeof watchdogConfigSchema> & {
  LOG_LEVEL: LogLevel;
};

/**
 * Parse and validate `wfdj-bot` environment variables.
 * In production (no `WFDJ_STUB=1`), fails fatally naming missing/invalid vars.
 */
export function loadBotConfig(env: NodeJS.ProcessEnv = process.env): BotConfig {
  const input = mergeStubDefaults(env, BOT_STUB_DEFAULTS);
  return parseOrThrow('wfdj-bot', botConfigSchema, input) as BotConfig;
}

/**
 * Parse and validate `wfdj-worker` environment variables.
 * In production (no `WFDJ_STUB=1`), fails fatally naming missing/invalid vars.
 */
export function loadWorkerConfig(env: NodeJS.ProcessEnv = process.env): WorkerConfig {
  const input = mergeStubDefaults(env, WORKER_STUB_DEFAULTS);
  const driver = (input.MEDIA_STORE_DRIVER ?? 'r2').trim().toLowerCase();
  const schema = driver === 'gdrive' ? workerConfigSchema : workerConfigR2Schema;
  return parseOrThrow('wfdj-worker', schema, input) as WorkerConfig;
}

/**
 * Parse and validate `wfdj-watchdog` environment variables.
 * In production (no `WFDJ_STUB=1`), fails fatally naming missing/invalid vars.
 */
export function loadWatchdogConfig(env: NodeJS.ProcessEnv = process.env): WatchdogConfig {
  const input = mergeStubDefaults(env, WATCHDOG_STUB_DEFAULTS);
  return parseOrThrow('wfdj-watchdog', watchdogConfigSchema, input) as WatchdogConfig;
}

/**
 * Resolves a Slack user ID to an authorized WFDJ human actor (WFDJ-PRD.md §3.2, §3.3).
 *
 * Unknown Slack users are ALWAYS rejected (`null`), NEVER mapped to `'system'` (fixes F-071).
 */
export function resolveSlackActor(
  userId: string | undefined | null,
  cfg: Pick<BotConfig, 'SLACK_USER_BRYSON' | 'SLACK_USER_GRAYSON'>,
): SlackHumanActor | null {
  if (!userId || typeof userId !== 'string') return null;
  const trimmed = userId.trim();
  if (!trimmed) return null;
  if (trimmed === cfg.SLACK_USER_BRYSON) {
    return { actorType: 'curator', actorId: trimmed };
  }
  if (trimmed === cfg.SLACK_USER_GRAYSON) {
    return { actorType: 'collaborator', actorId: trimmed };
  }
  return null;
}
