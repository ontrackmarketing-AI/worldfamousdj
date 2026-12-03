/**
 * Wave 3 progression & capture worker job handlers (WFDJ-PRD.md §6.1–§6.3, §10.3):
 * - `sc_poll`: metadata-only SoundCloud playlist polling
 * - `ingest_track`: metadata enrichment + Block Kit rubric card posting to `#wfdj-grades`
 * - `hydrate_track`: R2 presigned / Slack file download, `ffprobe` lossless validation,
 *   SHA-256 dedupe, immutable R2 master storage, 5-option `master_source` prompt, and
 *   pending `deconstruct_track` enqueue (ZERO GPU boot)
 * - `token_refresh`: 50%-life OAuth token refresh with atomic single-use refresh commit
 *
 * Rule: NEVER hold a Postgres transaction open across external HTTP / R2 / Slack calls.
 */

import { alertDisabledProvider } from '../provider-status.js';
import { execFile } from 'node:child_process';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type pg from 'pg';
import {
  enqueueJob,
  formatMediaUri,
  recordIncident,
  sha256Hex,
  withTransaction,
  type JobRow,
  type Logger,
  type MediaStore,
  type OAuthProvider,
  type WorkerConfig,
} from '../../shared/index.js';
import {
  buildMasterSourcePromptBlocks,
  buildRubricCardBlocks,
  formatMsToTimestamp,
} from '../../bot/rubric.js';
import {
  SoundCloudRateLimitError,
  loadDecryptedOAuthToken,
  resolveAndCanonicalizeTrackUrl,
  saveEncryptedOAuthToken,
  validateAndCanonicalizeTrackUrl,
  type SoundCloudClient,
  type SoundCloudTrackMeta,
} from '../clients/soundcloud.js';

const execFileAsync = promisify(execFile);

export interface WorkerJobContext {
  job: JobRow;
  pool: pg.Pool;
  logger: Logger;
  signal?: AbortSignal;
  progress: (note: string) => Promise<void>;
}

export type WorkerJobHandler = (ctx: WorkerJobContext) => Promise<Record<string, unknown> | void>;

export interface SlackPostClient {
  chat: {
    postMessage(args: {
      channel: string;
      text: string;
      thread_ts?: string;
      blocks?: Record<string, unknown>[];
    }): Promise<{ ts?: string; channel?: string }>;
  };
}

// --- `ffprobe` Lossless Validation (§6.3) ---

export interface AudioProbeStream {
  codec_type?: string;
  codec_name?: string;
  sample_rate?: string | number;
  channels?: number;
  bits_per_sample?: number | string | null;
  bits_per_raw_sample?: number | string | null;
  sample_fmt?: string;
  duration?: string | number;
}

export interface AudioProbeFormat {
  format_name?: string;
  duration?: string | number;
  size?: string | number;
}

export interface AudioProbeResult {
  format?: AudioProbeFormat;
  streams?: AudioProbeStream[];
}

export interface LosslessValidationOptions {
  sizeBytes: number;
  maxBytes?: number;
  expectedDurationMs?: number | null;
  ignoreDurationMismatch?: boolean;
}

export type LosslessValidationResult =
  | {
      ok: true;
      container: 'wav' | 'aiff' | 'flac';
      codecName: string;
      sampleRateHz: number;
      bitDepth: number;
      isFloat: boolean;
      channels: 1 | 2;
      durationMs: number | null;
      extension: 'wav' | 'aiff' | 'flac';
    }
  | {
      ok: false;
      kind: 'invalid_audio' | 'size_exceeded' | 'duration_mismatch';
      reason: string;
      actualDurationMs?: number;
      expectedDurationMs?: number;
      promptMessage?: string;
    };

const ALLOWED_CONTAINERS = new Set(['wav', 'aiff', 'flac']);

const FLOAT_PCM_CODECS = new Set([
  'pcm_f32le',
  'pcm_f32be',
  'pcm_f64le',
  'pcm_f64be',
]);

const INT_PCM_MIN_16_CODECS = new Set([
  'pcm_s16le',
  'pcm_s16be',
  'pcm_s24le',
  'pcm_s24be',
  'pcm_s32le',
  'pcm_s32be',
]);

const LOSSY_CODECS = new Set([
  'mp3',
  'mp2',
  'aac',
  'vorbis',
  'opus',
  'wmav2',
  'ac3',
  'eac3',
]);

function detectContainer(formatName: string | undefined): 'wav' | 'aiff' | 'flac' | null {
  if (!formatName) return null;
  const tokens = formatName
    .toLowerCase()
    .split(',')
    .map((s) => s.trim());
  for (const tok of tokens) {
    if (ALLOWED_CONTAINERS.has(tok)) {
      return tok as 'wav' | 'aiff' | 'flac';
    }
  }
  return null;
}

