/**
 * TikTok Display API v2 client (`user.info.basic`, `user.info.stats`, `video.list`),
 * OAuth token exchange & refresh reading dynamic `expires_in` & `refresh_expires_in`
 * from every response (persisted AES-256-GCM encrypted in `oauth_tokens`), and
 * deterministic offline `StubTikTokDisplayClient` for `WFDJ_STUB=1` and tests
 * (WFDJ-PRD.md v2.1 §4.3, §9.3, §9.4).
 */

import { z } from 'zod';
import type { Queryable } from '../../shared/index.js';
import {
  loadDecryptedOAuthToken,
  saveEncryptedOAuthToken,
  type StoredOAuthToken,
} from './soundcloud.js';

export const TIKTOK_DISPLAY_SCOPES = 'user.info.basic,user.info.stats,video.list';
export const TIKTOK_API_BASE_URL = 'https://open.tiktokapis.com';
export const TIKTOK_AUTH_URL = 'https://www.tiktok.com/v2/auth/authorize/';
export const TIKTOK_VIDEO_QUERY_BATCH_SIZE = 20;

export const TIKTOK_VIDEO_FIELDS = [
  'id',
  'title',
  'video_description',
  'create_time',
  'duration',
  'share_url',
  'view_count',
  'like_count',
  'comment_count',
  'share_count',
] as const;

export const TIKTOK_USER_FIELDS = [
  'open_id',
  'display_name',
  'follower_count',
  'following_count',
  'likes_count',
  'video_count',
] as const;

// --- Zod Schemas ---

const tiktokErrorSchema = z
  .object({
    code: z.string().optional(),
    message: z.string().optional(),
    log_id: z.string().optional(),
  })
  .optional();

const tiktokTokenResponseRawSchema = z.object({
  open_id: z.string().optional(),
  scope: z.string().optional(),
  access_token: z.string().min(1),
  expires_in: z.coerce.number().int().positive(),
  refresh_token: z.string().min(1).optional(),
  refresh_expires_in: z.coerce.number().int().positive().optional(),
  token_type: z.string().optional(),
  error: z.string().optional(),
  error_description: z.string().optional(),
});

const tiktokVideoRawSchema = z.object({
  id: z.string().min(1),
  title: z.string().optional().default(''),
  video_description: z.string().optional().default(''),
  create_time: z.coerce.number().int().nonnegative().optional().default(0),
  duration: z.coerce.number().nonnegative().optional().default(0),
  share_url: z.string().optional().nullable().default(null),
  view_count: z.coerce.number().int().nonnegative().optional().default(0),
  like_count: z.coerce.number().int().nonnegative().optional().default(0),
  comment_count: z.coerce.number().int().nonnegative().optional().default(0),
  share_count: z.coerce.number().int().nonnegative().optional().default(0),
});

const tiktokVideoQueryResponseSchema = z.object({
  data: z
    .object({
      videos: z.array(tiktokVideoRawSchema).optional().default([]),
    })
    .optional(),
  error: tiktokErrorSchema,
});

const tiktokVideoListResponseSchema = z.object({
  data: z
    .object({
      videos: z.array(tiktokVideoRawSchema).optional().default([]),
      cursor: z.coerce.number().int().optional().nullable().default(null),
      has_more: z.boolean().optional().default(false),
    })
    .optional(),
  error: tiktokErrorSchema,
});

const tiktokUserInfoResponseSchema = z.object({
  data: z
    .object({
      user: z.object({
        open_id: z.string().optional().default(''),
        display_name: z.string().optional().default(''),
        follower_count: z.coerce.number().int().nonnegative().optional().default(0),
        following_count: z.coerce.number().int().nonnegative().optional().default(0),
        likes_count: z.coerce.number().int().nonnegative().optional().default(0),
        video_count: z.coerce.number().int().nonnegative().optional().default(0),
      }),
    })
    .optional(),
  error: tiktokErrorSchema,
});

// --- Public Types ---

