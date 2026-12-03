/**
 * Wave 7 — Official Sounds, Publish Gate, FFmpeg `video_prep` w/ WhisperX Kinetic
 * Captions, Slack Delivery (`deliver_generation`), TikTok Display API Stats Pull
 * (`stats_pull`), Screenshot OCR (`ocr_stats`), and Strike Governor & Denylist
 * (WFDJ-PRD.md v2.1 §9.1–§9.5, §14.1).
 *
 * INVARIANTS:
 * - Never hold a Postgres transaction open across external HTTP / R2 / FFmpeg / Slack calls.
 * - Never interpolate untrusted text inline into FFmpeg `drawtext=text=`; ALWAYS use
 *   `drawtext=textfile=<path>:expansion=none` with a pinned font file.
 * - Never produce a negative b-roll seek offset.
 * - `sound_status_check` HEAD checks are strictly alert-only (NEVER auto-mutate
 *   `official_sounds.status` to `taken_down`).
 * - Gear 2 finishing assets (`project.rpp`, `stems.zip`) are ALWAYS exempt from TikTok
 *   publish-gate holds so Bryson can finish tracks without deadlock.
 */

import { prepareBroll, registerBroll } from './broll.js';
import { SOUND_EDIT_SOURCE_PREDICATE } from '../clients/sound-provenance.js';
import { alertDisabledProvider } from '../provider-status.js';
import { execFile } from 'node:child_process';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import {
  enqueueJob,
  formatMediaUri,
  getLocalParts,
  recordIncident,
  sha256Hex,
  type CommercialTrack,
  type Logger,
  type MediaStore,
  type OfficialSoundStatus,
  type PostPlatform,
  type PublishGateStatus,
  type Queryable,
  type WorkerConfig,
} from '../../shared/index.js';
import type { GeminiClient, OcrStatsResult } from '../clients/gemini.js';
import {
  getValidTikTokAccessToken,
  type TikTokDisplayClient,
  type TikTokVideo,
} from '../clients/tiktok.js';
import {
  NonRetryableJobError,
  RetryableJobError,
  type JobContext,
  type JobHandler,
} from '../registry.js';

const execFileAsync = promisify(execFile);

export const DEFAULT_DRAWTEXT_FONT_FILE = '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf';
export const DEFAULT_STILL_IMAGE_PATH = 'pod/assets/still.png';
export const DEFAULT_SAFE_ZONE_BOX: Readonly<SafeZoneBox> = {
  x: 90,
  y: 300,
  width: 840,
  height: 1000,
};
export const DEFAULT_SIGNED_LINK_TTL_SEC = 3_600;
export const OCR_MIN_CONFIDENCE = 0.8;
export const OCR_ROUNDING_TOLERANCE_PCT = 0.05;
export const OCR_NON_VIEW_DRIFT_PCT = 0.05;
export const OCR_API_DIVERGENCE_MAX_PCT = 0.25;

// --- Slack & FFmpeg Dependency Interfaces ---

export interface PackagingSlackClient {
  chat: {
    postEphemeral?(args: {channel:string; user:string; text:string; blocks:Record<string,unknown>[]}): Promise<unknown>;
    postMessage(args: {
      channel: string;
      text: string;
      thread_ts?: string;
      blocks?: Record<string, unknown>[];
    }): Promise<{ ts?: string; channel?: string }>;
    update(args: {
      channel: string;
      ts: string;
      text: string;
      blocks?: Record<string, unknown>[];
    }): Promise<{ ts?: string; channel?: string }>;
  };
  files: {
    getUploadURLExternal(args: {
      filename: string;
      length: number;
    }): Promise<{ ok?: boolean; upload_url: string; file_id: string }>;
    completeUploadExternal(args: {
      files: Array<{ id: string; title?: string }>;
      channel_id: string;
      thread_ts?: string;
      initial_comment?: string;
    }): Promise<{ ok?: boolean }>;
  };
}

export interface FfmpegEncodeInput {
  args: string[];
  outputPath: string;
  variant: 'full_1080p' | 'preview_720p';
}

export type FfmpegRunner = (input: FfmpegEncodeInput) => Promise<void>;

export type SlackFileDownloader = (
  urlPrivate: string,
  botToken: string,
) => Promise<{ bytes: Buffer; mimeType: string }>;

export interface StrikeGovernorConfig {
  strikePauseCount?: number;
  strikeWindowDays?: number;
}

export interface PackagingHandlerDeps {
  pool: Queryable;
  mediaStore: MediaStore;
  gemini: GeminiClient;
  tiktok: TikTokDisplayClient;
  tiktokDisabled?: boolean;
  oauthPool?: import('pg').default.Pool;
  slack: PackagingSlackClient;
  cfg: Pick<
    WorkerConfig,
    | 'SLACK_BOT_TOKEN'
    | 'SLACK_CHANNEL_GEN'
    | 'SLACK_CHANNEL_STATS'
    | 'SLACK_CHANNEL_OPS'
    | 'SLACK_CHANNEL_BRAIN'
    | 'SLACK_USER_BRYSON'
    | 'R2_BUCKET_MEDIA'
    | 'CACHE_ROOT'
    | 'VIDEO_SAFE_ZONE_BOX'
    | 'WFDJ_TOKEN_ENC_KEY'
    | 'WFDJ_TOKEN_ENC_KEY_PREV'
    | 'SOUND_INGEST_WARN_DAYS'
    | 'SOUND_BUFFER_TARGET'
    | 'SOUND_BUFFER_MIN'
    | 'STRIKE_PAUSE_COUNT'
    | 'STRIKE_WINDOW_DAYS'
    | 'TZ'
    | 'WFDJ_STUB'
  >;
  logger: Logger;
  ffmpegRunner?: FfmpegRunner;
  uploadFetchImpl?: typeof fetch;
  headFetchImpl?: typeof fetch;
  downloadSlackFile?: SlackFileDownloader;
  fontFile?: string;
  stillImagePath?: string;
  signedLinkTtlSec?: number;
  now?: () => Date;
}

export interface PackagingHandlers {
  video_prep: JobHandler;
  deliver_generation: JobHandler;
  sound_status_check: JobHandler;
  stats_pull: JobHandler;
  ocr_stats: JobHandler;
}

// --- 1. Strike Governor & Rightsholder Denylist (§14.1) ---

export interface StrikeGovernorResult {
  platform: PostPlatform;
  strikeCount: number;
  windowDays: number;
  pauseThreshold: number;
  status: 'clear' | 'warn' | 'paused';
  warning: boolean;
  paused: boolean;
  reason: string | null;
  strikePostIds: string[];
  clearedAt: Date | null;
}

/**
 * Counts platform removals/mutes in a rolling 90-day window (after the most recent
 * curator `/ops strikes clear <platform>` event).
 * - 0 strikes -> `clear`
 * - 1 strike  -> `warn`
 * - >= 2      -> `paused` (`"Hold: strike review"`)
 */
export async function checkStrikeGovernor(
  client: Queryable,
  platform: PostPlatform,
  config:
    | StrikeGovernorConfig
    | Pick<WorkerConfig, 'STRIKE_PAUSE_COUNT' | 'STRIKE_WINDOW_DAYS'> = {},
): Promise<StrikeGovernorResult> {
  const pauseThreshold =
    'STRIKE_PAUSE_COUNT' in config
      ? config.STRIKE_PAUSE_COUNT
      : (config.strikePauseCount ?? 2);
  const windowDays =
    'STRIKE_WINDOW_DAYS' in config
      ? config.STRIKE_WINDOW_DAYS
      : (config.strikeWindowDays ?? 90);

  const clearRes = await client.query<{ cleared_at: Date | string | null }>(
    `SELECT MAX(created_at) AS cleared_at
       FROM collab_events
      WHERE event_type = 'strikes_cleared'
        AND payload->>'platform' = $1`,
    [platform],
  );
  const rawCleared = clearRes.rows[0]?.cleared_at ?? null;
  const clearedAt = rawCleared ? new Date(rawCleared) : null;

  const strikeRes = await client.query<{ id: string; status: string; updated_at: Date | string }>(
    `SELECT id, status, updated_at
       FROM posts
      WHERE platform = $1
        AND status IN ('removed', 'muted')
        AND deleted_at IS NULL
        AND updated_at >= GREATEST(
          now() - make_interval(days => $2),
          COALESCE($3::timestamptz, to_timestamp(0))
        )
      ORDER BY updated_at DESC`,
    [platform, windowDays, clearedAt ? clearedAt.toISOString() : null],
  );

  const strikePostIds = strikeRes.rows.map((r) => r.id);
  const strikeCount = strikePostIds.length;
  const paused = strikeCount >= pauseThreshold;
  const warning = !paused && strikeCount >= 1;
  const status: 'clear' | 'warn' | 'paused' = paused ? 'paused' : warning ? 'warn' : 'clear';

  return {
    platform,
    strikeCount,
    windowDays,
    pauseThreshold,
    status,
    warning,
    paused,
    reason: paused
      ? `Hold: strike review (${strikeCount} removals/mutes on ${platform} in ${windowDays}d)`
      : warning
        ? `Compliance warning: ${strikeCount} removal/mute on ${platform} in ${windowDays}d`
        : null,
    strikePostIds,
    clearedAt,
  };
}