function parsePositiveNumber(val: string | number | null | undefined): number | null {
  if (val === null || val === undefined || val === '' || val === 'N/A') return null;
  const n = typeof val === 'number' ? val : Number(val);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * Pure lossless audio validator matching WFDJ-PRD.md §6.3:
 * - container ∈ {wav, aiff, flac}
 * - lossless codec (`flac` or ≥16-bit PCM or 32/64-bit float `pcm_f32le` etc., where
 *   `ffprobe` often reports `bits_per_sample` = 0 or 'N/A')
 * - sample rate ≥ 44,100 Hz
 * - channels ∈ {1, 2} (allows mono vocal stems/recordings and stereo masters)
 * - size ≤ `maxBytes` (default 400 MB = 419,430,400 bytes)
 * - duration within ±3 s of `expectedDurationMs` when known (unless overridden)
 */
export function validateLosslessProbe(
  probe: AudioProbeResult,
  options: LosslessValidationOptions,
): LosslessValidationResult {
  const maxBytes = options.maxBytes ?? 419_430_400;
  if (options.sizeBytes > maxBytes) {
    const mb = (options.sizeBytes / (1024 * 1024)).toFixed(1);
    const limitMb = Math.round(maxBytes / (1024 * 1024));
    return {
      ok: false,
      kind: 'size_exceeded',
      reason: `File size ${mb} MB exceeds the ${limitMb} MB hydration limit.`,
    };
  }

  const audioStream = (probe.streams ?? []).find((s) => s.codec_type === 'audio');
  if (!audioStream) {
    return {
      ok: false,
      kind: 'invalid_audio',
      reason: 'No audio stream found in uploaded file.',
    };
  }

  const codecName = (audioStream.codec_name ?? '').toLowerCase();
  if (LOSSY_CODECS.has(codecName)) {
    return {
      ok: false,
      kind: 'invalid_audio',
      reason: `Lossy audio codec '${codecName}' is not accepted. Upload lossless WAV, AIFF, or FLAC.`,
    };
  }

  const container = detectContainer(probe.format?.format_name);
  if (!container) {
    return {
      ok: false,
      kind: 'invalid_audio',
      reason: `Unsupported container '${probe.format?.format_name ?? 'unknown'}'. Expected WAV, AIFF, or FLAC.`,
    };
  }

  const isFloat =
    FLOAT_PCM_CODECS.has(codecName) ||
    audioStream.sample_fmt === 'flt' ||
    audioStream.sample_fmt === 'fltp' ||
    audioStream.sample_fmt === 'dbl' ||
    audioStream.sample_fmt === 'dblp';

  const isLosslessCodec =
    codecName === 'flac' || isFloat || INT_PCM_MIN_16_CODECS.has(codecName);

  if (!isLosslessCodec) {
    return {
      ok: false,
      kind: 'invalid_audio',
      reason: `Unsupported audio codec '${codecName || 'unknown'}'. Expected 16/24/32-bit PCM, 32-bit float PCM, or FLAC.`,
    };
  }

  const sampleRateHz = parsePositiveNumber(audioStream.sample_rate);
  if (!sampleRateHz || sampleRateHz < 44_100) {
    return {
      ok: false,
      kind: 'invalid_audio',
      reason: `Sample rate ${sampleRateHz ?? 0} Hz is below the 44,100 Hz minimum.`,
    };
  }

  const channels = audioStream.channels;
  if (channels !== 1 && channels !== 2) {
    return {
      ok: false,
      kind: 'invalid_audio',
      reason: `Channel count ${channels ?? 0} is unsupported. Expected mono (1) or stereo (2).`,
    };
  }

  const rawBits =
    parsePositiveNumber(audioStream.bits_per_raw_sample) ??
    parsePositiveNumber(audioStream.bits_per_sample);

  let bitDepth: number;
  if (isFloat) {
    bitDepth = codecName.includes('64') ? 64 : 32;
  } else if (rawBits !== null) {
    bitDepth = rawBits;
  } else if (codecName.includes('24')) {
    bitDepth = 24;
  } else if (codecName.includes('32')) {
    bitDepth = 32;
  } else if (codecName.includes('16')) {
    bitDepth = 16;
  } else {
    bitDepth = 0;
  }

  if (!isFloat && bitDepth < 16) {
    return {
      ok: false,
      kind: 'invalid_audio',
      reason: `Bit depth ${bitDepth}-bit is below the 16-bit minimum.`,
    };
  }

  const durSec =
    parsePositiveNumber(probe.format?.duration) ?? parsePositiveNumber(audioStream.duration);
  const actualDurationMs = durSec !== null ? Math.round(durSec * 1000) : null;

  if (
    actualDurationMs !== null &&
    options.expectedDurationMs &&
    !options.ignoreDurationMismatch &&
    Math.abs(actualDurationMs - options.expectedDurationMs) > 3_000
  ) {
    const promptMessage = `This file is ${formatMsToTimestamp(actualDurationMs)}, the track is ${formatMsToTimestamp(options.expectedDurationMs)}. Use it anyway?`;
    return {
      ok: false,
      kind: 'duration_mismatch',
      reason: promptMessage,
      actualDurationMs,
      expectedDurationMs: options.expectedDurationMs,
      promptMessage,
    };
  }

  return {
    ok: true,
    container,
    codecName,
    sampleRateHz,
    bitDepth,
    isFloat,
    channels,
    durationMs: actualDurationMs,
    extension: container,
  };
}

/**
 * Invokes `ffprobe` safely via `execFile` (no shell interpolation).
 */
export async function probeAudioWithFfprobe(filePath: string): Promise<AudioProbeResult> {
  const { stdout } = await execFileAsync(
    'ffprobe',
    ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', filePath],
    { maxBuffer: 4 * 1024 * 1024 },
  );
  return JSON.parse(stdout) as AudioProbeResult;
}

const SLACK_DOWNLOAD_HOSTS = new Set(['files.slack.com', 'files-pri.slack.com']);

/**
 * Downloads a Slack `url_private` file strictly enforcing that the bot Bearer token
 * is NEVER sent on redirects to non-Slack hosts (§6.3).
 */
export async function downloadSlackPrivateFile(
  urlPrivate: string,
  botToken: string,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<Buffer> {
  let currentUrl = new URL(urlPrivate);
  if (currentUrl.protocol !== 'https:' || !SLACK_DOWNLOAD_HOSTS.has(currentUrl.hostname)) {
    throw new Error(`Refusing Slack file download from untrusted host '${currentUrl.hostname}'`);
  }

  for (let redirects = 0; redirects < 5; redirects++) {
    const isSlackHost = SLACK_DOWNLOAD_HOSTS.has(currentUrl.hostname);
    const resp = await fetchImpl(currentUrl.toString(), {
      method: 'GET',
      headers: isSlackHost ? { authorization: `Bearer ${botToken}` } : {},
      redirect: 'manual',
    });

    if (resp.status >= 300 && resp.status < 400) {
      const loc = resp.headers.get('location');
      if (!loc) throw new Error('Slack file redirect missing Location header');
      currentUrl = new URL(loc, currentUrl);
      continue;
    }

    if (!resp.ok) {
      throw new Error(`Slack file download failed with HTTP ${resp.status}`);
    }

    const ab = await resp.arrayBuffer();
    return Buffer.from(ab);
  }

  throw new Error('Slack file download exceeded redirect limit');
}

// --- Progression Handler Dependencies & Factory ---

export interface ProgressionHandlerDeps {
  config: Pick<
    WorkerConfig,
    | 'SLACK_BOT_TOKEN'
    | 'SLACK_CHANNEL_GRADES'
    | 'SLACK_CHANNEL_OPS'
    | 'R2_BUCKET_MEDIA'
    | 'CACHE_ROOT'
    | 'HYDRATION_MAX_BYTES'
    | 'SOUNDCLOUD_REVIEW_PLAYLIST_ID'
    | 'WFDJ_TOKEN_ENC_KEY'
    | 'WFDJ_TOKEN_ENC_KEY_PREV'
    | 'WFDJ_STUB'
  > & { SLACK_TEAM_ID?: string };
  mediaStore: MediaStore;
  soundCloud: SoundCloudClient;
  soundCloudDisabled?: boolean;
  slack?: SlackPostClient;
  probeBuffer?: (buf: Buffer, filenameHint?: string) => Promise<AudioProbeResult>;
  fetchMetadataForExternalUrl?: (
    url: string,
    platform: string,
  ) => Promise<{ title?: string; artist?: string; durationMs?: number }>;
  fetchImpl?: typeof fetch;
  now?: () => Date;
}

async function defaultProbeBuffer(
  buf: Buffer,
  cacheRoot: string,
  filenameHint = 'upload.wav',
): Promise<AudioProbeResult> {
  const dir = join(cacheRoot, 'slack-files');
  await mkdir(dir, { recursive: true });
  const safeName = filenameHint.replace(/[^A-Za-z0-9._-]/g, '_');
  const tmpPath = join(dir, `probe_${Date.now()}_${safeName}`);
  await writeFile(tmpPath, buf);
  try {
    return await probeAudioWithFfprobe(tmpPath);
  } finally {
    await rm(tmpPath, { force: true }).catch(() => undefined);
  }
}

async function defaultFetchOembedMeta(
  url: string,
  platform: string,
  fetchImpl: typeof fetch,
): Promise<{ title?: string; artist?: string; durationMs?: number }> {
  try {
    let oembedUrl: string | null = null;
    if (platform === 'youtube') {
      oembedUrl = `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(url)}`;
    } else if (platform === 'spotify') {
      oembedUrl = `https://open.spotify.com/oembed?url=${encodeURIComponent(url)}`;
    }
    if (!oembedUrl) return {};
    const resp = await fetchImpl(oembedUrl, { method: 'GET' });
    if (!resp.ok) return {};
    const json = (await resp.json()) as { title?: string; author_name?: string };
    return {
      title: json.title?.trim() || undefined,
      artist: json.author_name?.trim() || undefined,
    };
  } catch {
    return {};
  }
}

export function createProgressionHandlers(deps: ProgressionHandlerDeps): {
  sc_poll: WorkerJobHandler;
  ingest_track: WorkerJobHandler;
  hydrate_track: WorkerJobHandler;
  token_refresh: WorkerJobHandler;
} {
  const fetchImpl = deps.fetchImpl ?? globalThis.fetch;
  const nowFn = deps.now ?? (() => new Date());

  const sc_poll: WorkerJobHandler = async ({ pool, logger, progress }) => {
    if (deps.soundCloudDisabled) {
      await alertDisabledProvider(pool, 'soundcloud', 'disabled');
      return { skipped: true, reason: 'soundcloud_disabled' };
    }
    const playlistId = deps.config.SOUNDCLOUD_REVIEW_PLAYLIST_ID;
    if (!playlistId) {
      await alertDisabledProvider(pool, 'soundcloud', 'playlist_not_configured');
      return { skipped: true, reason: 'SOUNDCLOUD_REVIEW_PLAYLIST_ID not configured' };
    }

    // Read encrypted token (no long TX held across HTTP).
    const token = await loadDecryptedOAuthToken(
      pool,
      'soundcloud',
      deps.config.WFDJ_TOKEN_ENC_KEY,
      deps.config.WFDJ_TOKEN_ENC_KEY_PREV,
    );
    if (!token) {
      await alertDisabledProvider(pool, 'soundcloud', 'not_enrolled');
      return { skipped: true, reason: 'no_soundcloud_token' };
    }
    if (token.lastError) {
      await alertDisabledProvider(pool, 'soundcloud', 'reauthorization_required');
      logger.warn('sc_poll_skipped_auth_error', { lastError: token.lastError });
      return { skipped: true, reason: 'oauth_error_pending_reauth' };
    }

    const accountRes = await pool.query<{ id: string }>(
      `SELECT id FROM soundcloud_accounts WHERE active = true ORDER BY is_dj_identity DESC, created_at ASC LIMIT 1`,
    );
    const accountId = accountRes.rows[0]?.id;
    if (!accountId) {
      await alertDisabledProvider(pool, 'soundcloud', 'no_active_account');
      return { skipped: true, reason: 'no_active_soundcloud_account' };
    }

    await progress('fetching_soundcloud_playlist');

    // External HTTP call strictly OUTSIDE any DB transaction.
    let tracks: SoundCloudTrackMeta[];
    try {
      tracks = await deps.soundCloud.getPlaylistTracks(playlistId, token.accessToken);
    } catch (err) {
      if (err instanceof SoundCloudRateLimitError) {
        logger.warn('sc_poll_rate_limited', { retryAfterSec: err.retryAfterSec });
        throw err;
      }
      throw err;
    }

    let capturedCount = 0;
    for (const track of tracks) {
      const inserted = await withTransaction(pool, async (client) => {
        const existingPl = await client.query<{ id: string }>(
          `SELECT id FROM soundcloud_playlist_tracks WHERE playlist_id = $1 AND track_id = $2`,
          [playlistId, track.trackId],
        );
        if (existingPl.rows.length > 0) return false;

        // Upsert song metadata-only (never audio/description/comments/artwork/waveforms).
        let songId: string;
        const existingSong = await client.query<{ id: string }>(
          `SELECT id FROM songs
            WHERE (external_platform = 'soundcloud' AND external_id = $1)
               OR (source_url = $2 AND deleted_at IS NULL)
            LIMIT 1`,
          [track.trackId, track.permalinkUrl],
        );

        if (existingSong.rows[0]) {
          songId = existingSong.rows[0].id;
        } else {
          const songRes = await client.query<{ id: string }>(
            `INSERT INTO songs (
               title, artist, external_platform, external_id, source_url,
               duration_ms, progression_status, hydration_status, last_source_kind
             )
             VALUES ($1, $2, 'soundcloud', $3, $4, $5, 'captured', 'metadata_only', 'soundcloud_playlist')
             RETURNING id`,
            [track.title, track.artist, track.trackId, track.permalinkUrl, track.durationMs],
          );
          songId = songRes.rows[0]!.id;
        }

        const plRow = await client.query<{ id: string }>(
          `INSERT INTO soundcloud_playlist_tracks (
             soundcloud_account_id, playlist_id, track_id, track_urn,
             title, artist, permalink_url, added_via, song_id, processed_at
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, 'soundcloud_playlist', $8, now())
           ON CONFLICT (playlist_id, track_id) DO NOTHING
           RETURNING id`,
          [
            accountId,
            playlistId,
            track.trackId,
            track.trackUrn,
            track.title,
            track.artist,
            track.permalinkUrl,
            songId,
          ],
        );
        if (plRow.rows.length === 0) return false;

        await client.query(
          `INSERT INTO source_events (
             source_kind, actor_type, actor_id, song_id, playlist_track_id, external_url, payload
           )
           VALUES ('soundcloud_playlist', 'system', 'wfdj-worker', $1, $2, $3, $4::jsonb)`,
          [
            songId,
            plRow.rows[0]!.id,
            track.permalinkUrl,
            JSON.stringify({ track_id: track.trackId, playlist_id: playlistId }),
          ],
        );

        await enqueueJob(client, {
          jobType: 'ingest_track',
          payload: {
            song_id: songId,
            source_url: track.permalinkUrl,
            platform: 'soundcloud',
            external_id: track.trackId,
          },
          idempotencyKey: `ingest:${songId}`,
          actorType: 'system',
          actorId: 'wfdj-worker',
        });

        return true;
      });

      if (inserted) capturedCount += 1;
    }

    await pool.query(
      `UPDATE soundcloud_accounts SET last_poll_at = now(), updated_at = now() WHERE id = $1`,
      [accountId],
    );

    return { playlist_tracks: tracks.length, newly_captured: capturedCount };
  };

  const ingest_track: WorkerJobHandler = async ({ job, pool, logger, progress }) => {
    const payload = job.payload as {
      song_id?: string;
      songId?: string;
      source_url?: string;
      sourceUrl?: string;
      platform?: string;
      append_to_playlist?: boolean;
      write_back_soundcloud?: boolean;
    };
    const appendToPlaylist = Boolean(
      payload.append_to_playlist ?? payload.write_back_soundcloud,
    );
    const songId = payload.song_id ?? payload.songId;
    if (!songId) {
      throw new Error('ingest_track payload missing song_id');
    }

    const songRes = await pool.query<{
      id: string;
      title: string | null;
      artist: string | null;
      source_url: string | null;
      external_platform: string | null;
      external_id: string | null;
      duration_ms: number | null;
      bpm: number | null;
      camelot: string | null;
      hydration_status: string;
    }>(
      `SELECT id, title, artist, source_url, external_platform, external_id,
              duration_ms, bpm, camelot, hydration_status
         FROM songs
        WHERE id = $1`,
      [songId],
    );
    const song = songRes.rows[0];
    if (!song) {
      throw new Error(`ingest_track: song '${songId}' not found`);
    }

    let title = song.title;
    let artist = song.artist;
    let durationMs = song.duration_ms;
    let sourceUrl = song.source_url ?? payload.source_url ?? payload.sourceUrl ?? null;
    let externalId = song.external_id;
    let platform = song.external_platform ?? payload.platform ?? null;

    await progress('fetching_track_metadata');

    // External metadata fetch strictly OUTSIDE DB TX.
    if (sourceUrl) {
      const resolved = deps.config.WFDJ_STUB
        ? validateAndCanonicalizeTrackUrl(sourceUrl)
        : await resolveAndCanonicalizeTrackUrl(sourceUrl, fetchImpl);
      sourceUrl = resolved.canonicalUrl;
      platform = platform ?? resolved.platform;
      externalId = externalId ?? resolved.externalId;

      if (platform === 'soundcloud') {
        const token = await loadDecryptedOAuthToken(
          pool,
          'soundcloud',
          deps.config.WFDJ_TOKEN_ENC_KEY,
          deps.config.WFDJ_TOKEN_ENC_KEY_PREV,
        );
        if (token && !token.lastError) {
          const meta = await deps.soundCloud.resolveTrackByUrl(sourceUrl, token.accessToken);
          if (meta) {
            title = title ?? meta.title;
            artist = artist ?? meta.artist;
            durationMs = durationMs ?? meta.durationMs;
            externalId = externalId ?? meta.trackId;
            sourceUrl = meta.permalinkUrl;
          }
          if (
            appendToPlaylist &&
            externalId &&
            deps.config.SOUNDCLOUD_REVIEW_PLAYLIST_ID
          ) {
            const appendRes = await deps.soundCloud.appendPlaylistTrack(
              deps.config.SOUNDCLOUD_REVIEW_PLAYLIST_ID,
              externalId,
              token.accessToken,
            );
            if (appendRes.nearCap) {
              await recordIncident(pool, {
                severity: appendRes.atCap ? 'error' : 'warn',
                source: 'soundcloud',
                message: `SoundCloud review playlist has ${appendRes.trackCount}/500 tracks${appendRes.atCap ? ' (cap reached)' : ' (nearing 500-track cap)'}.`,
                payload: { ...appendRes },
                dedupeKey: `sc_playlist_cap:${appendRes.playlistId}`,
                jobId: job.id,
              });
            }
          }
        }
      } else if (!title || !artist) {
        const fetcher =
          deps.fetchMetadataForExternalUrl ??
          ((u: string, p: string) => defaultFetchOembedMeta(u, p, fetchImpl));
        const meta = await fetcher(sourceUrl, platform ?? 'other');
        title = title ?? meta.title ?? null;
        artist = artist ?? meta.artist ?? null;
        durationMs = durationMs ?? meta.durationMs ?? null;
      }
    }

    // TX1: update song to 'ingested'
    await pool.query(
      `UPDATE songs
          SET title = COALESCE($2, title),
              artist = COALESCE($3, artist),
              source_url = COALESCE($4, source_url),
              external_platform = COALESCE($5, external_platform),
              external_id = COALESCE($6, external_id),
              duration_ms = COALESCE($7, duration_ms),
              progression_status = 'ingested',
              updated_at = now()
        WHERE id = $1`,
      [songId, title, artist, sourceUrl, platform, externalId, durationMs],
    );

    await progress('posting_rubric_card');

    // Post rubric card to `#wfdj-grades` (OUTSIDE DB TX).
    const cardBlocks = buildRubricCardBlocks({
      songId,
      title,
      artist,
      sourceUrl,
      progressionStatus: 'awaiting_grades',
      hydrationStatus: song.hydration_status,
      bpm: song.bpm,
      camelot: song.camelot,
    });

    let postedTs: string | null = null;
    if (deps.slack) {
      const res = await deps.slack.chat.postMessage({
        channel: deps.config.SLACK_CHANNEL_GRADES,
        text: `Grade track: ${artist ?? 'Unknown'} — ${title ?? 'Untitled'}`,
        blocks: cardBlocks,
      });
      postedTs = res.ts ?? null;
    } else {
      postedTs = `${Math.floor(nowFn().getTime() / 1000)}.000001`;
    }

    // TX2: persist slack_messages, slack_ingest_items, rubric_responses & set awaiting_grades.
    const rubricResponseId = await withTransaction(pool, async (client) => {
      const msgRes = await client.query<{ id: string }>(
        `INSERT INTO slack_messages (
           slack_team_id, slack_channel_id, slack_message_ts, slack_user_id, text, raw
         )
         VALUES ($1, $2, $3, 'wfdj-worker', $4, $5::jsonb)
         ON CONFLICT (slack_team_id, slack_channel_id, slack_message_ts)
         DO UPDATE SET text = EXCLUDED.text
         RETURNING id`,
        [
          deps.config.SLACK_TEAM_ID ?? 'T_UNKNOWN',
          deps.config.SLACK_CHANNEL_GRADES,
          postedTs,
          `${artist ?? 'Unknown'} — ${title ?? 'Untitled'}`,
          JSON.stringify({ song_id: songId }),
        ],
      );

      const ingestItemRes = await client.query<{ id: string }>(
        `INSERT INTO slack_ingest_items (
           slack_message_id, status, source_kind, source_url, song_id
         )
         VALUES ($1, 'rubric_sent', $2, $3, $4)
         RETURNING id`,
        [msgRes.rows[0]!.id, sourceUrl ? 'url' : 'file', sourceUrl, songId],
      );

      const rrRes = await client.query<{ id: string }>(
        `INSERT INTO rubric_responses (
           slack_ingest_item_id, slack_channel_id, slack_message_ts, prompt_payload
         )
         VALUES ($1, $2, $3, $4::jsonb)
         RETURNING id`,
        [
          ingestItemRes.rows[0]!.id,
          deps.config.SLACK_CHANNEL_GRADES,
          postedTs,
          JSON.stringify({ song_id: songId, title, artist, source_url: sourceUrl }),
        ],
      );

      await client.query(
        `UPDATE songs
            SET progression_status = 'awaiting_grades',
                updated_at = now()
          WHERE id = $1`,
        [songId],
      );

      return rrRes.rows[0]!.id;
    });

    logger.info('ingest_track_completed', { songId, rubricResponseId, postedTs });
    return { song_id: songId, rubric_response_id: rubricResponseId, slack_message_ts: postedTs };
  };

  const hydrate_track: WorkerJobHandler = async ({ job, pool, logger, progress }) => {
    const payload = job.payload as {
      song_id?: string;
      songId?: string;
      source?: 'r2_staging' | 'slack_file' | 'presign_request';
      upload_source?: 'r2_staging' | 'slack_file' | 'presign_request';
      staging_uri?: string;
      stagingUri?: string;
      url_private?: string;
      slack_url_private?: string;
      urlPrivate?: string;
      filename?: string;
      original_filename?: string;
      channel_id?: string;
      slack_channel_id?: string;
      channelId?: string;
      thread_ts?: string;
      slack_thread_ts?: string;
      threadTs?: string;
      uploaded_by?: string;
      ignore_duration_mismatch?: boolean;
      ignoreDurationMismatch?: boolean;
    };

    const songId = payload.song_id ?? payload.songId;
    if (!songId) {
      throw new Error('hydrate_track payload missing song_id');
    }

    const stagingUri = payload.staging_uri ?? payload.stagingUri ?? null;
    const urlPrivate = payload.url_private ?? payload.slack_url_private ?? payload.urlPrivate ?? null;
    const filename = payload.filename ?? payload.original_filename;
    const channelId =
      payload.channel_id ??
      payload.slack_channel_id ??
      payload.channelId ??
      job.slack_channel_id ??
      deps.config.SLACK_CHANNEL_GRADES;
    const threadTs =
      payload.thread_ts ??
      payload.slack_thread_ts ??
      payload.threadTs ??
      job.slack_message_ts ??
      undefined;
    const ignoreDurationMismatch = Boolean(
      payload.ignore_duration_mismatch ?? payload.ignoreDurationMismatch,
    );

    // Presign-only request from least-privilege wfdj-bot (which holds zero R2 creds per §4.3)
    if ((payload.source ?? payload.upload_source) === 'presign_request') {
      const targetStagingUri =
        stagingUri ??
        formatMediaUri(
          deps.config.R2_BUCKET_MEDIA ?? 'wfdj-media',
          `media/masters/${songId}/staging/${job.id.slice(0, 12)}`,
        );
      const putUrl = await deps.mediaStore.presignPut(targetStagingUri, { expiresInSec: 900 });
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
                stagingUri: targetStagingUri,
                channelId,
                threadTs: threadTs ?? null,
              }),
            },
          ],
        },
      ];
      await deps.slack?.chat.postMessage({
        channel: channelId,
        thread_ts: threadTs,
        text: `15-minute R2 lossless upload link for song ${songId}.`,
        blocks,
      });
      logger.info('hydrate_track_presign_posted', { songId, stagingUri: targetStagingUri });
      return { presigned: true, songId, stagingUri: targetStagingUri };
    }

    const songRes = await pool.query<{
      id: string;
      title: string | null;
      duration_ms: number | null;
    }>(`SELECT id, title, duration_ms FROM songs WHERE id = $1`, [songId]);
    const song = songRes.rows[0];
    if (!song) {
      throw new Error(`hydrate_track: song '${songId}' not found`);
    }

    await progress('downloading_lossless_upload');

    // 1. Download bytes from R2 staging or Slack private URL (OUTSIDE DB TX).
    let fileBytes: Buffer;
    if (stagingUri) {
      fileBytes = await deps.mediaStore.get(stagingUri);
    } else if (urlPrivate) {
      fileBytes = await downloadSlackPrivateFile(
        urlPrivate,
        deps.config.SLACK_BOT_TOKEN,
        fetchImpl,
      );
    } else {
      throw new Error('hydrate_track requires staging_uri or url_private');
    }

    await progress('probing_lossless_audio');

    // 2. Run ffprobe & validate (§6.3).
    const probe = deps.probeBuffer
      ? await deps.probeBuffer(fileBytes, filename)
      : await defaultProbeBuffer(fileBytes, deps.config.CACHE_ROOT, filename);

    const validation = validateLosslessProbe(probe, {
      sizeBytes: fileBytes.length,
      maxBytes: deps.config.HYDRATION_MAX_BYTES,
      expectedDurationMs: song.duration_ms,
      ignoreDurationMismatch,
    });

    if (!validation.ok) {
      if (validation.kind === 'duration_mismatch') {
        if (deps.slack) {
          await deps.slack?.chat.postMessage({
            channel: channelId,
            thread_ts: threadTs,
            text: validation.promptMessage ?? validation.reason,
            blocks: [
              {
                type: 'section',
                text: { type: 'mrkdwn', text: validation.promptMessage ?? validation.reason },
              },
              {
                type: 'actions',
                elements: [
                  {
                    type: 'button',
                    action_id: 'hydration_duration_override',
                    style: 'primary',
                    text: { type: 'plain_text', text: 'Use it anyway?' },
                    value: JSON.stringify({
                      songId,
                      stagingUri,
                      urlPrivate,
                      filename: filename ?? null,
                      channelId,
                      threadTs: threadTs ?? null,
                    }),
                  },
                ],
              },
            ],
          });
        }
        return {
          status: 'awaiting_duration_confirm',
          actual_duration_ms: validation.actualDurationMs,
          expected_duration_ms: validation.expectedDurationMs,
        };
      }

      // Hard refusal (lossy, wrong format, oversize, etc.): delete staging & report reason.
      if (stagingUri) {
        await deps.mediaStore.delete(stagingUri).catch(() => undefined);
      }
      if (deps.slack) {
        await deps.slack?.chat.postMessage({
          channel: channelId,
          thread_ts: threadTs,
          text: `Hydration rejected: ${validation.reason}`,
        });
      }
      return { status: 'rejected', reason: validation.reason };
    }

    // 3. Compute SHA-256 and check duplicate across songs.
    const digest = sha256Hex(fileBytes);
    const dupRes = await pool.query<{ id: string; title: string | null }>(
      `SELECT id, title
         FROM songs
        WHERE master_sha256 = $1
          AND id <> $2
          AND deleted_at IS NULL
        LIMIT 1`,
      [digest, songId],
    );
    if (dupRes.rows[0]) {
      if (stagingUri) {
        await deps.mediaStore.delete(stagingUri).catch(() => undefined);
      }
      const msg = `Duplicate audio file (SHA-256 \`${digest.slice(0, 12)}\`) already stored on song \`${dupRes.rows[0].id}\` (${dupRes.rows[0].title ?? 'Untitled'}).`;
      if (deps.slack) {
        await deps.slack?.chat.postMessage({
          channel: channelId,
          thread_ts: threadTs,
          text: msg,
        });
      }
      return { status: 'duplicate', duplicate_song_id: dupRes.rows[0].id, sha256: digest };
    }

    // 4. Store immutable master in R2 (OUTSIDE DB TX).
    await progress('uploading_master_to_r2');
    const masterUri = formatMediaUri(
      deps.config.R2_BUCKET_MEDIA,
      `media/masters/${songId}/${digest.slice(0, 12)}.${validation.extension}`,
    );
    const contentType =
      validation.extension === 'flac'
        ? 'audio/flac'
        : validation.extension === 'aiff'
          ? 'audio/aiff'
          : 'audio/wav';

    await deps.mediaStore.put(masterUri, fileBytes, {
      contentType,
      metadata: {
        song_id: songId,
        sha256: digest,
      },
    });

    // 5. Commit media_objects + songs update + pending deconstruct_track job (NO GPU BOOT!).
    const deconstructJobId = await withTransaction(pool, async (client) => {
      await client.query(
        `INSERT INTO media_objects (
           uri, sha256, bytes, kind, owner_table, owner_id, uploaded_by, metadata
         )
         VALUES ($1, $2, $3, 'master', 'songs', $4, $5, $6::jsonb)
         ON CONFLICT (uri) DO UPDATE
           SET sha256 = EXCLUDED.sha256,
               bytes = EXCLUDED.bytes,
               metadata = EXCLUDED.metadata`,
        [
          masterUri,
          digest,
          fileBytes.length,
          songId,
          payload.uploaded_by ?? job.actor_id,
          JSON.stringify({
            container: validation.container,
            codec: validation.codecName,
            sample_rate_hz: validation.sampleRateHz,
            bit_depth: validation.bitDepth,
            is_float: validation.isFloat,
            channels: validation.channels,
            duration_ms: validation.durationMs,
          }),
        ],
      );

      await client.query(
        `UPDATE songs
            SET master_uri = $2,
                master_sha256 = $3,
                hydration_status = 'awaiting_deconstruct',
                hydration_error = NULL,
                duration_ms = COALESCE(duration_ms, $4),
                updated_at = now()
          WHERE id = $1`,
        [songId, masterUri, digest, validation.durationMs],
      );

      const enq = await enqueueJob(client, {
        jobType: 'deconstruct_track',
        payload: {
          song_id: songId,
          master_uri: masterUri,
          master_sha256: digest,
        },
        idempotencyKey: `${songId}:${digest}`,
        slackChannelId: channelId,
        slackMessageTs: threadTs ?? null,
        actorType: job.actor_type,
        actorId: job.actor_id,
      });

      return enq.job.id;
    });

    // 6. Clean up R2 staging file (OUTSIDE DB TX).
    if (stagingUri) {
      await deps.mediaStore.delete(stagingUri).catch((err) => {
        logger.warn('hydrate_staging_cleanup_failed', { stagingUri, err });
      });
    }

    // 7. Ask human for 5-option master_source (`beatport | bandcamp | dj_pool | own_recording | other`).
    if (deps.slack) {
      await deps.slack?.chat.postMessage({
        channel: channelId,
        thread_ts: threadTs,
        text: 'Lossless master stored in R2. Please select the master source.',
        blocks: buildMasterSourcePromptBlocks(songId),
      });
    }

    logger.info('hydrate_track_completed', {
      songId,
      masterUri,
      sha256: digest,
      deconstructJobId,
    });

    return {
      status: 'hydrated_pending_deconstruct',
      song_id: songId,
      master_uri: masterUri,
      sha256: digest,
      deconstruct_job_id: deconstructJobId,
    };
  };

  const token_refresh: WorkerJobHandler = async ({ job, pool, logger, progress }) => {
    const now = nowFn();
    const res = await pool.query<{
      provider: OAuthProvider;
      access_expires_at: Date | string | null;
      last_refresh_at: Date | string | null;
      updated_at: Date | string;
    }>(
      `SELECT provider, access_expires_at, last_refresh_at, updated_at
         FROM oauth_tokens
        WHERE provider = 'soundcloud'`,
    );

    const refreshed: string[] = [];
    for (const row of res.rows) {
      const expiresAt = row.access_expires_at ? new Date(row.access_expires_at) : null;
      const lastRef = new Date(row.last_refresh_at ?? row.updated_at);
      if (!expiresAt) continue;

      const totalLifeMs = Math.max(60_000, expiresAt.getTime() - lastRef.getTime());
      const halfLifeAt = new Date(lastRef.getTime() + totalLifeMs / 2);
      if (now.getTime() < halfLifeAt.getTime()) {
        continue;
      }

      const token = await loadDecryptedOAuthToken(
        pool,
        row.provider,
        deps.config.WFDJ_TOKEN_ENC_KEY,
        deps.config.WFDJ_TOKEN_ENC_KEY_PREV,
      );
      if (!token?.refreshToken) continue;

      await progress(`refreshing_${row.provider}_token`);

      try {
        // HTTP refresh OUTSIDE DB TX.
        const nextTok = await deps.soundCloud.refreshAccessToken(token.refreshToken);
        const nextAccessExp = new Date(now.getTime() + nextTok.expiresInSec * 1000);
        const nextRefreshExp = nextTok.refreshExpiresInSec
          ? new Date(now.getTime() + nextTok.refreshExpiresInSec * 1000)
          : null;

        // Atomic single-use refresh token commit in one TX.
        await withTransaction(pool, async (client) => {
          await saveEncryptedOAuthToken(client, {
            provider: row.provider,
            accessToken: nextTok.accessToken,
            refreshToken: nextTok.refreshToken,
            accessExpiresAt: nextAccessExp,
            refreshExpiresAt: nextRefreshExp,
            scopes: nextTok.scope ?? token.scopes,
            accountRef: token.accountRef,
            encKeyB64: deps.config.WFDJ_TOKEN_ENC_KEY,
          });
        });

        refreshed.push(row.provider);
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        await pool.query(
          `UPDATE oauth_tokens SET last_error = $2, updated_at = now() WHERE provider = $1`,
          [row.provider, errMsg],
        );
        await recordIncident(pool, {
          severity: 'error',
          source: row.provider,
          message: `OAuth token refresh failed for ${row.provider}: ${errMsg}. Re-authorize via /ops ${row.provider}-auth.`,
          dedupeKey: `oauth_refresh_fail:${row.provider}`,
          jobId: job.id,
        });
        logger.error('oauth_token_refresh_failed', { provider: row.provider, err });
      }
    }

    return { refreshed };
  };

  return { sc_poll, ingest_track, hydrate_track, token_refresh };
}