export interface TikTokTokenResponse {
  openId: string | null;
  accessToken: string;
  refreshToken: string | null;
  /** Dynamic access token TTL in seconds read verbatim from TikTok's `expires_in`. */
  expiresInSec: number;
  /** Dynamic refresh token TTL in seconds read verbatim from TikTok's `refresh_expires_in`. */
  refreshExpiresInSec: number | null;
  scope: string | null;
  tokenType: string;
}

export interface TikTokVideo {
  id: string;
  title: string;
  videoDescription: string;
  createTimeSec: number;
  durationSec: number;
  shareUrl: string | null;
  viewCount: number;
  likeCount: number;
  commentCount: number;
  shareCount: number;
}

export interface TikTokVideoListPage {
  videos: TikTokVideo[];
  cursor: number | null;
  hasMore: boolean;
}

export interface TikTokUserInfo {
  openId: string;
  displayName: string;
  followerCount: number;
  followingCount: number;
  likesCount: number;
  videoCount: number;
}

export class TikTokRateLimitError extends Error {
  readonly retryAfterSec: number;

  constructor(retryAfterSec: number, message = 'TikTok Display API rate limited (HTTP 429)') {
    super(message);
    this.name = 'TikTokRateLimitError';
    this.retryAfterSec = Math.max(1, retryAfterSec);
  }
}

export class TikTokApiError extends Error {
  readonly code: string;
  readonly httpStatus?: number;
  readonly logId?: string;

  constructor(
    message: string,
    opts: { code?: string; httpStatus?: number; logId?: string } = {},
  ) {
    super(message);
    this.name = 'TikTokApiError';
    this.code = opts.code ?? 'api_error';
    this.httpStatus = opts.httpStatus;
    this.logId = opts.logId;
  }
}

export interface TikTokDisplayClient {
  /** Exchanges an authorization code for access + refresh tokens. */
  exchangeAuthorizationCode(code: string, codeVerifier?: string): Promise<TikTokTokenResponse>;
  /** Refreshes tokens reading dynamic `expires_in` & `refresh_expires_in` from response. */
  refreshAccessToken(refreshToken: string): Promise<TikTokTokenResponse>;
  /** POST `/v2/video/query/` — fetches stats for specific video IDs (scheduled T+24h/72h/7d pulls). */
  queryVideos(accessToken: string, videoIds: readonly string[]): Promise<TikTokVideo[]>;
  /** POST `/v2/video/list/` — single page of account videos. */
  listVideos(
    accessToken: string,
    opts?: { cursor?: number | null; maxCount?: number },
  ): Promise<TikTokVideoListPage>;
  /** POST `/v2/video/list/` — paginates through all account videos for nightly reconcile. */
  listAllVideos(accessToken: string, maxPages?: number): Promise<TikTokVideo[]>;
  /** GET `/v2/user/info/` — fetches follower count & account profile stats. */
  getUserInfo(accessToken: string): Promise<TikTokUserInfo>;
}

// --- Helpers ---

export interface TikTokAuthUrlParams {
  clientKey: string;
  redirectUri: string;
  state: string;
  scope?: string;
  codeChallenge?: string;
}

export function buildTikTokAuthUrl(params: TikTokAuthUrlParams): string {
  const url = new URL(TIKTOK_AUTH_URL);
  url.searchParams.set('client_key', params.clientKey);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', params.scope ?? TIKTOK_DISPLAY_SCOPES);
  url.searchParams.set('redirect_uri', params.redirectUri);
  url.searchParams.set('state', params.state);
  if (params.codeChallenge) {
    url.searchParams.set('code_challenge', params.codeChallenge);
    url.searchParams.set('code_challenge_method', 'S256');
  }
  return url.toString();
}

export function parseTikTokVideoIdFromUrl(url: string): string | null {
  const m = /\/video\/(\d+)/.exec(url);
  return m ? m[1]! : null;
}