export interface RightsholderDenylistResult {
  denylisted: boolean;
  matchedBy: 'artist' | 'label' | null;
  matchedEntry: string | null;
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchesDenylistTerm(candidate: string, entry: string): boolean {
  const normCandidate = candidate.trim().toLowerCase();
  const normEntry = entry.trim().toLowerCase();
  if (!normCandidate || !normEntry) return false;
  if (normCandidate === normEntry) return true;
  const pattern = new RegExp(`(^|[^a-z0-9])${escapeRegExp(normEntry)}($|[^a-z0-9])`, 'i');
  return pattern.test(normCandidate);
}

/**
 * Evaluates the curator-editable `soft.rightsholder_denylist` rule (§14.1) against
 * a track's artist and/or label.
 */
export async function isRightsholderDenylisted(
  client: Queryable,
  artist: string | null | undefined,
  label: string | null | undefined,
): Promise<RightsholderDenylistResult> {
  if (!artist?.trim() && !label?.trim()) {
    return { denylisted: false, matchedBy: null, matchedEntry: null };
  }

  const res = await client.query<{ payload: { artists?: unknown; labels?: unknown } }>(
    `SELECT payload
       FROM rules
      WHERE code = 'soft.rightsholder_denylist'
        AND active = true
        AND deleted_at IS NULL
      LIMIT 1`,
  );
  const payload = res.rows[0]?.payload;
  if (!payload || typeof payload !== 'object') {
    return { denylisted: false, matchedBy: null, matchedEntry: null };
  }

  const artists = Array.isArray(payload.artists)
    ? payload.artists.filter((v): v is string => typeof v === 'string')
    : [];
  const labels = Array.isArray(payload.labels)
    ? payload.labels.filter((v): v is string => typeof v === 'string')
    : [];

  if (artist) {
    for (const entry of artists) {
      if (matchesDenylistTerm(artist, entry)) {
        return { denylisted: true, matchedBy: 'artist', matchedEntry: entry };
      }
    }
  }

  if (label) {
    for (const entry of labels) {
      if (matchesDenylistTerm(label, entry)) {
        return { denylisted: true, matchedBy: 'label', matchedEntry: entry };
      }
    }
  }

  return { denylisted: false, matchedBy: null, matchedEntry: null };
}

// --- 2. Publish Gate (§9.2, §14.1) ---

export interface OwnedSoundGateItem {
  ownedElementVersionId: string;
  officialSoundId: string | null;
  title: string | null;
  status: OfficialSoundStatus | 'missing';
  tiktokSoundUrl: string | null;
}

export interface PublishGateEvaluation {
  generationId: string;
  gear: 1 | 2;
  status: Exclude<PublishGateStatus, 'pending'>;
  deliverClipMp4: boolean;
  deliverClubWav: boolean;
  /** Gear 2 finishing assets (`project.rpp`, `stems.zip`) are ALWAYS deliverable to Bryson. */
  deliverFinishingAssets: boolean;
  gear2FinishingExempt: boolean;
  holdReason: string | null;
  cardNote: string | null;
  overrideReason: string | null;
  strikeGovernor: StrikeGovernorResult;
  ownedSounds: OwnedSoundGateItem[];
  liveSoundUrls: string[];
  unliveSounds: OwnedSoundGateItem[];
  finishingAssetUris: {
    projectUri: string | null;
    stemsExportUri: string | null;
  };
}

export interface EvaluatePublishGateOptions {
  platform?: PostPlatform;
  overrideReason?: string | null;
  strikeConfig?:
    | StrikeGovernorConfig
    | Pick<WorkerConfig, 'STRIKE_PAUSE_COUNT' | 'STRIKE_WINDOW_DAYS'>;
}

interface GenerationGateRow {
  id: string;
  gear: number | null;
  commercial_track: CommercialTrack;
  publish_gate_status: PublishGateStatus;
  project_uri: string | null;
  stems_export_uri: string | null;
}

interface OwnedClipElementSoundRow {
  owned_element_version_id: string | null;
  official_sound_id: string | null;
  sound_title: string | null;
  sound_status: OfficialSoundStatus | null;
  tiktok_sound_url: string | null;
}

/** A typed curator decision must exist independently of the delivery payload. */
export async function hasTypedCuratorOverride(client: Queryable, args: {
  generationId: string; actorType: string; actorId: string; configuredCuratorId: string;
  payloadActorId: string | null | undefined; reason: string; jobId: string;
}): Promise<boolean> {
  if (args.actorType !== 'curator' || args.actorId !== args.configuredCuratorId ||
      args.payloadActorId !== args.actorId || !args.reason.trim()) return false;
  const audit = await client.query<{id: string}>(`SELECT id FROM decision_log WHERE generation_id = $1
    AND decision_type = 'publish_gate' AND actor_type = 'curator' AND actor_id = $2
    AND payload->>'action' = 'override_deliver' AND payload->>'reason' = $3 AND job_id = $4 LIMIT 1`,
    [args.generationId, args.actorId, args.reason.trim(), args.jobId]);
  return Boolean(audit.rows[0]);
}

/**
 * Evaluates the non-bypassable TikTok Publish Gate (§9.2) integrated with the
 * Strike Governor (§14.1) and Gear 2 finishing-asset exemption.
 */
export async function evaluatePublishGate(
  client: Queryable,
  generationId: string,
  opts: EvaluatePublishGateOptions = {},
): Promise<PublishGateEvaluation> {
  const platform: PostPlatform = opts.platform ?? 'tiktok';

  const genRes = await client.query<GenerationGateRow>(
    `SELECT id, gear, commercial_track, publish_gate_status, project_uri, stems_export_uri
       FROM generations
      WHERE id = $1`,
    [generationId],
  );
  const gen = genRes.rows[0];
  if (!gen) {
    throw new NonRetryableJobError(`Generation '${generationId}' not found`, 'generation_not_found');
  }

  const gear: 1 | 2 = gen.gear === 2 ? 2 : 1;
  const gear2FinishingExempt = gear === 2;
  const finishingAssetUris = {
    projectUri: gen.project_uri,
    stemsExportUri: gen.stems_export_uri,
  };

  const strikeGovernor = await checkStrikeGovernor(client, platform, opts.strikeConfig);

  const ownedRes = await client.query<OwnedClipElementSoundRow>(
    `SELECT DISTINCT ON (ce.owned_element_version_id)
            ce.owned_element_version_id,
            os.id AS official_sound_id,
            os.title AS sound_title,
            os.status AS sound_status,
            os.tiktok_sound_url
       FROM clip_elements ce
       LEFT JOIN official_sounds os
         ON os.owned_element_version_id = ce.owned_element_version_id
        AND os.platform = $2
        AND os.deleted_at IS NULL
        AND EXISTS (SELECT 1 FROM generations source
          JOIN owned_element_versions target_oev ON target_oev.id = os.owned_element_version_id
          WHERE source.id = os.source_generation_id AND os.sound_edit_uri = source.master_stream_uri
            AND os.duration_ms = source.duration_ms AND ${SOUND_EDIT_SOURCE_PREDICATE})
      WHERE ce.generation_id = $1
        AND ce.role = 'owned'
      ORDER BY ce.owned_element_version_id,
               CASE WHEN os.status = 'live_on_tiktok' THEN 0 ELSE 1 END,
               os.updated_at DESC NULLS LAST`,
    [generationId, platform],
  );

  const ownedSounds: OwnedSoundGateItem[] = ownedRes.rows
    .map((r) => ({
      ownedElementVersionId: r.owned_element_version_id ?? 'unverified',
      officialSoundId: r.official_sound_id,
      title: r.sound_title,
      status: r.sound_status ?? 'missing',
      tiktokSoundUrl: r.tiktok_sound_url,
    }));

  const liveSoundUrls = ownedSounds
    .filter((s) => s.status === 'live_on_tiktok' && s.tiktokSoundUrl)
    .map((s) => s.tiktokSoundUrl!);
  const unliveSounds = ownedSounds.filter((s) => s.status !== 'live_on_tiktok' || !s.tiktokSoundUrl?.trim());

  const trimmedOverride = opts.overrideReason?.trim() || null;

  // 1. Strike Governor pauses Gear 1 clip delivery until `/ops strikes clear <platform>`
  if (gear === 1 && strikeGovernor.paused) {
    return {
      generationId,
      gear,
      status: 'held',
      deliverClipMp4: false,
      deliverClubWav: false,
      deliverFinishingAssets: false,
      gear2FinishingExempt: false,
      holdReason: strikeGovernor.reason ?? 'Hold: strike review',
      cardNote: `Strike Governor paused ${platform} delivery. Clear via \`/ops strikes clear ${platform}\`.`,
      overrideReason: null,
      strikeGovernor,
      ownedSounds,
      liveSoundUrls,
      unliveSounds,
      finishingAssetUris,
    };
  }

  // 2. Curator override explicitly releases TikTok delivery (logged by caller)
  if (trimmedOverride) {
    return {
      generationId,
      gear,
      status: 'overridden',
      deliverClipMp4: true,
      deliverClubWav: true,
      deliverFinishingAssets: gear2FinishingExempt,
      gear2FinishingExempt,
      holdReason: null,
      cardNote: `Curator override applied: ${trimmedOverride}`,
      overrideReason: trimmedOverride,
      strikeGovernor,
      ownedSounds,
      liveSoundUrls,
      unliveSounds,
      finishingAssetUris,
    };
  }

  // 3. No owned elements in clip -> deliver with note
  if (ownedSounds.length === 0) {
    return {
      generationId,
      gear,
      status: 'deliver',
      deliverClipMp4: true,
      deliverClubWav: true,
      deliverFinishingAssets: gear2FinishingExempt,
      gear2FinishingExempt,
      holdReason: null,
      cardNote: 'No owned sound in this clip.',
      overrideReason: null,
      strikeGovernor,
      ownedSounds,
      liveSoundUrls,
      unliveSounds,
      finishingAssetUris,
    };
  }

  // 4. All carried owned elements have live_on_tiktok Official Sounds -> deliver
  if (unliveSounds.length === 0) {
    return {
      generationId,
      gear,
      status: 'deliver',
      deliverClipMp4: true,
      deliverClubWav: true,
      deliverFinishingAssets: gear2FinishingExempt,
      gear2FinishingExempt,
      holdReason: null,
      cardNote: null,
      overrideReason: null,
      strikeGovernor,
      ownedSounds,
      liveSoundUrls,
      unliveSounds,
      finishingAssetUris,
    };
  }

  // 5. At least one owned element lacks a live sound -> HOLD TikTok delivery
  //    Gear 2 finishing assets (project.rpp / stems.zip) remain EXPLICITLY deliverable.
  const statusList = unliveSounds.map((s) => s.status).join(', ');
  return {
    generationId,
    gear,
    status: 'held',
    deliverClipMp4: false,
    deliverClubWav: false,
    deliverFinishingAssets: gear2FinishingExempt,
    gear2FinishingExempt,
    holdReason: `HOLD — Official Sound not live (status: ${statusList})`,
    cardNote: gear2FinishingExempt
      ? 'TikTok clip held until Official Sound is live; Gear 2 finishing assets (project.rpp / stems.zip) are unlocked below.'
      : null,
    overrideReason: null,
    strikeGovernor,
    ownedSounds,
    liveSoundUrls,
    unliveSounds,
    finishingAssetUris,
  };
}

// --- 3. WhisperX Kinetic Captions & Safe FFmpeg Builder (§9.3) ---

export interface SafeZoneBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface WhisperWord {
  word: string;
  start_ms?: number;
  end_ms?: number;
  /** Compatibility with `song_lyrics.words` (`{ t_ms, word, conf }`). */
  t_ms?: number;
  conf?: number;
}

interface NormalizedWord {
  word: string;
  startMs: number;
  endMs: number;
}

export function parseSafeZoneBox(raw?: string | SafeZoneBox | null): SafeZoneBox {
  if (raw && typeof raw === 'object') {
    const x = Math.max(0, Math.min(1000, Math.round(raw.x)));
    const y = Math.max(0, Math.min(1800, Math.round(raw.y)));
    const width = Math.max(100, Math.min(1080 - x, Math.round(raw.width)));
    const height = Math.max(100, Math.min(1920 - y, Math.round(raw.height)));
    return { x, y, width, height };
  }
  if (typeof raw === 'string' && raw.trim().length > 0) {
    const parts = raw.split(',').map((p) => Number(p.trim()));
    if (parts.length === 4 && parts.every((n) => Number.isFinite(n) && n >= 0)) {
      return parseSafeZoneBox({
        x: parts[0]!,
        y: parts[1]!,
        width: parts[2]!,
        height: parts[3]!,
      });
    }
  }
  return { ...DEFAULT_SAFE_ZONE_BOX };
}

function formatAssTimestamp(ms: number): string {
  const clamped = Math.max(0, Math.round(ms));
  const totalCentis = Math.floor(clamped / 10);
  const cs = totalCentis % 100;
  const totalSec = Math.floor(totalCentis / 100);
  const sec = totalSec % 60;
  const totalMin = Math.floor(totalSec / 60);
  const min = totalMin % 60;
  const hours = Math.floor(totalMin / 60);
  return `${hours}:${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

function sanitizeAssWord(raw: string): string {
  return raw
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[{}\\]/g, '')
    .trim();
}

function normalizeWhisperWords(words: readonly WhisperWord[]): NormalizedWord[] {
  const cleaned: NormalizedWord[] = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    const text = sanitizeAssWord(w.word);
    if (!text) continue;
    const rawStart = w.start_ms ?? w.t_ms ?? 0;
    const startMs = Math.max(0, Math.round(rawStart));
    const nextRawStart = words[i + 1]?.start_ms ?? words[i + 1]?.t_ms;
    const fallbackEnd =
      nextRawStart !== undefined && nextRawStart > startMs
        ? Math.min(startMs + 800, Math.round(nextRawStart))
        : startMs + 350;
    const rawEnd = w.end_ms !== undefined ? Math.round(w.end_ms) : fallbackEnd;
    const endMs = Math.max(startMs + 60, rawEnd);
    cleaned.push({ word: text, startMs, endMs });
  }
  return cleaned.sort((a, b) => a.startMs - b.startMs);
}

/**
 * Generates a valid Advanced SubStation Alpha (`.ass`) subtitle script for `libass`
 * with kinetic word-by-word highlight cues positioned inside `safeZoneBox`.
 * Highlights the active word and applies punchier styling at/after `dropStartMs`.
 */
export function generateAssSubtitles(
  words: readonly WhisperWord[],
  dropStartMs: number | null | undefined,
  safeZoneBox?: SafeZoneBox | string,
): string {
  const box = parseSafeZoneBox(safeZoneBox);
  const normalized = normalizeWhisperWords(words);

  const marginL = box.x;
  const marginR = Math.max(0, 1080 - (box.x + box.width));
  // Bottom-center inside the safe zone box (Alignment = 2)
  const marginV = Math.max(80, 1920 - (box.y + box.height) + 60);

  const headerLines = [
    '[Script Info]',
    'Title: WFDJ Kinetic Captions',
    'ScriptType: v4.00+',
    'PlayResX: 1080',
    'PlayResY: 1920',
    'WrapStyle: 2',
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Kinetic,DejaVu Sans,68,&H00FFFFFF,&H0000E5FF,&H00000000,&H80000000,-1,0,0,0,100,100,0,0,1,5,2,2,${marginL},${marginR},${marginV},1`,
    `Style: DropKinetic,DejaVu Sans,78,&H00FFFFFF,&H0000D4FF,&H00000000,&H90000000,-1,0,0,0,105,105,1,0,1,6,3,2,${marginL},${marginR},${marginV},1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ];

  // Group into 2-4 word phrases, splitting across drop boundary or pauses > 1200 ms
  const phrases: NormalizedWord[][] = [];
  let current: NormalizedWord[] = [];
  const dropMs =
    typeof dropStartMs === 'number' && Number.isFinite(dropStartMs) && dropStartMs > 0
      ? dropStartMs
      : null;

  for (const w of normalized) {
    const prev = current[current.length - 1];
    const crossesDrop =
      dropMs !== null && prev !== undefined && prev.endMs <= dropMs && w.startMs >= dropMs;
    const longGap = prev !== undefined && w.startMs - prev.endMs > 1200;
    const sentenceEnd = prev !== undefined && /[.!?]$/.test(prev.word);

    if (current.length >= 4 || crossesDrop || longGap || sentenceEnd) {
      if (current.length > 0) phrases.push(current);
      current = [w];
    } else {
      current.push(w);
    }
  }
  if (current.length > 0) phrases.push(current);

  const eventLines: string[] = [];
  for (const phrase of phrases) {
    for (let idx = 0; idx < phrase.length; idx++) {
      const active = phrase[idx]!;
      const next = phrase[idx + 1];
      const cueStart = active.startMs;
      const cueEnd = next ? Math.max(cueStart + 40, Math.min(active.endMs, next.startMs)) : active.endMs;
      const isDrop = dropMs !== null && cueStart >= dropMs;
      const style = isDrop ? 'DropKinetic' : 'Kinetic';

      const renderedWords = phrase.map((item, j) => {
        const display = item.word.toUpperCase();
        if (j === idx) {
          const highlightColor = isDrop ? '&H0000D4FF&' : '&H0000F0FF&';
          return `{\\c${highlightColor}\\fscx110\\fscy110}${display}{\\r}`;
        }
        return display;
      });

      eventLines.push(
        `Dialogue: 0,${formatAssTimestamp(cueStart)},${formatAssTimestamp(cueEnd)},${style},,0,0,0,,${renderedWords.join(' ')}`,
      );
    }
  }

  return `${[...headerLines, ...eventLines].join('\n')}\n`;
}

/**
 * Clamps b-roll seek offset safely to `[0, max(0, brollDurationMs - audioDurationMs)]`
 * so `action_ms < drop_start_ms` or missing timestamps NEVER produce a negative seek (§9.3).
 */
export function clampBrollSeekMs(
  actionMs: number | null | undefined,
  dropStartMs: number | null | undefined,
  brollDurationMs: number,
  audioDurationMs: number,
): number {
  const safeBroll = Number.isFinite(brollDurationMs) ? Math.max(0, brollDurationMs) : 0;
  const safeAudio = Number.isFinite(audioDurationMs) ? Math.max(0, audioDurationMs) : 0;
  const maxSeek = Math.max(0, safeBroll - safeAudio);

  if (actionMs === null || actionMs === undefined || !Number.isFinite(actionMs)) {
    return 0;
  }
  const drop = dropStartMs !== null && dropStartMs !== undefined && Number.isFinite(dropStartMs)
    ? Math.max(0, dropStartMs)
    : 0;
  const rawSeek = Math.round(actionMs - drop);
  return Math.max(0, Math.min(maxSeek, rawSeek));
}

export interface BrollVariation {
  mirror: boolean;
  zoomScale: number;
  panOffsetXRatio: number;
  contrast: number;
  saturation: number;
  brightness: number;
}

export function deriveBrollVariation(seed: string): BrollVariation {
  const hashHex = sha256Hex(`broll_var:${seed}`);
  const b0 = Number.parseInt(hashHex.slice(0, 2), 16);
  const b1 = Number.parseInt(hashHex.slice(2, 4), 16);
  const b2 = Number.parseInt(hashHex.slice(4, 6), 16);
  const b3 = Number.parseInt(hashHex.slice(6, 8), 16);
  const b4 = Number.parseInt(hashHex.slice(8, 10), 16);

  return {
    mirror: (b0 & 1) === 1,
    zoomScale: Number((1.02 + (b1 / 255) * 0.04).toFixed(3)), // 1.02..1.06 subtle crop
    panOffsetXRatio: Number(((b2 / 255) * 0.8 + 0.1).toFixed(3)), // 0.1..0.9 crop pan
    contrast: Number((0.97 + (b3 / 255) * 0.08).toFixed(3)), // 0.97..1.05
    saturation: Number((0.96 + (b4 / 255) * 0.1).toFixed(3)), // 0.96..1.06
    brightness: Number((((b0 >> 4) / 15) * 0.04 - 0.02).toFixed(3)), // -0.02..+0.02
  };
}

function assertSafeFilterPath(filePath: string, label: string): string {
  if (!filePath || typeof filePath !== 'string') {
    throw new Error(`${label} must be a non-empty path`);
  }
  if (/[\r\n\0;'"`]/.test(filePath)) {
    throw new Error(`Unsafe characters in ${label}: '${filePath}'`);
  }
  return filePath;
}

/**
 * Escapes a filesystem path for FFmpeg filter option values (POSIX & Windows safe).
 */
export function escapeFfmpegFilterPath(filePath: string): string {
  return filePath
    .replace(/\\/g, '/')
    .replace(/:/g, '\\:')
    .replace(/,/g, '\\,')
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]');
}

export interface BuildVideoPrepFiltergraphOptions {
  mode: 'broll' | 'still_waveform';
  audioInputPath: string;
  videoInputPath?: string;
  stillImagePath?: string;
  hookTextFilePath: string;
  assSubtitlePath?: string | null;
  fontFile?: string;
  safeZoneBox?: SafeZoneBox | string;
  actionMs?: number | null;
  dropStartMs?: number | null;
  brollDurationMs?: number;
  audioDurationMs: number;
  variationSeed?: string;
  variationOverride?: Partial<BrollVariation>;
  fullOutputPath: string;
  previewOutputPath: string;
}

export interface VideoPrepFiltergraphResult {
  mode: 'broll' | 'still_waveform';
  brollSeekMs: number;
  variation: BrollVariation | null;
  filterComplex: string;
  videoOutputLabel: string;
  fullArgs: string[];
  previewArgs: string[];
}

/**
 * Builds the hardened FFmpeg filtergraph and CLI argument vectors for both:
 * - full 1080×1920 `clip.mp4` (`libx264 -crf 18 -pix_fmt yuv420p -movflags +faststart`, `aac -b:a 256k`)
 * - compact 720×1280 `clip_preview.mp4` (~5–8 MB for Slack Free 5 GB safety)
 *
 * SECURITY: Hook text is ALWAYS read via `drawtext=textfile=<path>:expansion=none`
 * with a pinned font file — untrusted strings are NEVER interpolated inline.
 */
export function buildVideoPrepFiltergraph(
  opts: BuildVideoPrepFiltergraphOptions,
): VideoPrepFiltergraphResult {
  const box = parseSafeZoneBox(opts.safeZoneBox);
  const hookPath = assertSafeFilterPath(opts.hookTextFilePath, 'hookTextFilePath');
  const fontPath = assertSafeFilterPath(opts.fontFile ?? DEFAULT_DRAWTEXT_FONT_FILE, 'fontFile');
  const escapedHookPath = escapeFfmpegFilterPath(hookPath);
  const escapedFontPath = escapeFfmpegFilterPath(fontPath);

  const escapedAssPath = opts.assSubtitlePath
    ? escapeFfmpegFilterPath(assertSafeFilterPath(opts.assSubtitlePath, 'assSubtitlePath'))
    : null;

  const hookY = Math.min(box.y + 40, box.y + box.height - 120);
  const drawtextFilter = [
    `drawtext=fontfile=${escapedFontPath}`,
    `textfile=${escapedHookPath}`,
    'expansion=none',
    'fontsize=56',
    'fontcolor=white',
    'borderw=4',
    'bordercolor=black@0.85',
    'box=1',
    'boxcolor=black@0.45',
    'boxborderw=18',
    `x=max(${box.x}\\,min((w-text_w)/2\\,${box.x + box.width}-text_w))`,
    `y=${hookY}`,
  ].join(':');

  const chains: string[] = [];
  let brollSeekMs = 0;
  let variation: BrollVariation | null = null;
  let currentLabel = '[vbase]';

  if (opts.mode === 'broll') {
    brollSeekMs = clampBrollSeekMs(
      opts.actionMs,
      opts.dropStartMs,
      opts.brollDurationMs ?? opts.audioDurationMs,
      opts.audioDurationMs,
    );
    const derived = deriveBrollVariation(opts.variationSeed ?? opts.fullOutputPath);
    variation = { ...derived, ...(opts.variationOverride ?? {}) };

    const scaledW = Math.round(1080 * variation.zoomScale);
    const scaledH = Math.round(1920 * variation.zoomScale);
    const panX = Math.round((scaledW - 1080) * variation.panOffsetXRatio);
    const panY = Math.round((scaledH - 1920) * 0.5);

    const brollFilters = [
      `scale=${scaledW}:${scaledH}:force_original_aspect_ratio=increase`,
      `crop=1080:1920:${panX}:${panY}`,
      ...(variation.mirror ? ['hflip'] : []),
      `eq=contrast=${variation.contrast}:saturation=${variation.saturation}:brightness=${variation.brightness}`,
      'fps=30',
      'setsar=1',
      'format=yuv420p',
    ];
    chains.push(`[0:v]${brollFilters.join(',')}${currentLabel}`);
  } else {
    // Fallback: branded still (`pod/assets/still.png`) with `showwaves` audio waveform
    const waveHeight = 260;
    const waveY = Math.min(box.y + box.height - waveHeight - 20, 1020);
    chains.push(
      `[0:v]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,fps=30,setsar=1,format=rgba[bg]`,
    );
    chains.push(
      `[1:a]showwaves=s=${box.width}x${waveHeight}:mode=cline:rate=30:colors=0x00E5FF@0.9[waves]`,
    );
    chains.push(`[bg][waves]overlay=x=${box.x}:y=${waveY}:shortest=1,format=yuv420p${currentLabel}`);
  }

  // Apply safe `drawtext=textfile=...:expansion=none`
  chains.push(`${currentLabel}${drawtextFilter}[vhook]`);
  currentLabel = '[vhook]';

  // Apply optional WhisperX kinetic captions via libass
  if (escapedAssPath) {
    chains.push(`${currentLabel}ass=${escapedAssPath}[vsub]`);
    currentLabel = '[vsub]';
  }

  // Split into full 1080p output and compact 720p preview output
  const filterComplex = chains.join(';');
  const videoInput =
    opts.mode === 'broll'
      ? (opts.videoInputPath ?? '')
      : (opts.stillImagePath ?? DEFAULT_STILL_IMAGE_PATH);

  const inputArgs: string[] = ['-y'];
  if (opts.mode === 'broll') {
    if (brollSeekMs > 0) {
      inputArgs.push('-ss', (brollSeekMs / 1000).toFixed(3));
    }
    inputArgs.push('-i', videoInput);
  } else {
    inputArgs.push('-loop', '1', '-i', videoInput);
  }
  inputArgs.push('-i', opts.audioInputPath);

  const fullArgs = [
    ...inputArgs,
    '-filter_complex',
    filterComplex,
    '-map',
    currentLabel,
    '-map',
    '1:a',
    '-shortest',
    '-c:v',
    'libx264',
    '-preset',
    'medium',
    '-crf',
    '18',
    '-pix_fmt',
    'yuv420p',
    '-movflags',
    '+faststart',
    '-c:a',
    'aac',
    '-b:a',
    '256k',
    opts.fullOutputPath,
  ];

  // Compact 720p preview (~5-8 MB for Slack Free 5 GB safety)
  const previewFilterComplex = `${filterComplex};${currentLabel}scale=720:1280:flags=lanczos,format=yuv420p[vprev]`;
  const previewArgs = [
    ...inputArgs,
    '-filter_complex',
    previewFilterComplex,
    '-map',
    '[vprev]',
    '-map',
    '1:a',
    '-shortest',
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '26',
    '-maxrate',
    '1600k',
    '-bufsize',
    '3200k',
    '-pix_fmt',
    'yuv420p',
    '-movflags',
    '+faststart',
    '-c:a',
    'aac',
    '-b:a',
    '128k',
    opts.previewOutputPath,
  ];

  return {
    mode: opts.mode,
    brollSeekMs,
    variation,
    filterComplex,
    videoOutputLabel: currentLabel,
    fullArgs,
    previewArgs,
  };
}

// --- 4. OCR Validation & Sound Screenshot Reminder (§9.4) ---

export interface StatSnapshotReference {
  views?: number | null;
  likes?: number | null;
  comments?: number | null;
  shares?: number | null;
  saves?: number | null;
  sound_videos?: number | null;
  capturedAt?: Date | string | null;
}

export interface OcrValidationOptions {
  minConfidence?: number;
  viewRoundingTolerancePct?: number;
  nonViewDownwardDriftPct?: number;
  maxApiDivergencePct?: number;
}

export interface OcrValidationResult {
  ok: boolean;
  reasons: string[];
  requiresManualEntry: boolean;
  warnings: string[];
}

/**
 * Parses TikTok abbreviated counts such as `'12.4K'`, `'1.2M'`, `'3,450'` into integers.
 */
export function parseAbbreviatedCount(input: string | number | null | undefined): number | null {
  if (input === null || input === undefined) return null;
  if (typeof input === 'number') {
    return Number.isFinite(input) && input >= 0 ? Math.round(input) : null;
  }
  const trimmed = input.trim().replace(/,/g, '');
  const match = /^(\d+(?:\.\d+)?)\s*([kmb])?$/i.exec(trimmed);
  if (!match) return null;
  const num = Number(match[1]);
  if (!Number.isFinite(num) || num < 0) return null;
  const suffix = (match[2] ?? '').toLowerCase();
  const mult = suffix === 'b' ? 1_000_000_000 : suffix === 'm' ? 1_000_000 : suffix === 'k' ? 1_000 : 1;
  return Math.round(num * mult);
}

/**
 * Validates Gemini Vision OCR output per WFDJ-PRD.md §9.4:
 * - Rejects `confidence < 0.80`
 * - Rejects if all metrics are null
 * - Allows TikTok `K`/`M` display rounding tolerance (up to 5% downward on `views`)
 * - Allows up to 5% downward drift on non-view metrics (`likes`, `comments`, `shares`,
 *   `saves`, `sound_videos`) from unlikes/unsaves/bot purges
 * - Rejects `> 25%` divergence between OCR `views` and `latestApiSnapshot.views`
 */
export function validateOcrResult(
  ocr: OcrStatsResult,
  prevSnapshot?: StatSnapshotReference | null,
  latestApiSnapshot?: StatSnapshotReference | null,
  opts: OcrValidationOptions = {},
): OcrValidationResult {
  const minConfidence = opts.minConfidence ?? OCR_MIN_CONFIDENCE;
  const viewRoundingTol = opts.viewRoundingTolerancePct ?? OCR_ROUNDING_TOLERANCE_PCT;
  const nonViewDriftTol = opts.nonViewDownwardDriftPct ?? OCR_NON_VIEW_DRIFT_PCT;
  const maxApiDivergence = opts.maxApiDivergencePct ?? OCR_API_DIVERGENCE_MAX_PCT;

  const reasons: string[] = [];
  const warnings: string[] = [];

  if (!Number.isFinite(ocr.confidence) || ocr.confidence < minConfidence) {
    reasons.push(
      `OCR confidence ${ocr.confidence.toFixed(2)} is below minimum ${minConfidence.toFixed(2)}`,
    );
  }

  const hasAnyMetric =
    ocr.views !== null ||
    ocr.likes !== null ||
    ocr.comments !== null ||
    ocr.shares !== null ||
    ocr.saves !== null ||
    ocr.sound_videos !== null;

  if (!hasAnyMetric) {
    reasons.push('No numeric metrics extracted from screenshot');
  }

  // Compare against previous snapshot
  if (prevSnapshot) {
    if (
      ocr.views !== null &&
      prevSnapshot.views !== null &&
      prevSnapshot.views !== undefined &&
      prevSnapshot.views > 0
    ) {
      const minAllowedViews = prevSnapshot.views * (1 - viewRoundingTol);
      if (ocr.views < minAllowedViews) {
        const dropPct = (((prevSnapshot.views - ocr.views) / prevSnapshot.views) * 100).toFixed(1);
        reasons.push(
          `OCR views (${ocr.views}) dropped ${dropPct}% below previous snapshot (${prevSnapshot.views}), exceeding ${(viewRoundingTol * 100).toFixed(0)}% K/M rounding tolerance`,
        );
      } else if (ocr.views < prevSnapshot.views) {
        warnings.push(
          `OCR views (${ocr.views}) slightly below previous (${prevSnapshot.views}) within ${(viewRoundingTol * 100).toFixed(0)}% K/M rounding tolerance`,
        );
      }
    }

    const nonViewKeys = ['likes', 'comments', 'shares', 'saves', 'sound_videos'] as const;
    for (const key of nonViewKeys) {
      const currVal = ocr[key];
      const prevVal = prevSnapshot[key];
      if (currVal !== null && prevVal !== null && prevVal !== undefined && prevVal > 0) {
        const minAllowed = prevVal * (1 - nonViewDriftTol);
        if (currVal < minAllowed) {
          const dropPct = (((prevVal - currVal) / prevVal) * 100).toFixed(1);
          reasons.push(
            `OCR ${key} (${currVal}) dropped ${dropPct}% below previous (${prevVal}), exceeding ${(nonViewDriftTol * 100).toFixed(0)}% downward drift tolerance`,
          );
        } else if (currVal < prevVal) {
          warnings.push(
            `OCR ${key} (${currVal}) drifted slightly below previous (${prevVal}) within ${(nonViewDriftTol * 100).toFixed(0)}% tolerance`,
          );
        }
      }
    }
  }

  // Compare views against latest Display API snapshot
  if (
    ocr.views !== null &&
    latestApiSnapshot?.views !== null &&
    latestApiSnapshot?.views !== undefined &&
    latestApiSnapshot.views > 0
  ) {
    const apiViews = latestApiSnapshot.views;
    const divergence = Math.abs(ocr.views - apiViews) / apiViews;
    if (divergence > maxApiDivergence) {
      reasons.push(
        `OCR views (${ocr.views}) diverges ${(divergence * 100).toFixed(1)}% from Display API views (${apiViews}), exceeding ${(maxApiDivergence * 100).toFixed(0)}% threshold`,
      );
    }
  }

  const ok = reasons.length === 0;
  return {
    ok,
    reasons,
    requiresManualEntry: !ok,
    warnings,
  };
}