function mapRawVideo(raw: z.infer<typeof tiktokVideoRawSchema>): TikTokVideo {
  return {
    id: raw.id,
    title: raw.title,
    videoDescription: raw.video_description,
    createTimeSec: raw.create_time,
    durationSec: raw.duration,
    shareUrl: raw.share_url,
    viewCount: raw.view_count,
    likeCount: raw.like_count,
    commentCount: raw.comment_count,
    shareCount: raw.share_count,
  };
}

function assertNoTikTokError(
  error: { code?: string; message?: string; log_id?: string } | undefined,
  endpoint: string,
  httpStatus: number,
): void {
  if (error && error.code && error.code !== 'ok') {
    throw new TikTokApiError(
      `TikTok ${endpoint} returned error '${error.code}': ${error.message ?? 'unknown error'}`,
      { code: error.code, httpStatus, logId: error.log_id },
    );
  }
}

// --- Real HTTP TikTok Display API v2 Client ---

export interface HttpTikTokDisplayClientConfig {
  clientKey: string;
  clientSecret: string;
  redirectUri?: string;
  apiBaseUrl?: string;
  fetchImpl?: typeof fetch;
}

export class HttpTikTokDisplayClient implements TikTokDisplayClient {
  private readonly clientKey: string;
  private readonly clientSecret: string;
  private readonly redirectUri: string;
  private readonly apiBaseUrl: string;
  private readonly fetchImpl: typeof fetch;

  constructor(cfg: HttpTikTokDisplayClientConfig) {
    if (!cfg.clientKey || !cfg.clientSecret) {
      throw new Error('HttpTikTokDisplayClient requires clientKey and clientSecret');
    }
    this.clientKey = cfg.clientKey;
    this.clientSecret = cfg.clientSecret;
    this.redirectUri = cfg.redirectUri ?? '';
    this.apiBaseUrl = (cfg.apiBaseUrl ?? TIKTOK_API_BASE_URL).replace(/\/+$/, '');
    this.fetchImpl = cfg.fetchImpl ?? globalThis.fetch;
  }

  private checkRateLimit(resp: Response): void {
    if (resp.status === 429) {
      const retryHeader = resp.headers.get('retry-after');
      const retrySec = retryHeader ? Number.parseInt(retryHeader, 10) : 60;
      throw new TikTokRateLimitError(Number.isFinite(retrySec) ? retrySec : 60);
    }
  }

  private parseTokenPayload(rawJson: unknown, endpoint: string, status: number): TikTokTokenResponse {
    const obj = rawJson as Record<string, unknown> | null;
    if (obj && typeof obj.error === 'string' && obj.error.length > 0 && obj.error !== 'ok') {
      throw new TikTokApiError(
        `TikTok ${endpoint} OAuth error '${obj.error}': ${String(obj.error_description ?? '')}`,
        { code: obj.error, httpStatus: status },
      );
    }
    const parsed = tiktokTokenResponseRawSchema.parse(rawJson);
    return {
      openId: parsed.open_id ?? null,
      accessToken: parsed.access_token,
      refreshToken: parsed.refresh_token ?? null,
      expiresInSec: parsed.expires_in,
      refreshExpiresInSec: parsed.refresh_expires_in ?? null,
      scope: parsed.scope ?? null,
      tokenType: parsed.token_type ?? 'Bearer',
    };
  }