export interface ActiveOfficialSoundReminderItem {
  id: string;
  title: string | null;
  tiktokSoundUrl: string | null;
  lastFanVideos?: number | null;
}

export interface SoundScreenshotReminderResult {
  shouldSend: boolean;
  weekdayName: string;
  text: string;
  blocks: Record<string, unknown>[];
}

const WEEKDAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

/**
 * Builds the Tue/Fri `#wfdj-stats` reminder for active Official Sound video-count
 * screenshots so `sound_velocity_ok` has fresh data (§9.4).
 */
export function buildSoundScreenshotReminder(
  activeSounds: readonly ActiveOfficialSoundReminderItem[],
  now: Date = new Date(),
  opts: { tz?: string; force?: boolean } = {},
): SoundScreenshotReminderResult {
  const tz = opts.tz ?? 'America/Chicago';
  const local = getLocalParts(now, tz);
  const isTueOrFri = local.weekday === 2 || local.weekday === 5;
  const weekdayName = WEEKDAY_NAMES[local.weekday] ?? 'Day';
  const shouldSend = (opts.force || isTueOrFri) && activeSounds.length > 0;

  const lines = activeSounds.map((s) => {
    const label = s.title ?? `Sound ${s.id.slice(0, 8)}`;
    const link = s.tiktokSoundUrl ? ` (<${s.tiktokSoundUrl}|TikTok Sound>)` : '';
    const lastCount =
      s.lastFanVideos !== null && s.lastFanVideos !== undefined
        ? ` — last count: ${s.lastFanVideos}`
        : '';
    return `• *${label}* \`${s.id.slice(0, 8)}\`${link}${lastCount}`;
  });

  const text =
    `[${weekdayName}] Official Sound screenshot reminder: drop TikTok sound-page screenshots in #wfdj-stats for ${activeSounds.length} active sound(s) so sound velocity stays fresh.`;

  const blocks: Record<string, unknown>[] = [
    {
      type: 'header',
      text: {
        type: 'plain_text',
        text: `Official Sound Count Reminder (${weekdayName})`,
      },
    },
    {
      type: 'section',
      text: {
        type: 'mrkdwn',
        text:
          `Drop TikTok sound-page screenshots in this channel to refresh \`fan_videos\` velocity:\n` +
          lines.join('\n'),
      },
    },
    {
      type: 'actions',
      elements: activeSounds.slice(0, 5).map((s) => ({
        type: 'button',
        action_id: 'stats_add_screenshot',
        text: {
          type: 'plain_text',
          text: `OCR ${(s.title ?? s.id.slice(0, 8)).slice(0, 20)}`,
        },
        value: JSON.stringify({ officialSoundId: s.id }),
      })),
    },
  ];

  return { shouldSend, weekdayName, text, blocks };
}

// --- 5. Slack External Upload & Generation Card Helpers (§9.3) ---

export async function uploadFileToSlackExternal(
  slack: PackagingSlackClient,
  opts: {
    channelId: string;
    threadTs?: string;
    filename: string;
    title?: string;
    bytes: Buffer;
    initialComment?: string;
    fetchImpl?: typeof fetch;
    isStub?: boolean;
  },
): Promise<{ fileId: string }> {
  const uploadMeta = await slack.files.getUploadURLExternal({
    filename: opts.filename,
    length: opts.bytes.length,
  });

  if (!opts.isStub) {
    const fetchImpl = opts.fetchImpl ?? globalThis.fetch;
    const resp = await fetchImpl(uploadMeta.upload_url, {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream' },
      body: opts.bytes,
    });
    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      throw new Error(
        `Slack external file upload POST failed (HTTP ${resp.status}): ${errText.slice(0, 200)}`,
      );
    }
  }

  await slack.files.completeUploadExternal({
    files: [{ id: uploadMeta.file_id, title: opts.title ?? opts.filename }],
    channel_id: opts.channelId,
    thread_ts: opts.threadTs,
    initial_comment: opts.initialComment,
  });

  return { fileId: uploadMeta.file_id };
}

export interface SignedDownloadLinks {
  clipMp4Url?: string;
  clubWavUrl?: string;
  stemsZipUrl?: string;
  projectRppUrl?: string;
}

export interface GenerationCardData {
  generationId: string;
  gear: 1 | 2;
  bpm: number | null;
  camelot: string | null;
  hookText: string | null;
  captionText: string | null;
  qaSummary: string;
  soloSummary: string;
  borrowedSources: string[];
  gate: PublishGateEvaluation;
  links: SignedDownloadLinks;
}

export function buildGenerationCardBlocks(
  data: GenerationCardData,
): { text: string; blocks: Record<string, unknown>[] } {
  const gateBanner =
    data.gate.status === 'held'
      ? `*${data.gate.holdReason ?? 'HOLD — Official Sound not live'}*`
      : data.gate.status === 'overridden'
        ? `*DELIVERED (Curator Override)* — ${data.gate.overrideReason ?? ''}`
        : '*READY TO POST*';

  const soundSummary =
    data.gate.ownedSounds.length === 0
      ? 'No owned sound in this clip.'
      : data.gate.ownedSounds
          .map(
            (s) =>
              `• ${s.title ?? s.ownedElementVersionId.slice(0, 8)} — \`${s.status}\`${s.tiktokSoundUrl ? ` (<${s.tiktokSoundUrl}|Official Sound>)` : ''}`,
          )
          .join('\n');

  const linkLines: string[] = [];
  if (data.links.clipMp4Url) {
    linkLines.push(`• <${data.links.clipMp4Url}|Download 1080p clip.mp4>`);
  }
  if (data.links.clubWavUrl) {
    linkLines.push(`• <${data.links.clubWavUrl}|Download club.wav>`);
  }
  if (data.links.stemsZipUrl) {
    linkLines.push(`• <${data.links.stemsZipUrl}|Download Gear 2 stems.zip>`);
  }
  if (data.links.projectRppUrl) {
    linkLines.push(`• <${data.links.projectRppUrl}|Download Gear 2 project.rpp>`);
  }

  const blocks: Record<string, unknown>[] = [
    {
      type: 'header',
      text: {
        type: 'plain_text',
        text: `Generation ${data.generationId.slice(0, 8)} (Gear ${data.gear})`,
      },
    },
    {
      type: 'section',
      text: {
        type: 'mrkdwn',
        text: [
          gateBanner,
          `*Tempo / Key:* ${data.bpm ?? '—'} BPM · ${data.camelot ?? '—'}`,
          `*QA:* ${data.qaSummary} · *Solo:* ${data.soloSummary}`,
          `*Sources:* ${data.borrowedSources.length > 0 ? data.borrowedSources.join(', ') : '100% original'}`,
          `*Owned Sound:*\n${soundSummary}`,
          ...(data.gate.cardNote ? [`_Note: ${data.gate.cardNote}_`] : []),
        ].join('\n'),
      },
    },
  ];

  if (data.captionText) {
    blocks.push({
      type: 'section',
      text: {
        type: 'mrkdwn',
        text: `*Caption (copy-paste):*\n\`\`\`${data.captionText}\`\`\``,
      },
    });
  }

  if (linkLines.length > 0) {
    blocks.push({
      type: 'section',
      text: {
        type: 'mrkdwn',
        text: `*Signed R2 Download Links (expire in 1h):*\n${linkLines.join('\n')}`,
      },
    });
  }

  if (data.gate.status !== 'held') {
    const soundStep =
      data.gate.liveSoundUrls.length > 0
        ? `Tap "Add sound" -> open ${data.gate.liveSoundUrls[0]} -> "Use this sound" (1-5% added sound, 100% original).`
        : 'Post with original clip audio (no Official Sound carried).';
    blocks.push({
      type: 'context',
      elements: [
        {
          type: 'mrkdwn',
          text: `*TikTok Posting SOP:* (1) Download 1080p \`clip.mp4\`. (2) Upload to TikTok. (3) ${soundStep} (4) Paste caption & press *Mark posted*.`,
        },
      ],
    });
  }

  const actionElements: Record<string, unknown>[] = [
    {
      type: 'button',
      action_id: 'rubric_open_grade',
      style: 'primary',
      text: { type: 'plain_text', text: 'Grade' },
      value: JSON.stringify({ targetType: 'generation', targetId: data.generationId }),
    },
    {
      type: 'button',
      action_id: 'post_mark_posted_open',
      text: { type: 'plain_text', text: 'Mark posted' },
      value: JSON.stringify({ generationId: data.generationId }),
    },
    {
      type: 'button',
      action_id: 'generation_refresh_links',
      text: { type: 'plain_text', text: 'Refresh download links' },
      value: JSON.stringify({ generationId: data.generationId }),
    },
    {
      type: 'button',
      action_id: 'stats_add_screenshot',
      text: { type: 'plain_text', text: 'Add stats screenshot' },
      value: JSON.stringify({ generationId: data.generationId }),
    },
  ];

  if (data.gate.status === 'held' && !data.gate.strikeGovernor.paused) {
    actionElements.push({
      type: 'button',
      action_id: 'publish_gate_override_open',
      style: 'danger',
      text: { type: 'plain_text', text: 'Override and deliver' },
      value: JSON.stringify({ generationId: data.generationId }),
    });
  }

  blocks.push({
    type: 'actions',
    elements: actionElements,
  });

  const text = `Generation ${data.generationId.slice(0, 8)} (Gear ${data.gear}): ${data.gate.status}${data.gate.holdReason ? ` — ${data.gate.holdReason}` : ''}`;
  return { text, blocks };
}

// --- 6. Payload Zod Schemas ---

const videoPrepPayloadSchema = z.object({
  generation_id: z.string().min(1),
  broll_media_object_id: z.string().min(1).nullable().optional(),
});

const deliverGenerationPayloadSchema = z.object({
  generation_id: z.string().min(1),
  trigger: z.enum(['sound_live', 'curator_override', 'refresh_links']).optional(),
  refresh_links_only: z.boolean().optional(),
  override_reason: z.string().nullable().optional(),
  actor_id: z.string().nullable().optional(),
  official_sound_id: z.string().nullable().optional(),
});

const soundStatusCheckPayloadSchema = z.object({
  run_date: z.string().optional(),
});

const statsPullPayloadSchema = z.object({
  mode: z.enum(['nightly_reconcile', 'post_horizon']).optional(),
  chain_nightly: z.boolean().optional(),
  platform: z.enum(['tiktok', 'instagram_reels', 'youtube_shorts']).optional().default('tiktok'),
  post_id: z.string().nullable().optional(),
  horizon: z.enum(['24h', '72h', '7d']).nullable().optional(),
  horizon_hours: z.coerce.number().int().positive().nullable().optional(),
  scheduled_for: z.string().nullable().optional(),
});

const ocrStatsPayloadSchema = z.object({
  scope: z.enum(['post', 'sound']),
  post_id: z.string().nullable().optional(),
  official_sound_id: z.string().nullable().optional(),
  slack_file_id: z.string().optional(),
  evidence_uri: z.string().nullable().optional(),
  slack_url_private: z.string().nullable().optional(),
  url_private: z.string().nullable().optional(),
  mime_type: z.string().optional(),
  slack_channel_id: z.string().nullable().optional(),
  channel_id: z.string().nullable().optional(),
  slack_thread_ts: z.string().nullable().optional(),
  thread_ts: z.string().nullable().optional(),
});

// --- Internal Helpers ---

interface FullGenerationRow {
  id: string;
  gear: number | null;
  commercial_track: CommercialTrack;
  master_club_uri: string | null;
  master_stream_uri: string | null;
  project_uri: string | null;
  stems_export_uri: string | null;
  video_uri: string | null;
  duration_ms: number | null;
  drop_start_ms: number | null;
  hook_text: string | null;
  caption_text: string | null;
  bpm: number | string | null;
  camelot: string | null;
  qa_report: Record<string, unknown> | null;
  publish_gate_status: PublishGateStatus;
  slack_channel_id: string | null;
  slack_message_ts: string | null;
  parent_song_id: string | null;
  prompt: string | null;
}