  async exchangeAuthorizationCode(
    code: string,
    codeVerifier?: string,
  ): Promise<TikTokTokenResponse> {
    const body = new URLSearchParams({
      client_key: this.clientKey,
      client_secret: this.clientSecret,
      code,
      grant_type: 'authorization_code',
      redirect_uri: this.redirectUri,
    });
    if (codeVerifier) {
      body.set('code_verifier', codeVerifier);
    }

    const resp = await this.fetchImpl(`${this.apiBaseUrl}/v2/oauth/token/`, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        accept: 'application/json',
      },
      body: body.toString(),
    });
    this.checkRateLimit(resp);
    if (!resp.ok) {
      const text = await resp.text().catch(() => '');
      throw new TikTokApiError(
        `TikTok /v2/oauth/token/ exchange failed (HTTP ${resp.status}): ${text.slice(0, 200)}`,
        { httpStatus: resp.status },
      );
    }
    const json: unknown = await resp.json();
    return this.parseTokenPayload(json, '/v2/oauth/token/', resp.status);
  }

  async refreshAccessToken(refreshToken: string): Promise<TikTokTokenResponse> {
    const body = new URLSearchParams({
      client_key: this.clientKey,
      client_secret: this.clientSecret,
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
    });

    const resp = await this.fetchImpl(`${this.apiBaseUrl}/v2/oauth/token/`, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        accept: 'application/json',
      },
      body: body.toString(),
    });
    this.checkRateLimit(resp);
    if (!resp.ok) {
      const text = await resp.text().catch(() => '');
      throw new TikTokApiError(
        `TikTok /v2/oauth/token/ refresh failed (HTTP ${resp.status}): ${text.slice(0, 200)}`,
        { httpStatus: resp.status },
      );
    }
    const json: unknown = await resp.json();
    return this.parseTokenPayload(json, '/v2/oauth/token/', resp.status);
  }

  async queryVideos(accessToken: string, videoIds: readonly string[]): Promise<TikTokVideo[]> {
    const uniqueIds = Array.from(new Set(videoIds.map((id) => id.trim()).filter(Boolean)));
    if (uniqueIds.length === 0) return [];

    const fieldsParam = TIKTOK_VIDEO_FIELDS.join(',');
    const results: TikTokVideo[] = [];

    for (let i = 0; i < uniqueIds.length; i += TIKTOK_VIDEO_QUERY_BATCH_SIZE) {
      const batch = uniqueIds.slice(i, i + TIKTOK_VIDEO_QUERY_BATCH_SIZE);
      const url = new URL(`${this.apiBaseUrl}/v2/video/query/`);
      url.searchParams.set('fields', fieldsParam);

      const resp = await this.fetchImpl(url.toString(), {
        method: 'POST',
        headers: {
          authorization: `Bearer ${accessToken}`,
          'content-type': 'application/json',
          accept: 'application/json',
        },
        body: JSON.stringify({
          filters: {
            video_ids: batch,
          },
        }),
      });
      this.checkRateLimit(resp);
      if (!resp.ok) {
        const text = await resp.text().catch(() => '');
        throw new TikTokApiError(
          `TikTok POST /v2/video/query/ failed (HTTP ${resp.status}): ${text.slice(0, 200)}`,
          { httpStatus: resp.status },
        );
      }

      const json = tiktokVideoQueryResponseSchema.parse(await resp.json());
      assertNoTikTokError(json.error, '/v2/video/query/', resp.status);
      for (const raw of json.data?.videos ?? []) {
        results.push(mapRawVideo(raw));
      }
    }

    return results;
  }

  async listVideos(
    accessToken: string,
    opts: { cursor?: number | null; maxCount?: number } = {},
  ): Promise<TikTokVideoListPage> {
    const maxCount = Math.max(1, Math.min(20, opts.maxCount ?? 20));
    const url = new URL(`${this.apiBaseUrl}/v2/video/list/`);
    url.searchParams.set('fields', TIKTOK_VIDEO_FIELDS.join(','));

    const payload: Record<string, unknown> = { max_count: maxCount };
    if (opts.cursor !== undefined && opts.cursor !== null) {
      payload.cursor = opts.cursor;
    }

    const resp = await this.fetchImpl(url.toString(), {
      method: 'POST',
      headers: {
        authorization: `Bearer ${accessToken}`,
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify(payload),
    });
    this.checkRateLimit(resp);
    if (!resp.ok) {
      const text = await resp.text().catch(() => '');
      throw new TikTokApiError(
        `TikTok POST /v2/video/list/ failed (HTTP ${resp.status}): ${text.slice(0, 200)}`,
        { httpStatus: resp.status },
      );
    }

    const json = tiktokVideoListResponseSchema.parse(await resp.json());
    assertNoTikTokError(json.error, '/v2/video/list/', resp.status);

    return {
      videos: (json.data?.videos ?? []).map(mapRawVideo),
      cursor: json.data?.cursor ?? null,
      hasMore: json.data?.has_more ?? false,
    };
  }

  async listAllVideos(accessToken: string, maxPages = 25): Promise<TikTokVideo[]> {
    const all: TikTokVideo[] = [];
    const seen = new Set<string>();
    let cursor: number | null = null;

    for (let page = 0; page < maxPages; page++) {
      const res = await this.listVideos(accessToken, { cursor, maxCount: 20 });
      for (const video of res.videos) {
        if (!seen.has(video.id)) {
          seen.add(video.id);
          all.push(video);
        }
      }
      if (!res.hasMore || res.cursor === null || res.cursor === cursor) {
        break;
      }
      cursor = res.cursor;
    }

    return all;
  }

  async getUserInfo(accessToken: string): Promise<TikTokUserInfo> {
    const url = new URL(`${this.apiBaseUrl}/v2/user/info/`);
    url.searchParams.set('fields', TIKTOK_USER_FIELDS.join(','));

    const resp = await this.fetchImpl(url.toString(), {
      method: 'GET',
      headers: {
        authorization: `Bearer ${accessToken}`,
        accept: 'application/json',
      },
    });
    this.checkRateLimit(resp);
    if (!resp.ok) {
      const text = await resp.text().catch(() => '');
      throw new TikTokApiError(
        `TikTok GET /v2/user/info/ failed (HTTP ${resp.status}): ${text.slice(0, 200)}`,
        { httpStatus: resp.status },
      );
    }

    const json = tiktokUserInfoResponseSchema.parse(await resp.json());
    assertNoTikTokError(json.error, '/v2/user/info/', resp.status);
    const user = json.data?.user;
    if (!user) {
      throw new TikTokApiError('TikTok /v2/user/info/ returned empty user object', {
        httpStatus: resp.status,
      });
    }

    return {
      openId: user.open_id,
      displayName: user.display_name,
      followerCount: user.follower_count,
      followingCount: user.following_count,
      likesCount: user.likes_count,
      videoCount: user.video_count,
    };
  }
}

// --- Encrypted `oauth_tokens` Refresh & Vault Integration (§4.3, §9.4) ---

export interface TikTokTokenRefreshOptions {
  client: Queryable;
  tiktok: TikTokDisplayClient;
  encKeyB64: string;
  prevEncKeyB64?: string;
  now?: () => Date;
  /** Minimum remaining validity before proactively refreshing (default 300 s). */
  minValidSec?: number;
}

/**
 * Refreshes the TikTok OAuth token via `/v2/oauth/token/`, reading dynamic
 * `expires_in` and `refresh_expires_in` from the response and persisting the
 * newly encrypted access & refresh tokens in `oauth_tokens`.
 *
 * NEVER holds a Postgres transaction open across the external HTTP refresh call.
 */
export async function refreshAndPersistTikTokToken(
  opts: TikTokTokenRefreshOptions,
  existing?: StoredOAuthToken | null,
): Promise<StoredOAuthToken> {
  const now = opts.now ?? (() => new Date());
  const stored =
    existing ??
    (await loadDecryptedOAuthToken(opts.client, 'tiktok', opts.encKeyB64, opts.prevEncKeyB64));

  if (!stored || !stored.refreshToken) {
    throw new Error('No TikTok refresh token stored in oauth_tokens; run /ops tiktok-auth first');
  }

  // External HTTP call outside any DB transaction
  const refreshed = await opts.tiktok.refreshAccessToken(stored.refreshToken);
  const nowMs = now().getTime();
  const accessExpiresAt = new Date(nowMs + refreshed.expiresInSec * 1000);
  const refreshExpiresAt =
    refreshed.refreshExpiresInSec !== null
      ? new Date(nowMs + refreshed.refreshExpiresInSec * 1000)
      : stored.refreshExpiresAt;

  await saveEncryptedOAuthToken(opts.client, {
    provider: 'tiktok',
    accessToken: refreshed.accessToken,
    refreshToken: refreshed.refreshToken ?? stored.refreshToken,
    accessExpiresAt,
    refreshExpiresAt,
    scopes: refreshed.scope ?? stored.scopes ?? TIKTOK_DISPLAY_SCOPES,
    accountRef: refreshed.openId ?? stored.accountRef,
    encKeyB64: opts.encKeyB64,
  });

  return {
    provider: 'tiktok',
    accessToken: refreshed.accessToken,
    refreshToken: refreshed.refreshToken ?? stored.refreshToken,
    accessExpiresAt,
    refreshExpiresAt,
    scopes: refreshed.scope ?? stored.scopes ?? TIKTOK_DISPLAY_SCOPES,
    accountRef: refreshed.openId ?? stored.accountRef,
    lastRefreshAt: new Date(nowMs),
    lastError: null,
    updatedAt: new Date(nowMs),
  };
}