function summarizeQaReport(qa: Record<string, unknown> | null): {
  qaSummary: string;
  soloSummary: string;
} {
  if (!qa) {
    return { qaSummary: 'pending', soloSummary: 'n/a' };
  }
  const passed = qa.passed === true ? 'PASS' : 'CHECK';
  const club = (qa.master as Record<string, unknown> | undefined)?.club as
    | Record<string, unknown>
    | undefined;
  const lufs = typeof club?.lufs_i === 'number' ? `${club.lufs_i.toFixed(1)} LUFS` : '';
  const tp =
    typeof club?.true_peak_dbtp === 'number' ? `${club.true_peak_dbtp.toFixed(1)} dBTP` : '';
  const qaSummary = [passed, lufs, tp].filter(Boolean).join(' · ');

  const solo = qa.owned_solo as
    | { measured_sec?: number | null; ok?: boolean }
    | undefined;
  const soloSummary =
    solo && typeof solo.measured_sec === 'number'
      ? `${solo.measured_sec.toFixed(1)}s (${solo.ok ? 'ok' : 'short'})`
      : 'n/a';

  return { qaSummary, soloSummary };
}

function createDefaultFfmpegRunner(isStub: boolean): FfmpegRunner {
  return async (input: FfmpegEncodeInput): Promise<void> => {
    if (isStub) {
      const tag = input.variant === 'preview_720p' ? 'WFDJ_STUB_MP4_720P' : 'WFDJ_STUB_MP4_1080P';
      await writeFile(
        input.outputPath,
        Buffer.from(`${tag}:${sha256Hex(input.args.join(' ')).slice(0, 16)}`, 'utf8'),
      );
      return;
    }
    await execFileAsync('ffmpeg', input.args, { maxBuffer: 10 * 1024 * 1024 });
  };
}

function createDefaultSlackFileDownloader(isStub: boolean): SlackFileDownloader {
  return async (urlPrivate: string, botToken: string) => {
    if (isStub) {
      return {
        bytes: Buffer.from(`STUB_SCREENSHOT:${urlPrivate}`, 'utf8'),
        mimeType: 'image/png',
      };
    }
    const resp = await fetch(urlPrivate, {
      method: 'GET',
      headers: { authorization: `Bearer ${botToken}` },
    });
    if (!resp.ok) {
      throw new RetryableJobError(
        `Slack file download failed (HTTP ${resp.status})`,
        { failReason: 'slack_file_download_failed' },
      );
    }
    const mimeType = resp.headers.get('content-type') ?? 'image/png';
    const ab = await resp.arrayBuffer();
    return { bytes: Buffer.from(ab), mimeType };
  };
}

async function mintDeliverableLinks(
  mediaStore: MediaStore,
  gen: Pick<
    FullGenerationRow,
    'video_uri' | 'master_club_uri' | 'project_uri' | 'stems_export_uri'
  >,
  gate: PublishGateEvaluation,
  expiresInSec: number,
): Promise<SignedDownloadLinks> {
  const links: SignedDownloadLinks = {};
  if (gate.deliverClipMp4 && gen.video_uri) {
    links.clipMp4Url = await mediaStore.presignGet(gen.video_uri, { expiresInSec });
  }
  if (gate.deliverClubWav && gen.master_club_uri) {
    links.clubWavUrl = await mediaStore.presignGet(gen.master_club_uri, { expiresInSec });
  }
  if (gate.deliverFinishingAssets) {
    if (gen.stems_export_uri) {
      links.stemsZipUrl = await mediaStore.presignGet(gen.stems_export_uri, { expiresInSec });
    }
    if (gen.project_uri) {
      links.projectRppUrl = await mediaStore.presignGet(gen.project_uri, { expiresInSec });
    }
  }
  return links;
}

// --- 7. Main Handler Factory (`createPackagingHandlers`) ---