/**
 * Loads the decrypted TikTok access token from `oauth_tokens`, transparently
 * refreshing and persisting dynamic lifetimes if expired or expiring within `minValidSec`.
 */
export async function getValidTikTokAccessToken(
  opts: TikTokTokenRefreshOptions,
): Promise<{ accessToken: string; refreshed: boolean; token: StoredOAuthToken }> {
  const now = opts.now ?? (() => new Date());
  const minValidMs = (opts.minValidSec ?? 300) * 1000;

  const stored = await loadDecryptedOAuthToken(
    opts.client,
    'tiktok',
    opts.encKeyB64,
    opts.prevEncKeyB64,
  );
  if (!stored) {
    throw new Error('TikTok OAuth token not found in oauth_tokens; run /ops tiktok-auth first');
  }

  const expiresMs = stored.accessExpiresAt?.getTime() ?? 0;
  const needsRefresh =
    stored.accessExpiresAt !== null && expiresMs - now().getTime() <= minValidMs;

  if (!needsRefresh) {
    return { accessToken: stored.accessToken, refreshed: false, token: stored };
  }

  const updated = await refreshAndPersistTikTokToken(opts, stored);
  return { accessToken: updated.accessToken, refreshed: true, token: updated };
}

// --- Deterministic Offline Stub Client (`WFDJ_STUB=1`) ---

export class StubTikTokDisplayClient implements TikTokDisplayClient {
  private readonly videos = new Map<string, TikTokVideo>();
  private userInfo: TikTokUserInfo = {
    openId: 'tt_stub_open_id',
    displayName: 'World Famous DJ (Stub)',
    followerCount: 4_250,
    followingCount: 180,
    likesCount: 92_400,
    videoCount: 0,
  };
  private nextExpiresInSec = 86_400;
  private nextRefreshExpiresInSec = 31_536_000;
  public refreshCount = 0;
  public queryCalls: string[][] = [];
  public listCalls = 0;

  seedVideos(videos: readonly TikTokVideo[]): void {
    this.videos.clear();
    for (const v of videos) {
      this.videos.set(v.id, { ...v });
    }
    this.userInfo = { ...this.userInfo, videoCount: this.videos.size };
  }

  upsertVideo(video: TikTokVideo): void {
    this.videos.set(video.id, { ...video });
    this.userInfo = { ...this.userInfo, videoCount: this.videos.size };
  }

  removeVideo(videoId: string): void {
    this.videos.delete(videoId);
    this.userInfo = { ...this.userInfo, videoCount: this.videos.size };
  }

  seedUserInfo(info: Partial<TikTokUserInfo>): void {
    this.userInfo = { ...this.userInfo, ...info };
  }

  setTokenLifetimes(expiresInSec: number, refreshExpiresInSec: number): void {
    this.nextExpiresInSec = expiresInSec;
    this.nextRefreshExpiresInSec = refreshExpiresInSec;
  }

  async exchangeAuthorizationCode(code: string): Promise<TikTokTokenResponse> {
    return {
      openId: this.userInfo.openId,
      accessToken: `tt_stub_access_${code}`,
      refreshToken: `tt_stub_refresh_${code}_0`,
      expiresInSec: this.nextExpiresInSec,
      refreshExpiresInSec: this.nextRefreshExpiresInSec,
      scope: TIKTOK_DISPLAY_SCOPES,
      tokenType: 'Bearer',
    };
  }

  async refreshAccessToken(refreshToken: string): Promise<TikTokTokenResponse> {
    this.refreshCount += 1;
    return {
      openId: this.userInfo.openId,
      accessToken: `tt_stub_access_refreshed_${this.refreshCount}`,
      refreshToken: `${refreshToken}_rot_${this.refreshCount}`,
      expiresInSec: this.nextExpiresInSec,
      refreshExpiresInSec: this.nextRefreshExpiresInSec,
      scope: TIKTOK_DISPLAY_SCOPES,
      tokenType: 'Bearer',
    };
  }

  async queryVideos(_accessToken: string, videoIds: readonly string[]): Promise<TikTokVideo[]> {
    this.queryCalls.push([...videoIds]);
    const out: TikTokVideo[] = [];
    for (const id of videoIds) {
      const found = this.videos.get(id);
      if (found) out.push({ ...found });
    }
    return out;
  }

  async listVideos(
    _accessToken: string,
    opts: { cursor?: number | null; maxCount?: number } = {},
  ): Promise<TikTokVideoListPage> {
    this.listCalls += 1;
    const all = Array.from(this.videos.values());
    const start = opts.cursor ?? 0;
    const maxCount = Math.max(1, Math.min(20, opts.maxCount ?? 20));
    const slice = all.slice(start, start + maxCount).map((v) => ({ ...v }));
    const nextCursor = start + slice.length;
    const hasMore = nextCursor < all.length;
    return {
      videos: slice,
      cursor: hasMore ? nextCursor : null,
      hasMore,
    };
  }

  async listAllVideos(accessToken: string, maxPages = 25): Promise<TikTokVideo[]> {
    const all: TikTokVideo[] = [];
    let cursor: number | null = null;
    for (let i = 0; i < maxPages; i++) {
      const page = await this.listVideos(accessToken, { cursor, maxCount: 20 });
      all.push(...page.videos);
      if (!page.hasMore || page.cursor === null) break;
      cursor = page.cursor;
    }
    return all;
  }

  async getUserInfo(_accessToken: string): Promise<TikTokUserInfo> {
    return { ...this.userInfo };
  }
}

export interface CreateTikTokDisplayClientConfig {
  WFDJ_STUB?: boolean;
  TIKTOK_CLIENT_KEY?: string;
  TIKTOK_CLIENT_SECRET?: string;
  TIKTOK_REDIRECT_URI?: string;
}

export function createTikTokDisplayClient(
  cfg: CreateTikTokDisplayClientConfig,
): TikTokDisplayClient {
  if (cfg.WFDJ_STUB) {
    return new StubTikTokDisplayClient();
  }
  if (!cfg.TIKTOK_CLIENT_KEY || !cfg.TIKTOK_CLIENT_SECRET) {
    throw new Error(
      'TIKTOK_CLIENT_KEY and TIKTOK_CLIENT_SECRET are required when WFDJ_STUB is not enabled',
    );
  }
  return new HttpTikTokDisplayClient({
    clientKey: cfg.TIKTOK_CLIENT_KEY,
    clientSecret: cfg.TIKTOK_CLIENT_SECRET,
    redirectUri: cfg.TIKTOK_REDIRECT_URI,
  });
}