export function createPackagingHandlers(deps: PackagingHandlerDeps): PackagingHandlers {
  const now = deps.now ?? (() => new Date());
  const ffmpegRunner = deps.ffmpegRunner ?? createDefaultFfmpegRunner(deps.cfg.WFDJ_STUB);
  const downloadSlackFile =
    deps.downloadSlackFile ?? createDefaultSlackFileDownloader(deps.cfg.WFDJ_STUB);
  const signedLinkTtlSec = deps.signedLinkTtlSec ?? DEFAULT_SIGNED_LINK_TTL_SEC;

  // =========================================================================
  // Handler 1: `video_prep` (§9.3)
  // =========================================================================
  const video_prep: JobHandler = async (ctx: JobContext) => {
    if (ctx.job.payload.operation === 'prepare_broll') {
      if (!deps.slack.chat.postEphemeral) throw new Error('Private Slack delivery is not configured');
      return prepareBroll(ctx, {pool: deps.pool as import('pg').default.Pool, mediaStore:deps.mediaStore, bucket:deps.cfg.R2_BUCKET_MEDIA, postEphemeral:deps.slack.chat.postEphemeral});
    }
    if (ctx.job.payload.operation === 'register_broll') {
      const result = await registerBroll(ctx, {pool: deps.pool as import('pg').default.Pool, mediaStore: deps.mediaStore, bucket: deps.cfg.R2_BUCKET_MEDIA});
      if (!result.duplicate && ctx.job.slack_channel_id) await deps.slack.chat.postMessage({
        channel: ctx.job.slack_channel_id, text: `B-roll validated and registered (media ${String(result.media_object_id)}).`,
      }).catch(err => deps.logger.warn('broll_registration_notification_failed', {err}));
      return result;
    }
    const db = ctx.pool ?? deps.pool;
    const payload = videoPrepPayloadSchema.parse(ctx.job.payload);
    const generationId = payload.generation_id;

    await ctx.progress('loading_generation');

    const genRes = await db.query<FullGenerationRow>(
      `SELECT id, gear, commercial_track, master_club_uri, master_stream_uri,
              project_uri, stems_export_uri, video_uri, duration_ms, drop_start_ms,
              hook_text, caption_text, bpm, camelot, qa_report, publish_gate_status,
              slack_channel_id, slack_message_ts, parent_song_id, prompt
         FROM generations
        WHERE id = $1`,
      [generationId],
    );
    const gen = genRes.rows[0];
    if (!gen) {
      throw new NonRetryableJobError(
        `Generation '${generationId}' not found`,
        'generation_not_found',
      );
    }

    const audioUri = gen.master_club_uri ?? gen.master_stream_uri;
    if (!audioUri) {
      throw new NonRetryableJobError(
        `Generation '${generationId}' has no master_club_uri or master_stream_uri`,
        'missing_audio_master',
      );
    }

    const audioDurationMs = gen.duration_ms ?? 30_000;

    // Fetch borrowed sources & lyric song IDs from clip_elements
    const elemRes = await db.query<{
      song_id: string | null;
      role: string;
      title: string | null;
      artist: string | null;
    }>(
      `SELECT ce.song_id, ce.role, s.title, s.artist
         FROM clip_elements ce
         LEFT JOIN songs s ON s.id = ce.song_id
        WHERE ce.generation_id = $1`,
      [generationId],
    );
    const borrowedSources = elemRes.rows
      .filter((r) => r.role === 'borrowed' && (r.title || r.artist))
      .map((r) => [r.artist, r.title].filter(Boolean).join(' — '));

    const vocalSongIds = Array.from(
      new Set(
        [
          ...elemRes.rows.map((r) => r.song_id).filter((id): id is string => Boolean(id)),
          ...(gen.parent_song_id ? [gen.parent_song_id] : []),
        ],
      ),
    );

    // Load WhisperX word timings if available
    let words: WhisperWord[] = [];
    if (vocalSongIds.length > 0) {
      const lyrRes = await db.query<{ words: unknown }>(
        `SELECT words
           FROM song_lyrics
          WHERE song_id = ANY($1::uuid[])
          ORDER BY created_at DESC
          LIMIT 1`,
        [vocalSongIds],
      );
      const rawWords = lyrRes.rows[0]?.words;
      if (Array.isArray(rawWords)) {
        words = rawWords as WhisperWord[];
      }
    }

    // Select LRU b-roll (`ORDER BY last_used_at ASC NULLS FIRST`) and stamp `last_used_at`
    interface BrollRow {
      id: string;
      uri: string;
      metadata: { duration_ms?: number; action_ms?: number } | null;
    }

    let broll: BrollRow | null = null;
    if (payload.broll_media_object_id) {
      const bRes = await db.query<BrollRow>(
        `SELECT id, uri, metadata
           FROM media_objects
          WHERE id = $1
            AND kind = 'broll'
            AND deleted_at IS NULL`,
        [payload.broll_media_object_id],
      );
      broll = bRes.rows[0] ?? null;
    } else {
      const bRes = await db.query<BrollRow>(
        `SELECT id, uri, metadata
           FROM media_objects
          WHERE kind = 'broll'
            AND deleted_at IS NULL
            AND COALESCE((metadata->>'duration_ms')::int, 0) >= $1
          ORDER BY last_used_at ASC NULLS FIRST, created_at ASC
          LIMIT 1`,
        [audioDurationMs],
      );
      broll = bRes.rows[0] ?? null;
    }

    if (broll) {
      await db.query(
        `UPDATE media_objects SET last_used_at = now() WHERE id = $1`,
        [broll.id],
      );
    }

    // Prepare local scratch directory (external I/O — zero open DB TX)
    const workRoot = join(
      deps.cfg.WFDJ_STUB ? tmpdir() : join(deps.cfg.CACHE_ROOT, 'video'),
      `wfdj-vp-${generationId.slice(0, 8)}-${Date.now()}`,
    );
    await mkdir(workRoot, { recursive: true });

    let clipUri: string;
    let previewUri: string;
    let previewBytes: Buffer;
    let filterResult: VideoPrepFiltergraphResult;
    let assGenerated = false;

    try {
      await ctx.progress('downloading_media');
      const audioBytes = await deps.mediaStore.get(audioUri);
      const audioPath = join(workRoot, 'club.wav');
      await writeFile(audioPath, audioBytes);

      let brollPath: string | undefined;
      if (broll) {
        const brollBytes = await deps.mediaStore.get(broll.uri);
        brollPath = join(workRoot, 'broll.mp4');
        await writeFile(brollPath, brollBytes);
      }

      // Hook text written safely to temp file (NEVER inline in drawtext)
      const hookText = (gen.hook_text ?? gen.prompt ?? gen.caption_text ?? 'WORLD FAMOUS DJ')
        .replace(/[\r\n]+/g, ' ')
        .trim()
        .slice(0, 40);
      const hookTextFilePath = join(workRoot, 'hook.txt');
      await writeFile(hookTextFilePath, hookText, 'utf8');

      // WhisperX kinetic captions `.ass`
      let assSubtitlePath: string | null = null;
      if (words.length > 0) {
        const assContent = generateAssSubtitles(
          words,
          gen.drop_start_ms,
          deps.cfg.VIDEO_SAFE_ZONE_BOX,
        );
        assSubtitlePath = join(workRoot, 'captions.ass');
        await writeFile(assSubtitlePath, assContent, 'utf8');
        assGenerated = true;
      }

      const fullOutputPath = join(workRoot, 'clip.mp4');
      const previewOutputPath = join(workRoot, 'clip_preview.mp4');

      filterResult = buildVideoPrepFiltergraph({
        mode: broll && brollPath ? 'broll' : 'still_waveform',
        audioInputPath: audioPath,
        videoInputPath: brollPath,
        stillImagePath: deps.stillImagePath ?? DEFAULT_STILL_IMAGE_PATH,
        hookTextFilePath,
        assSubtitlePath,
        fontFile: deps.fontFile ?? DEFAULT_DRAWTEXT_FONT_FILE,
        safeZoneBox: deps.cfg.VIDEO_SAFE_ZONE_BOX,
        actionMs: broll?.metadata?.action_ms ?? null,
        dropStartMs: gen.drop_start_ms,
        brollDurationMs: broll?.metadata?.duration_ms ?? audioDurationMs,
        audioDurationMs,
        variationSeed: `${generationId}:${broll?.id ?? 'still'}`,
        fullOutputPath,
        previewOutputPath,
      });

      await ctx.progress('encoding_1080p');
      await ffmpegRunner({
        args: filterResult.fullArgs,
        outputPath: fullOutputPath,
        variant: 'full_1080p',
      });

      await ctx.progress('encoding_preview_720p');
      await ffmpegRunner({
        args: filterResult.previewArgs,
        outputPath: previewOutputPath,
        variant: 'preview_720p',
      });

      await ctx.progress('uploading_r2');
      const fullBytes = await readFile(fullOutputPath);
      previewBytes = await readFile(previewOutputPath);

      clipUri = formatMediaUri(
        deps.cfg.R2_BUCKET_MEDIA,
        `generations/${generationId}/clip.mp4`,
      );
      previewUri = formatMediaUri(
        deps.cfg.R2_BUCKET_MEDIA,
        `generations/${generationId}/clip_preview.mp4`,
      );

      const fullPut = await deps.mediaStore.put(clipUri, fullBytes, {
        contentType: 'video/mp4',
      });
      const previewPut = await deps.mediaStore.put(previewUri, previewBytes, {
        contentType: 'video/mp4',
      });

      // Record media_objects for both variants
      await db.query(
        `INSERT INTO media_objects (uri, sha256, bytes, kind, owner_table, owner_id, uploaded_by, metadata)
         VALUES ($1, $2, $3, 'video', 'generations', $4, 'wfdj-video-prep', $5::jsonb)
         ON CONFLICT (uri) DO UPDATE SET sha256 = EXCLUDED.sha256, bytes = EXCLUDED.bytes, metadata = EXCLUDED.metadata`,
        [
          clipUri,
          fullPut.sha256,
          fullPut.size,
          generationId,
          JSON.stringify({
            variant: 'full_1080p',
            broll_id: broll?.id ?? null,
            broll_seek_ms: filterResult.brollSeekMs,
            has_ass_captions: assGenerated,
          }),
        ],
      );
      await db.query(
        `INSERT INTO media_objects (uri, sha256, bytes, kind, owner_table, owner_id, uploaded_by, metadata)
         VALUES ($1, $2, $3, 'video', 'generations', $4, 'wfdj-video-prep', $5::jsonb)
         ON CONFLICT (uri) DO UPDATE SET sha256 = EXCLUDED.sha256, bytes = EXCLUDED.bytes, metadata = EXCLUDED.metadata`,
        [
          previewUri,
          previewPut.sha256,
          previewPut.size,
          generationId,
          JSON.stringify({ variant: 'preview_720p', parent_uri: clipUri }),
        ],
      );
    } finally {
      await rm(workRoot, { recursive: true, force: true }).catch(() => undefined);
    }

    // Evaluate Publish Gate & persist state on generations
    await ctx.progress('evaluating_publish_gate');
    const gate = await evaluatePublishGate(db, generationId, {
      platform: 'tiktok',
      strikeConfig: deps.cfg,
    });

    await db.query(
      `UPDATE generations
          SET video_uri = $2,
              publish_gate_status = $3,
              updated_at = now()
        WHERE id = $1`,
      [generationId, clipUri, gate.status],
    );

    await db.query(
      `INSERT INTO decision_log (
         generation_id, job_id, decision_type, summary, payload, actor_type, actor_id
       )
       VALUES ($1, $2, 'publish_gate', $3, $4::jsonb, 'system', 'wfdj-video-prep')`,
      [
        generationId,
        ctx.job.id,
        `Publish gate evaluated: ${gate.status}${gate.holdReason ? ` (${gate.holdReason})` : ''}`,
        JSON.stringify({
          status: gate.status,
          gear: gate.gear,
          hold_reason: gate.holdReason,
          strike_count: gate.strikeGovernor.strikeCount,
          gear2_finishing_exempt: gate.gear2FinishingExempt,
          unlive_sounds: gate.unliveSounds.map((s) => s.ownedElementVersionId),
        }),
      ],
    );

    // Mint signed R2 links strictly according to Publish Gate verdict
    const links = await mintDeliverableLinks(
      deps.mediaStore,
      { ...gen, video_uri: clipUri },
      gate,
      signedLinkTtlSec,
    );

    const { qaSummary, soloSummary } = summarizeQaReport(gen.qa_report);
    const card = buildGenerationCardBlocks({
      generationId,
      gear: gate.gear,
      bpm: gen.bpm !== null ? Number(gen.bpm) : null,
      camelot: gen.camelot,
      hookText: gen.hook_text,
      captionText: gen.caption_text,
      qaSummary,
      soloSummary,
      borrowedSources,
      gate,
      links,
    });

    const channelId = gen.slack_channel_id ?? deps.cfg.SLACK_CHANNEL_GEN;
    let messageTs = gen.slack_message_ts;

    await ctx.progress('posting_slack_card');
    if (messageTs) {
      await deps.slack.chat.update({
        channel: channelId,
        ts: messageTs,
        text: card.text,
        blocks: card.blocks,
      });
    } else {
      const posted = await deps.slack.chat.postMessage({
        channel: channelId,
        text: card.text,
        blocks: card.blocks,
      });
      messageTs = posted.ts ?? null;
      if (messageTs) {
        await db.query(
          `UPDATE generations
              SET slack_channel_id = $2,
                  slack_message_ts = $3,
                  updated_at = now()
            WHERE id = $1`,
          [generationId, channelId, messageTs],
        );
      }
    }

    // Upload compact 720p preview ONLY when gate permits TikTok delivery
    let slackPreviewFileId: string | null = null;
    if (gate.deliverClipMp4) {
      const up = await uploadFileToSlackExternal(deps.slack, {
        channelId,
        threadTs: messageTs ?? undefined,
        filename: `wfdj-${generationId.slice(0, 8)}-preview.mp4`,
        title: `Preview 720p — ${generationId.slice(0, 8)}`,
        bytes: previewBytes,
        initialComment: 'Compact 720p preview (use R2 link on the card for full 1080p clip.mp4).',
        fetchImpl: deps.uploadFetchImpl,
        isStub: deps.cfg.WFDJ_STUB,
      });
      slackPreviewFileId = up.fileId;
    }

    return {
      generation_id: generationId,
      video_uri: clipUri,
      preview_uri: previewUri,
      publish_gate_status: gate.status,
      broll_id: broll?.id ?? null,
      broll_seek_ms: filterResult.brollSeekMs,
      mode: filterResult.mode,
      has_ass_captions: assGenerated,
      slack_preview_file_id: slackPreviewFileId,
      delivered_links: Object.keys(links),
    };
  };

  // =========================================================================
  // Handler 2: `deliver_generation` (§9.2, §9.3)
  // =========================================================================
  const deliver_generation: JobHandler = async (ctx: JobContext) => {
    const db = ctx.pool ?? deps.pool;
    const payload = deliverGenerationPayloadSchema.parse(ctx.job.payload);
    const generationId = payload.generation_id;

    const trigger: 'sound_live' | 'curator_override' | 'refresh_links' =
      payload.trigger ??
      (payload.refresh_links_only
        ? 'refresh_links'
        : payload.override_reason
          ? 'curator_override'
          : 'sound_live');

    const genRes = await db.query<FullGenerationRow>(
      `SELECT id, gear, commercial_track, master_club_uri, master_stream_uri,
              project_uri, stems_export_uri, video_uri, duration_ms, drop_start_ms,
              hook_text, caption_text, bpm, camelot, qa_report, publish_gate_status,
              slack_channel_id, slack_message_ts, parent_song_id, prompt
         FROM generations
        WHERE id = $1`,
      [generationId],
    );
    const gen = genRes.rows[0];
    if (!gen) {
      throw new NonRetryableJobError(
        `Generation '${generationId}' not found`,
        'generation_not_found',
      );
    }

    if (trigger === 'curator_override') {
      if (!payload.override_reason?.trim()) throw new NonRetryableJobError(
        'curator_override trigger requires a non-empty override_reason', 'missing_override_reason');
      if (!await hasTypedCuratorOverride(db, {generationId, actorType: ctx.job.actor_type,
        actorId: ctx.job.actor_id, configuredCuratorId: deps.cfg.SLACK_USER_BRYSON,
        payloadActorId: payload.actor_id, reason: payload.override_reason, jobId: ctx.job.id})) {
        throw new NonRetryableJobError('Authenticated typed curator override required', 'unauthorized_override');
      }
    }
    let effectiveOverrideReason = trigger === 'curator_override' ? payload.override_reason!.trim() : null;
    if (trigger === 'refresh_links' && gen.publish_gate_status === 'overridden') {
      const prior = await db.query<{reason: string}>(`SELECT payload->>'reason' AS reason FROM decision_log
        WHERE generation_id = $1 AND decision_type = 'publish_gate' AND actor_type = 'curator'
          AND actor_id = $2 AND payload->>'action' = 'override_deliver'
          AND length(trim(COALESCE(payload->>'reason', ''))) > 0 ORDER BY created_at DESC LIMIT 1`,
        [generationId, deps.cfg.SLACK_USER_BRYSON]);
      effectiveOverrideReason = prior.rows[0]?.reason ?? null;
    }

    const gate = await evaluatePublishGate(db, generationId, {
      platform: 'tiktok',
      overrideReason: effectiveOverrideReason,
      strikeConfig: deps.cfg,
    });

    await db.query(
      `UPDATE generations
          SET publish_gate_status = $2,
              updated_at = now()
        WHERE id = $1`,
      [generationId, gate.status],
    );

    if (trigger === 'curator_override') {
      await db.query(
        `INSERT INTO decision_log (
           generation_id, job_id, decision_type, summary, payload, actor_type, actor_id
         )
         VALUES ($1, $2, 'publish_gate', $3, $4::jsonb, 'curator', $5)`,
        [
          generationId,
          ctx.job.id,
          `Curator override delivered generation: ${effectiveOverrideReason}`,
          JSON.stringify({
            trigger,
            override_reason: effectiveOverrideReason,
            status: gate.status,
          }),
          ctx.job.actor_id,
        ],
      );
    }

    const elemRes = await db.query<{
      role: string;
      title: string | null;
      artist: string | null;
    }>(
      `SELECT ce.role, s.title, s.artist
         FROM clip_elements ce
         LEFT JOIN songs s ON s.id = ce.song_id
        WHERE ce.generation_id = $1`,
      [generationId],
    );
    const borrowedSources = elemRes.rows
      .filter((r) => r.role === 'borrowed' && (r.title || r.artist))
      .map((r) => [r.artist, r.title].filter(Boolean).join(' — '));

    const links = await mintDeliverableLinks(deps.mediaStore, gen, gate, signedLinkTtlSec);
    const { qaSummary, soloSummary } = summarizeQaReport(gen.qa_report);
    const card = buildGenerationCardBlocks({
      generationId,
      gear: gate.gear,
      bpm: gen.bpm !== null ? Number(gen.bpm) : null,
      camelot: gen.camelot,
      hookText: gen.hook_text,
      captionText: gen.caption_text,
      qaSummary,
      soloSummary,
      borrowedSources,
      gate,
      links,
    });

    const channelId = gen.slack_channel_id ?? ctx.job.slack_channel_id ?? deps.cfg.SLACK_CHANNEL_GEN;
    let messageTs = gen.slack_message_ts ?? ctx.job.slack_message_ts;

    if (messageTs) {
      await deps.slack.chat.update({
        channel: channelId,
        ts: messageTs,
        text: card.text,
        blocks: card.blocks,
      });
    } else {
      const posted = await deps.slack.chat.postMessage({
        channel: channelId,
        text: card.text,
        blocks: card.blocks,
      });
      messageTs = posted.ts ?? null;
      if (messageTs) {
        await db.query(
          `UPDATE generations
              SET slack_channel_id = $2,
                  slack_message_ts = $3,
                  updated_at = now()
            WHERE id = $1`,
          [generationId, channelId, messageTs],
        );
      }
    }

    let slackPreviewFileId: string | null = null;
    if (gate.deliverClipMp4 && trigger !== 'refresh_links') {
      const previewUri = formatMediaUri(
        deps.cfg.R2_BUCKET_MEDIA,
        `generations/${generationId}/clip_preview.mp4`,
      );
      const headPreview = await deps.mediaStore.head(previewUri);
      const sourceUri = headPreview.exists ? previewUri : gen.video_uri;
      if (sourceUri) {
        const bytes = await deps.mediaStore.get(sourceUri);
        const up = await uploadFileToSlackExternal(deps.slack, {
          channelId,
          threadTs: messageTs ?? undefined,
          filename: `wfdj-${generationId.slice(0, 8)}-preview.mp4`,
          title: `Preview 720p — ${generationId.slice(0, 8)}`,
          bytes,
          initialComment:
            trigger === 'curator_override'
              ? `Delivered via curator override (${effectiveOverrideReason}).`
              : 'Official Sound is live — compact 720p preview unlocked.',
          fetchImpl: deps.uploadFetchImpl,
          isStub: deps.cfg.WFDJ_STUB,
        });
        slackPreviewFileId = up.fileId;
      }
    }

    return {
      generation_id: generationId,
      trigger,
      publish_gate_status: gate.status,
      slack_preview_file_id: slackPreviewFileId,
      links,
    };
  };

  // =========================================================================
  // Handler 3: `sound_status_check` (Daily 09:00 CT, §9.1 & §1.3 G2-4)
  // =========================================================================
  const sound_status_check: JobHandler = async (ctx: JobContext) => {
    const db = ctx.pool ?? deps.pool;
    soundStatusCheckPayloadSchema.parse(ctx.job.payload ?? {});
    const currentNow = now();
    const runDate = currentNow.toISOString().slice(0, 10);

    // 1. 10-day DistroKid lag reminder for `submitted_to_distro` sounds
    const lagRes = await db.query<{
      id: string;
      title: string | null;
      distributor: string | null;
      submitted_at: Date | string;
    }>(
      `SELECT id, title, distributor, submitted_at
         FROM official_sounds
        WHERE status = 'submitted_to_distro'
          AND deleted_at IS NULL
          AND submitted_at IS NOT NULL
          AND submitted_at <= now() - make_interval(days => $1)
        ORDER BY submitted_at ASC`,
      [deps.cfg.SOUND_INGEST_WARN_DAYS],
    );

    for (const s of lagRes.rows) {
      const daysElapsed = Math.floor(
        (currentNow.getTime() - new Date(s.submitted_at).getTime()) / 86_400_000,
      );
      await deps.slack.chat.postMessage({
        channel: deps.cfg.SLACK_CHANNEL_BRAIN,
        text: `DistroKid lag reminder: Official Sound *${s.title ?? s.id.slice(0, 8)}* (\`${s.id.slice(0, 8)}\`, ${s.distributor ?? 'distributor'}) has been \`submitted_to_distro\` for ${daysElapsed}d (threshold ${deps.cfg.SOUND_INGEST_WARN_DAYS}d). Check TikTok and run \`/sound live ${s.id} <url>\` or \`/sound rejected\`.`,
      });
      await recordIncident(db, {
        severity: 'info',
        source: 'sound_status_check',
        message: `Official Sound ${s.id} submitted_to_distro > ${deps.cfg.SOUND_INGEST_WARN_DAYS} days (${daysElapsed}d)`,
        dedupeKey: `sound_lag:${s.id}:${runDate}`,
      });
    }

    // 2. Count live sounds & enforce G2-4 buffer rule (< 3 -> #wfdj-brain + work_items)
    const liveRes = await db.query<{
      id: string;
      title: string | null;
      tiktok_sound_url: string | null;
      metadata: Record<string, unknown> | null;
    }>(
      `SELECT id, title, tiktok_sound_url, metadata
         FROM official_sounds
        WHERE status = 'live_on_tiktok'
          AND deleted_at IS NULL
        ORDER BY live_confirmed_at ASC NULLS LAST`,
    );

    const liveCount = liveRes.rows.length;
    let bufferWorkItemCreated = false;

    if (liveCount < deps.cfg.SOUND_BUFFER_MIN) {
      const existingWi = await db.query<{ id: string }>(
        `SELECT id
           FROM work_items
          WHERE source_ref_type = 'official_sounds_buffer'
            AND status NOT IN ('done', 'cancelled')
            AND deleted_at IS NULL
          LIMIT 1`,
      );
      if (existingWi.rows.length === 0) {
        await db.query(
          `INSERT INTO work_items (
             title, description, status, priority, assignee_slack_user, source, source_ref_type
           )
           VALUES ($1, $2, 'ready', 20, $3, 'bot', 'official_sounds_buffer')`,
          [
            `Replenish Official Sound buffer (${liveCount}/${deps.cfg.SOUND_BUFFER_TARGET} live)`,
            `G2-4 buffer warning: only ${liveCount} Official Sound(s) live on TikTok (minimum ${deps.cfg.SOUND_BUFFER_MIN}, target ${deps.cfg.SOUND_BUFFER_TARGET}). Make & submit new 62-90s TikTok/IG-only sound edits on DistroKid.`,
            deps.cfg.SLACK_USER_BRYSON,
          ],
        );
        bufferWorkItemCreated = true;
      }

      await deps.slack.chat.postMessage({
        channel: deps.cfg.SLACK_CHANNEL_BRAIN,
        text: `G2-4 Official Sound buffer LOW: *${liveCount}* live sound(s) (min ${deps.cfg.SOUND_BUFFER_MIN}, target ${deps.cfg.SOUND_BUFFER_TARGET}). Queue new Workflow C sound edits and submit to DistroKid (TikTok/IG-only).`,
      });
    }

    // 3. Alert-only URL HEAD check on live sounds (NEVER auto-mutates `live_on_tiktok -> taken_down`)
    const headFetch = deps.headFetchImpl ?? globalThis.fetch;
    const headAlerts: string[] = [];

    for (const s of liveRes.rows) {
      if (!s.tiktok_sound_url) continue;

      let httpStatus = 200;
      if (deps.cfg.WFDJ_STUB && !deps.headFetchImpl) {
        httpStatus = 200;
      } else {
        try {
          const resp = await headFetch(s.tiktok_sound_url, {
            method: 'HEAD',
            redirect: 'follow',
          });
          httpStatus = resp.status;
        } catch (err) {
          deps.logger.warn('sound_head_check_network_error', {
            soundId: s.id,
            err: err instanceof Error ? err.message : String(err),
          });
          continue;
        }
      }

      const prevMeta = s.metadata ?? {};
      const prev404s =
        typeof prevMeta.consecutive_404_count === 'number' ? prevMeta.consecutive_404_count : 0;
      // Only 404 increments the consecutive counter; 403/429 are common TikTok datacenter bot blocks
      const next404s = httpStatus === 404 ? prev404s + 1 : 0;

      if (next404s !== prev404s) {
        await db.query(
          `UPDATE official_sounds
              SET metadata = COALESCE(metadata, '{}'::jsonb) || $2::jsonb,
                  updated_at = now()
            WHERE id = $1`,
          [
            s.id,
            JSON.stringify({
              consecutive_404_count: next404s,
              last_head_status: httpStatus,
              last_head_checked_at: currentNow.toISOString(),
            }),
          ],
        );
      }

      if (next404s >= 2) {
        headAlerts.push(s.id);
        const msg = `Official Sound *${s.title ?? s.id.slice(0, 8)}* (\`${s.id}\`) returned HTTP 404 on ${next404s} consecutive daily HEAD checks (${s.tiktok_sound_url}). Status was NOT auto-mutated — verify in TikTok app and run \`/sound takedown ${s.id} <reason>\` if removed.`;
        await recordIncident(db, {
          severity: 'warn',
          source: 'sound_status_check',
          message: msg,
          dedupeKey: `sound_head_404:${s.id}:${runDate}`,
        });
        await deps.slack.chat.postMessage({
          channel: deps.cfg.SLACK_CHANNEL_OPS,
          text: msg,
        });
      }
    }

    // 4. Tue/Fri active Official Sound count screenshot reminder (§9.4)
    const reminder = buildSoundScreenshotReminder(
      liveRes.rows.map((r) => ({
        id: r.id,
        title: r.title,
        tiktokSoundUrl: r.tiktok_sound_url,
      })),
      currentNow,
      { tz: deps.cfg.TZ },
    );
    if (reminder.shouldSend) {
      await deps.slack.chat.postMessage({
        channel: deps.cfg.SLACK_CHANNEL_STATS,
        text: reminder.text,
        blocks: reminder.blocks,
      });
    }

    return {
      run_date: runDate,
      lag_reminders: lagRes.rows.length,
      live_sound_count: liveCount,
      buffer_low: liveCount < deps.cfg.SOUND_BUFFER_MIN,
      buffer_work_item_created: bufferWorkItemCreated,
      head_404_alerts: headAlerts,
      screenshot_reminder_sent: reminder.shouldSend,
    };
  };

  // =========================================================================
  // Handler 4: `stats_pull` (Display API T+24h/72h/7d & Nightly Reconcile, §9.3–§9.4)
  // =========================================================================
  const stats_pull: JobHandler = async (ctx: JobContext) => {
    const db = ctx.pool ?? deps.pool;
    const payload = statsPullPayloadSchema.parse(ctx.job.payload ?? {});
    const currentNow = now();

    const mode: 'nightly_reconcile' | 'post_horizon' =
      payload.mode ?? (payload.post_id ? 'post_horizon' : 'nightly_reconcile');

    if (payload.platform !== 'tiktok') {
      return {
        mode,
        platform: payload.platform,
        post_id: payload.post_id ?? null,
        skipped: true,
        reason: 'display_api_tiktok_only',
      };
    }

    const chainOcrOnly = async (reason: string) => {
      await alertDisabledProvider(db, 'tiktok', reason);
      if (mode !== 'nightly_reconcile') return { mode, skipped: true, reason };
      const scheduleKey = payload.scheduled_for ?? currentNow.toISOString().slice(0, 10);
      const chained = await enqueueJob(db, {
        jobType: 'score_posts',
        payload: { chain_nightly_rollup: payload.chain_nightly ?? true,
          scheduled_for: payload.scheduled_for ?? currentNow.toISOString() },
        idempotencyKey: `score_posts:nightly:${scheduleKey}`,
        parentJobId: ctx.job.id, actorType: 'system', actorId: 'wfdj-worker',
      });
      return { mode, ocr_only: true, reason, chained_score_posts_job_id: chained.job.id };
    };
    if (deps.tiktokDisabled) return chainOcrOnly('tiktok_disabled');
    let accessToken: string;
    try {
      ({ accessToken } = await getValidTikTokAccessToken({
        client: db, directPool: deps.oauthPool, tiktok: deps.tiktok, encKeyB64: deps.cfg.WFDJ_TOKEN_ENC_KEY,
        prevEncKeyB64: deps.cfg.WFDJ_TOKEN_ENC_KEY_PREV, now,
      }));
    } catch (err) {
      if (err instanceof Error && err.message.startsWith('TikTok OAuth token not found')) {
        return chainOcrOnly('tiktok_not_enrolled');
      }
      throw err;
    }

    // --- Mode A: Scheduled single-post horizon pull (T+24h / T+72h / T+7d) ---
    if (mode === 'post_horizon') {
      if (!payload.post_id) {
        throw new NonRetryableJobError(
          'stats_pull mode=post_horizon requires post_id',
          'missing_post_id',
        );
      }

      const postRes = await db.query<{
        id: string;
        external_id: string | null;
        published_at: Date | string | null;
        status: string;
        url: string | null;
      }>(
        `SELECT id, external_id, published_at, status, url
           FROM posts
          WHERE id = $1
            AND deleted_at IS NULL`,
        [payload.post_id],
      );
      const post = postRes.rows[0];
      if (!post || !post.external_id) {
        throw new NonRetryableJobError(
          `Post '${payload.post_id}' not found or missing external_id`,
          'post_not_found',
        );
      }

      const videos = await deps.tiktok.queryVideos(accessToken, [post.external_id]);
      const video = videos.find((v) => v.id === post.external_id);
      if (!video) {
        return {
          mode,
          post_id: post.id,
          found: false,
        };
      }

      const publishedMs = post.published_at ? new Date(post.published_at).getTime() : currentNow.getTime();
      const hoursSincePost = Number(
        Math.max(0, (currentNow.getTime() - publishedMs) / 3_600_000).toFixed(2),
      );

      await db.query(
        `INSERT INTO post_stat_snapshots (
           post_id, scope, captured_at, hours_since_post,
           views, likes, comments, shares, capture_method, raw
         )
         VALUES ($1, 'post', $2, $3, $4, $5, $6, $7, 'tiktok_display_api', $8::jsonb)`,
        [
          post.id,
          currentNow.toISOString(),
          hoursSincePost,
          video.viewCount,
          video.likeCount,
          video.commentCount,
          video.shareCount,
          JSON.stringify(video),
        ],
      );

      // T+72h reminder if OCR saves screenshot is still missing
      const is72h = payload.horizon === '72h' || payload.horizon_hours === 72;
      if (is72h) {
        const ocrCheck = await db.query<{ id: string }>(
          `SELECT id
             FROM post_stat_snapshots
            WHERE post_id = $1
              AND saves IS NOT NULL
            LIMIT 1`,
          [post.id],
        );
        if (ocrCheck.rows.length === 0) {
          await deps.slack.chat.postMessage({
            channel: deps.cfg.SLACK_CHANNEL_STATS,
            text: `T+72h saves reminder: post \`${post.id.slice(0, 8)}\` (${post.url ?? post.external_id}) has Display API stats (${video.viewCount} views) but no *saves* screenshot yet. Drop TikTok Studio screenshot to complete 72h scoring.`,
          });
        }
      }

      await enqueueJob(db, {
        jobType: 'score_posts',
        payload: { post_id: post.id, chain_nightly_rollup: false },
        idempotencyKey: `score_posts:${post.id}:${payload.horizon ?? payload.horizon_hours ?? currentNow.toISOString()}`,
        actorType: 'system',
        actorId: 'wfdj-worker',
      });

      return {
        mode,
        post_id: post.id,
        found: true,
        views: video.viewCount,
        likes: video.likeCount,
        shares: video.shareCount,
      };
    }

    // --- Mode B: Nightly reconcile (/v2/user/info/ + /v2/video/list/) ---
    const [userInfo, remoteVideos] = await Promise.all([
      deps.tiktok.getUserInfo(accessToken),
      deps.tiktok.listAllVideos(accessToken),
    ]);

    const remoteById = new Map<string, TikTokVideo>();
    for (const v of remoteVideos) {
      remoteById.set(v.id, v);
    }

    const trackedRes = await db.query<{
      id: string;
      external_id: string | null;
      url: string | null;
      published_at: Date | string | null;
      status: string;
      metadata: Record<string, unknown> | null;
    }>(
      `SELECT id, external_id, url, published_at, status, metadata
         FROM posts
        WHERE platform = 'tiktok'
          AND deleted_at IS NULL`,
    );

    const trackedByExternalId = new Map<string, (typeof trackedRes.rows)[number]>();
    for (const row of trackedRes.rows) {
      if (row.external_id) {
        trackedByExternalId.set(row.external_id, row);
      }
    }

    let snapshotsInserted = 0;
    const missingAlerts: string[] = [];

    // 1. Update tracked active posts & detect 2-night missing videos
    for (const post of trackedRes.rows) {
      if (post.status !== 'posted' || !post.external_id) continue;

      const remote = remoteById.get(post.external_id);
      const prevMeta = post.metadata ?? {};
      const prevMissing =
        typeof prevMeta.consecutive_missing_nights === 'number'
          ? prevMeta.consecutive_missing_nights
          : 0;

      if (remote) {
        const publishedMs = post.published_at
          ? new Date(post.published_at).getTime()
          : currentNow.getTime();
        const hoursSincePost = Number(
          Math.max(0, (currentNow.getTime() - publishedMs) / 3_600_000).toFixed(2),
        );

        await db.query(
          `INSERT INTO post_stat_snapshots (
             post_id, scope, captured_at, hours_since_post,
             views, likes, comments, shares, capture_method, raw
           )
           VALUES ($1, 'post', $2, $3, $4, $5, $6, $7, 'tiktok_display_api', $8::jsonb)`,
          [
            post.id,
            currentNow.toISOString(),
            hoursSincePost,
            remote.viewCount,
            remote.likeCount,
            remote.commentCount,
            remote.shareCount,
            JSON.stringify(remote),
          ],
        );
        snapshotsInserted += 1;

        if (prevMissing > 0) {
          await db.query(
            `UPDATE posts
                SET metadata = COALESCE(metadata, '{}'::jsonb) || '{"consecutive_missing_nights":0}'::jsonb,
                    updated_at = now()
              WHERE id = $1`,
            [post.id],
          );
        }
      } else {
        // Tracked video missing from Display API list -> increment counter (NEVER auto-set `removed`)
        const nextMissing = prevMissing + 1;
        await db.query(
          `UPDATE posts
              SET metadata = COALESCE(metadata, '{}'::jsonb) || $2::jsonb,
                  updated_at = now()
            WHERE id = $1`,
          [
            post.id,
            JSON.stringify({
              consecutive_missing_nights: nextMissing,
              last_missing_at: currentNow.toISOString(),
            }),
          ],
        );

        if (nextMissing >= 2) {
          missingAlerts.push(post.id);
          const alertMsg = `Tracked TikTok post \`${post.id}\` (video \`${post.external_id}\`) has been missing from Display API for ${nextMissing} consecutive nights. Confirm whether it was *removed* (copyright strike) or *deleted* by human — status NOT auto-mutated.`;
          await recordIncident(db, {
            severity: 'warn',
            source: 'stats_pull',
            message: alertMsg,
            dedupeKey: `post_missing_2nights:${post.id}:${currentNow.toISOString().slice(0, 10)}`,
          });
          await deps.slack.chat.postMessage({
            channel: deps.cfg.SLACK_CHANNEL_OPS,
            text: alertMsg,
            blocks: [
              {
                type: 'section',
                text: { type: 'mrkdwn', text: alertMsg },
              },
              {
                type: 'actions',
                elements: [
                  {
                    type: 'button',
                    action_id: 'post_report_mute_removal',
                    style: 'danger',
                    text: { type: 'plain_text', text: 'Confirm Removed (Strike)' },
                    value: JSON.stringify({ postId: post.id, status: 'removed' }),
                  },
                  {
                    type: 'button',
                    action_id: 'post_confirm_human_deleted',
                    text: { type: 'plain_text', text: 'Human Deleted (No Strike)' },
                    value: JSON.stringify({ postId: post.id, status: 'deleted' }),
                  },
                ],
              },
            ],
          });
        }
      }
    }

    // 2. Detect untracked TikTok videos ("Which generation is this?")
    const untrackedVideos = remoteVideos.filter((v) => !trackedByExternalId.has(v.id));
    if (untrackedVideos.length > 0) {
      const recentGensRes = await db.query<{ id: string; hook_text: string | null }>(
        `SELECT id, hook_text
           FROM generations
          WHERE status IN ('approved', 'awaiting_grade', 'succeeded')
            AND deleted_at IS NULL
          ORDER BY created_at DESC
          LIMIT 10`,
      );

      const genOptions = recentGensRes.rows.map((g) => ({
        text: {
          type: 'plain_text',
          text: `${g.id.slice(0, 8)} — ${(g.hook_text ?? 'Untitled').slice(0, 45)}`,
        },
        value: g.id,
      }));

      for (const vid of untrackedVideos) {
        const blocks: Record<string, unknown>[] = [
          {
            type: 'section',
            text: {
              type: 'mrkdwn',
              text: `*Which generation is this?*\nUntracked TikTok video \`${vid.id}\` found during nightly reconcile:\n• *Title:* ${vid.title || vid.videoDescription || '(untitled)'}\n• *Stats:* ${vid.viewCount} views · ${vid.likeCount} likes · ${vid.shareCount} shares${vid.shareUrl ? `\n• <${vid.shareUrl}|Open on TikTok>` : ''}`,
            },
          },
        ];

        if (genOptions.length > 0) {
          blocks.push({
            type: 'actions',
            elements: [
              {
                type: 'static_select',
                action_id: 'reconcile_link_generation',
                placeholder: { type: 'plain_text', text: 'Select generation...' },
                options: genOptions.map((opt) => ({
                  ...opt,
                  value: JSON.stringify({
                    generationId: opt.value,
                    tiktokVideoId: vid.id,
                    shareUrl: vid.shareUrl,
                  }),
                })),
              },
            ],
          });
        }

        await deps.slack.chat.postMessage({
          channel: deps.cfg.SLACK_CHANNEL_STATS,
          text: `Which generation is this? Untracked TikTok video ${vid.id} (${vid.viewCount} views).`,
          blocks,
        });
      }
    }

    // 3. Chain `score_posts` on nightly run (§9.4: stats_pull -> score_posts -> nightly_rollup)
    const scheduleKey = payload.scheduled_for ?? currentNow.toISOString().slice(0, 10);
    const chained = await enqueueJob(db, {
      jobType: 'score_posts',
      payload: {
        chain_nightly_rollup: payload.chain_nightly ?? true,
        scheduled_for: payload.scheduled_for ?? currentNow.toISOString(),
      },
      idempotencyKey: `score_posts:nightly:${scheduleKey}`,
      parentJobId: ctx.job.id,
      actorType: 'system',
      actorId: 'wfdj-worker',
    });

    return {
      mode,
      follower_count: userInfo.followerCount,
      remote_video_count: remoteVideos.length,
      snapshots_inserted: snapshotsInserted,
      untracked_video_ids: untrackedVideos.map((v) => v.id),
      missing_two_night_post_ids: missingAlerts,
      chained_score_posts_job_id: chained.job.id,
    };
  };

  // =========================================================================
  // Handler 5: `ocr_stats` (§9.4)
  // =========================================================================
  const ocr_stats: JobHandler = async (ctx: JobContext) => {
    const db = ctx.pool ?? deps.pool;
    const payload = ocrStatsPayloadSchema.parse(ctx.job.payload);
    const currentNow = now();

    const targetId = payload.scope === 'post' ? payload.post_id : payload.official_sound_id;
    if (!targetId) {
      throw new NonRetryableJobError(
        `ocr_stats scope='${payload.scope}' requires ${payload.scope === 'post' ? 'post_id' : 'official_sound_id'}`,
        'missing_ocr_target',
      );
    }

    // Acquire screenshot bytes (from R2 evidence_uri or Slack url_private) outside any DB TX
    let imageBytes: Buffer;
    let mimeType = payload.mime_type ?? 'image/png';
    let evidenceUri = payload.evidence_uri ?? null;

    if (evidenceUri) {
      imageBytes = await deps.mediaStore.get(evidenceUri);
    } else {
      const urlPrivate = payload.slack_url_private ?? payload.url_private;
      if (!urlPrivate) {
        throw new NonRetryableJobError(
          'ocr_stats requires either evidence_uri or slack_url_private',
          'missing_screenshot_source',
        );
      }
      const downloaded = await downloadSlackFile(urlPrivate, deps.cfg.SLACK_BOT_TOKEN);
      imageBytes = downloaded.bytes;
      mimeType = downloaded.mimeType || mimeType;

      const ext = mimeType.includes('jpeg') || mimeType.includes('jpg') ? 'jpg' : 'png';
      const fileTag = payload.slack_file_id ?? sha256Hex(imageBytes).slice(0, 12);
      evidenceUri = formatMediaUri(
        deps.cfg.R2_BUCKET_MEDIA,
        `screenshots/${payload.scope}/${targetId}/${fileTag}.${ext}`,
      );
      const putRes = await deps.mediaStore.put(evidenceUri, imageBytes, {
        contentType: mimeType,
      });

      await db.query(
        `INSERT INTO media_objects (uri, sha256, bytes, kind, owner_table, owner_id, uploaded_by, metadata)
         VALUES ($1, $2, $3, 'screenshot', $4, $5, 'wfdj-worker', $6::jsonb)
         ON CONFLICT (uri) DO NOTHING`,
        [
          evidenceUri,
          putRes.sha256,
          putRes.size,
          payload.scope === 'post' ? 'posts' : 'official_sounds',
          targetId,
          JSON.stringify({ slack_file_id: payload.slack_file_id ?? null }),
        ],
      );
    }

    // Run Gemini Vision OCR (external HTTP — no DB TX open)
    await ctx.progress('running_gemini_ocr');
    const ocr = await deps.gemini.ocrStatsScreenshot(imageBytes, mimeType);

    // Load previous snapshot & latest Display API snapshot for validation
    let prevSnapshot: StatSnapshotReference | null = null;
    let latestApiSnapshot: StatSnapshotReference | null = null;

    if (payload.scope === 'post') {
      const prevRes = await db.query<{
        views: number | string | null;
        likes: number | string | null;
        comments: number | string | null;
        shares: number | string | null;
        saves: number | string | null;
        fan_videos: number | string | null;
        captured_at: Date | string;
      }>(
        `SELECT views, likes, comments, shares, saves, fan_videos, captured_at
           FROM post_stat_snapshots
          WHERE post_id = $1
            AND scope = 'post'
          ORDER BY captured_at DESC
          LIMIT 1`,
        [targetId],
      );
      if (prevRes.rows[0]) {
        const r = prevRes.rows[0];
        prevSnapshot = {
          views: r.views !== null ? Number(r.views) : null,
          likes: r.likes !== null ? Number(r.likes) : null,
          comments: r.comments !== null ? Number(r.comments) : null,
          shares: r.shares !== null ? Number(r.shares) : null,
          saves: r.saves !== null ? Number(r.saves) : null,
          sound_videos: r.fan_videos !== null ? Number(r.fan_videos) : null,
          capturedAt: r.captured_at,
        };
      }

      const apiRes = await db.query<{
        views: number | string | null;
        captured_at: Date | string;
      }>(
        `SELECT views, captured_at
           FROM post_stat_snapshots
          WHERE post_id = $1
            AND scope = 'post'
            AND capture_method = 'tiktok_display_api'
          ORDER BY captured_at DESC
          LIMIT 1`,
        [targetId],
      );
      if (apiRes.rows[0]) {
        latestApiSnapshot = {
          views: apiRes.rows[0].views !== null ? Number(apiRes.rows[0].views) : null,
          capturedAt: apiRes.rows[0].captured_at,
        };
      }
    } else {
      const prevRes = await db.query<{
        fan_videos: number | string | null;
        captured_at: Date | string;
      }>(
        `SELECT fan_videos, captured_at
           FROM post_stat_snapshots
          WHERE official_sound_id = $1
            AND scope = 'sound'
          ORDER BY captured_at DESC
          LIMIT 1`,
        [targetId],
      );
      if (prevRes.rows[0]) {
        prevSnapshot = {
          sound_videos:
            prevRes.rows[0].fan_videos !== null ? Number(prevRes.rows[0].fan_videos) : null,
          capturedAt: prevRes.rows[0].captured_at,
        };
      }
    }

    const validation = validateOcrResult(ocr, prevSnapshot, latestApiSnapshot);
    const channelId =
      payload.slack_channel_id ??
      payload.channel_id ??
      ctx.job.slack_channel_id ??
      deps.cfg.SLACK_CHANNEL_STATS;
    const threadTs =
      payload.slack_thread_ts ?? payload.thread_ts ?? ctx.job.slack_message_ts ?? undefined;

    const summaryParts = [
      ocr.views !== null ? `views=${ocr.views}` : null,
      ocr.likes !== null ? `likes=${ocr.likes}` : null,
      ocr.comments !== null ? `comments=${ocr.comments}` : null,
      ocr.shares !== null ? `shares=${ocr.shares}` : null,
      ocr.saves !== null ? `saves=${ocr.saves}` : null,
      ocr.sound_videos !== null ? `sound_videos=${ocr.sound_videos}` : null,
      `conf=${ocr.confidence.toFixed(2)}`,
    ].filter(Boolean);

    if (!validation.ok) {
      await deps.slack.chat.postMessage({
        channel: channelId,
        thread_ts: threadTs,
        text: `OCR rejected (${summaryParts.join(', ')}): ${validation.reasons.join('; ')}. Please enter stats manually.`,
        blocks: [
          {
            type: 'section',
            text: {
              type: 'mrkdwn',
              text: `*Screenshot OCR rejected — manual entry required*\n• Parsed: \`${summaryParts.join(' · ')}\`\n• Reasons:\n${validation.reasons.map((r) => `  - ${r}`).join('\n')}`,
            },
          },
          {
            type: 'actions',
            elements: [
              {
                type: 'button',
                action_id: 'stats_enter_manual_open',
                style: 'primary',
                text: { type: 'plain_text', text: 'Enter stats manually' },
                value: JSON.stringify({
                  scope: payload.scope,
                  postId: payload.post_id ?? null,
                  officialSoundId: payload.official_sound_id ?? null,
                  evidenceUri,
                }),
              },
            ],
          },
        ],
      });

      return {
        accepted: false,
        scope: payload.scope,
        target_id: targetId,
        evidence_uri: evidenceUri,
        ocr,
        reasons: validation.reasons,
      };
    }

    // Valid OCR -> insert append-only `post_stat_snapshots` row
    const snapRes = await db.query<{ id: string }>(
      `INSERT INTO post_stat_snapshots (
         post_id, official_sound_id, scope, captured_at,
         views, likes, comments, shares, saves, fan_videos,
         capture_method, evidence_uri, ocr_confidence, raw
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'slack_vision_ocr', $11, $12, $13::jsonb)
       RETURNING id`,
      [
        payload.scope === 'post' ? targetId : null,
        payload.scope === 'sound' ? targetId : null,
        payload.scope,
        currentNow.toISOString(),
        ocr.views,
        ocr.likes,
        ocr.comments,
        ocr.shares,
        ocr.saves,
        ocr.sound_videos,
        evidenceUri,
        ocr.confidence,
        JSON.stringify(ocr),
      ],
    );
    const snapshotId = snapRes.rows[0]?.id ?? null;

    await deps.slack.chat.postMessage({
      channel: channelId,
      thread_ts: threadTs,
      text: `OCR saved (${summaryParts.join(', ')}).`,
      blocks: [
        {
          type: 'section',
          text: {
            type: 'mrkdwn',
            text: `*Screenshot OCR saved* (${payload.scope} \`${targetId.slice(0, 8)}\`)\n• ${summaryParts.join(' · ')}${validation.warnings.length > 0 ? `\n• _Notes: ${validation.warnings.join('; ')}_` : ''}`,
          },
        },
        {
          type: 'actions',
          elements: [
            {
              type: 'button',
              action_id: 'stats_edit_ocr_open',
              text: { type: 'plain_text', text: 'Edit' },
              value: JSON.stringify({
                snapshotId,
                scope: payload.scope,
                postId: payload.post_id ?? null,
                officialSoundId: payload.official_sound_id ?? null,
              }),
            },
          ],
        },
      ],
    });

    // Chain `score_posts` so saves or sound-snapshot arrival immediately re-evaluates Pop Trigger
    await enqueueJob(db, {
      jobType: 'score_posts',
      payload:
        payload.scope === 'post'
          ? { post_id: targetId, chain_nightly_rollup: false }
          : { official_sound_id: targetId, chain_nightly_rollup: false },
      idempotencyKey: `score_posts:ocr:${snapshotId ?? `${targetId}:${currentNow.getTime()}`}`,
      parentJobId: ctx.job.id,
      actorType: 'system',
      actorId: 'wfdj-worker',
    });

    return {
      accepted: true,
      snapshot_id: snapshotId,
      scope: payload.scope,
      target_id: targetId,
      evidence_uri: evidenceUri,
      ocr,
      warnings: validation.warnings,
    };
  };

  return {
    video_prep,
    deliver_generation,
    sound_status_check,
    stats_pull,
    ocr_stats,
  };
}
