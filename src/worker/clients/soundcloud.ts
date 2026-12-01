/**
 * SoundCloud OAuth 2.1 PKCE client, multi-host track URL validator/canonicalizer,
 * encrypted token vault helpers, metadata-only playlist read, and serialized
 * playlist append with 500-track cap monitoring (WFDJ-PRD.md §4.3, §6.1).
 *
 * POLICY (§6.1): WFDJ NEVER downloads, streams, fingerprints, or analyses
 * SoundCloud audio, and stores ONLY track_id, track_urn, permalink_url,
 * title, artist, and duration_ms (no descriptions, comments, artwork, or waveforms).
 */

import { createHash, randomBytes } from 'node:crypto';
import {
  decryptToken,
  encryptToken,
  type OAuthProvider,
  type Queryable,
} from '../../shared/index.js';

export type TrackPlatform =
  | 'soundcloud'
  | 'beatport'
  | 'bandcamp'
  | 'youtube'
  | 'spotify';

export interface CanonicalTrackUrl {
  platform: TrackPlatform;
  canonicalUrl: string;
  externalId: string | null;
  needsRedirectResolve: boolean;
}

const TRACKING_PARAMS = new Set([
  'si',
  'fbclid',
  'gclid',
  'dclid',
  'msclkid',
  'ref',
  'in',
  'src',
  'feature',
  'pp',
  'ab_channel',
  'share_id',
  'igsh',
  'igshid',
]);

function isTrackingParam(name: string): boolean {
  const lower = name.toLowerCase();
  return lower.startsWith('utm_') || TRACKING_PARAMS.has(lower);
}

function stripTrailingSlash(pathname: string): string {
  if (pathname.length <= 1) return pathname;
  return pathname.replace(/\/+$/, '');
}

/**
 * Synchronous URL validator and canonicalizer for allowed capture hosts (§6.1):
 * `soundcloud.com`, `on.soundcloud.com`, `beatport.com`, `bandcamp.com`,
 * `youtube.com`, `youtu.be`, `open.spotify.com`.
 *
 * Strips tracking query parameters, normalizes scheme to `https://`, and rejects
 * all unlisted hosts. Throws an Error on invalid or disallowed URLs.
 */
export function validateAndCanonicalizeTrackUrl(rawUrl: string): CanonicalTrackUrl {
  const trimmed = rawUrl.trim().replace(/^<|>$/g, '');
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid URL: '${rawUrl}'`);
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`Unsupported URL protocol '${parsed.protocol}'`);
  }

  const host = parsed.hostname.toLowerCase();

  // 1. SoundCloud (including short links on.soundcloud.com)
  if (host === 'on.soundcloud.com') {
    const cleanPath = stripTrailingSlash(parsed.pathname);
    if (!cleanPath || cleanPath === '/') {
      throw new Error('SoundCloud short link must include a path');
    }
    return {
      platform: 'soundcloud',
      canonicalUrl: `https://on.soundcloud.com${cleanPath}`,
      externalId: null,
      needsRedirectResolve: true,
    };
  }

  if (host === 'soundcloud.com' || host === 'www.soundcloud.com' || host === 'm.soundcloud.com') {
    const cleanPath = stripTrailingSlash(parsed.pathname);
    if (!cleanPath || cleanPath === '/') {
      throw new Error('SoundCloud URL must include a track path');
    }
    return {
      platform: 'soundcloud',
      canonicalUrl: `https://soundcloud.com${cleanPath}`,
      externalId: null,
      needsRedirectResolve: false,
    };
  }

  // 2. Beatport
  if (host === 'beatport.com' || host === 'www.beatport.com') {
    const cleanPath = stripTrailingSlash(parsed.pathname);
    const idMatch = /\/track\/[^/]+\/(\d+)$/i.exec(cleanPath);
    return {
      platform: 'beatport',
      canonicalUrl: `https://www.beatport.com${cleanPath}`,
      externalId: idMatch ? idMatch[1]! : null,
      needsRedirectResolve: false,
    };
  }

  // 3. Bandcamp (root or artist.bandcamp.com)
  if (host === 'bandcamp.com' || host.endsWith('.bandcamp.com')) {
    const cleanPath = stripTrailingSlash(parsed.pathname);
    return {
      platform: 'bandcamp',
      canonicalUrl: `https://${host}${cleanPath}`,
      externalId: null,
      needsRedirectResolve: false,
    };
  }

  // 4. YouTube & youtu.be
  if (host === 'youtu.be') {
    const videoId = stripTrailingSlash(parsed.pathname).replace(/^\/+/, '').split('/')[0];
    if (!videoId) {
      throw new Error('youtu.be URL must include a video id');
    }
    return {
      platform: 'youtube',
      canonicalUrl: `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`,
      externalId: videoId,
      needsRedirectResolve: false,
    };
  }

  if (
    host === 'youtube.com' ||
    host === 'www.youtube.com' ||
    host === 'm.youtube.com' ||
    host === 'music.youtube.com'
  ) {
    const cleanPath = stripTrailingSlash(parsed.pathname);
    const vParam = parsed.searchParams.get('v');
    if (vParam) {
      return {
        platform: 'youtube',
        canonicalUrl: `https://www.youtube.com/watch?v=${encodeURIComponent(vParam)}`,
        externalId: vParam,
        needsRedirectResolve: false,
      };
    }
    const shortsMatch = /^\/shorts\/([^/?#]+)/.exec(cleanPath);
    if (shortsMatch) {
      const videoId = shortsMatch[1]!;
      return {
        platform: 'youtube',
        canonicalUrl: `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`,
        externalId: videoId,
        needsRedirectResolve: false,
      };
    }
    // Strip tracking params for other YouTube paths
    const kept = new URLSearchParams();
    parsed.searchParams.forEach((val, key) => {
      if (!isTrackingParam(key)) kept.set(key, val);
    });
    const qs = kept.toString();
    return {
      platform: 'youtube',
      canonicalUrl: `https://www.youtube.com${cleanPath}${qs ? `?${qs}` : ''}`,
      externalId: null,
      needsRedirectResolve: false,
    };
  }

  // 5. Spotify (open.spotify.com only)
  if (host === 'open.spotify.com') {
    const cleanPath = stripTrailingSlash(parsed.pathname);
    const trackMatch = /^\/(?:intl-[a-z-]+\/)?track\/([A-Za-z0-9]+)$/.exec(cleanPath);
    const normalizedPath = trackMatch ? `/track/${trackMatch[1]!}` : cleanPath;
    return {
      platform: 'spotify',
      canonicalUrl: `https://open.spotify.com${normalizedPath}`,
      externalId: trackMatch ? trackMatch[1]! : null,
      needsRedirectResolve: false,
    };
  }

  throw new Error(
    `Unsupported host '${host}'. Allowed hosts: soundcloud.com, on.soundcloud.com, beatport.com, bandcamp.com, youtube.com, youtu.be, open.spotify.com`,
  );
}

/**
 * Resolves `on.soundcloud.com` short links to canonical `https://soundcloud.com/...` URLs
 * without sending any auth credentials, verifying the redirect target stays on `soundcloud.com`.
 */
export async function resolveAndCanonicalizeTrackUrl(
  rawUrl: string,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<CanonicalTrackUrl> {
  const initial = validateAndCanonicalizeTrackUrl(rawUrl);
  if (!initial.needsRedirectResolve) {
    return initial;
  }

  const resp = await fetchImpl(initial.canonicalUrl, {
    method: 'HEAD',
    redirect: 'manual',
  });
  const location = resp.headers.get('location');
  if (!location) {
    return initial;
  }
  const resolved = validateAndCanonicalizeTrackUrl(location);
  if (resolved.platform !== 'soundcloud') {
    throw new Error(
      `SoundCloud short link redirected to disallowed platform '${resolved.platform}'`,
    );
  }
  return { ...resolved, needsRedirectResolve: false };
}

// --- PKCE OAuth 2.1 Helpers ---

export interface PkcePair {
  codeVerifier: string;
  codeChallenge: string;
  state: string;
}

export function generatePkcePair(): PkcePair {
  const codeVerifier = randomBytes(32).toString('base64url');
  const codeChallenge = createHash('sha256').update(codeVerifier, 'ascii').digest('base64url');
  const state = randomBytes(16).toString('hex');
  return { codeVerifier, codeChallenge, state };
}

export interface SoundCloudAuthUrlParams {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  state: string;
  scope?: string;
}

export function buildSoundCloudAuthUrl(params: SoundCloudAuthUrlParams): string {
  const url = new URL('https://secure.soundcloud.com/authorize');
  url.searchParams.set('client_id', params.clientId);
  url.searchParams.set('redirect_uri', params.redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('code_challenge', params.codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  url.searchParams.set('state', params.state);
  if (params.scope) {
    url.searchParams.set('scope', params.scope);
  }
  return url.toString();
}

// --- SoundCloud Metadata & Client Contracts ---

/**
 * Strictly metadata-only SoundCloud track fields permitted by §6.1.
 * Never includes descriptions, comments, artwork, waveforms, or stream URLs.
 */
export interface SoundCloudTrackMeta {
  trackId: string;
  trackUrn: string | null;
  title: string;
  artist: string;
  permalinkUrl: string;
  durationMs: number | null;
}

export interface OAuthTokenResponse {
  accessToken: string;
  refreshToken: string | null;
  expiresInSec: number;
  refreshExpiresInSec?: number | null;
  scope?: string | null;
}

export interface AppendPlaylistResult {
  playlistId: string;
  trackId: string;
  alreadyPresent: boolean;
  trackCount: number;
  nearCap: boolean;
  atCap: boolean;
}

export const SOUNDCLOUD_PLAYLIST_CAP = 500;
export const SOUNDCLOUD_PLAYLIST_WARN_THRESHOLD = 450;

export class SoundCloudRateLimitError extends Error {
  readonly retryAfterSec: number;

  constructor(retryAfterSec: number, message = 'SoundCloud API rate limited (HTTP 429)') {
    super(message);
    this.name = 'SoundCloudRateLimitError';
    this.retryAfterSec = Math.max(1, retryAfterSec);
  }
}

export interface SoundCloudClient {
  exchangeAuthorizationCode(
    code: string,
    codeVerifier: string,
  ): Promise<OAuthTokenResponse>;
  refreshAccessToken(refreshToken: string): Promise<OAuthTokenResponse>;
  getPlaylistTracks(playlistId: string, accessToken: string): Promise<SoundCloudTrackMeta[]>;
  resolveTrackByUrl(url: string, accessToken: string): Promise<SoundCloudTrackMeta | null>;
  appendPlaylistTrack(
    playlistId: string,
    trackId: string,
    accessToken: string,
  ): Promise<AppendPlaylistResult>;
}

// --- Encrypted `oauth_tokens` Persistence (§4.3, §6.1) ---

export interface StoredOAuthToken {
  provider: OAuthProvider;
  accessToken: string;
  refreshToken: string | null;
  accessExpiresAt: Date | null;
  refreshExpiresAt: Date | null;
  scopes: string | null;
  accountRef: string | null;
  lastRefreshAt: Date | null;
  lastError: string | null;
  updatedAt: Date;
}

interface RawOAuthTokenRow {
  provider: OAuthProvider;
  access_token_enc: Buffer;
  refresh_token_enc: Buffer | null;
  access_expires_at: Date | string | null;
  refresh_expires_at: Date | string | null;
  scopes: string | null;
  account_ref: string | null;
  last_refresh_at: Date | string | null;
  last_error: string | null;
  updated_at: Date | string;
}

function toDateOrNull(val: Date | string | null | undefined): Date | null {
  if (!val) return null;
  return val instanceof Date ? val : new Date(val);
}

export async function loadDecryptedOAuthToken(
  client: Queryable,
  provider: OAuthProvider,
  encKeyB64: string,
  prevEncKeyB64?: string,
): Promise<StoredOAuthToken | null> {
  const res = await client.query<RawOAuthTokenRow>(
    `SELECT provider, access_token_enc, refresh_token_enc, access_expires_at,
            refresh_expires_at, scopes, account_ref, last_refresh_at, last_error, updated_at
       FROM oauth_tokens
      WHERE provider = $1`,
    [provider],
  );
  const row = res.rows[0];
  if (!row) return null;

  const accessToken = decryptToken(row.access_token_enc, provider, encKeyB64, prevEncKeyB64);
  const refreshToken = row.refresh_token_enc
    ? decryptToken(row.refresh_token_enc, provider, encKeyB64, prevEncKeyB64)
    : null;

  return {
    provider: row.provider,
    accessToken,
    refreshToken,
    accessExpiresAt: toDateOrNull(row.access_expires_at),
    refreshExpiresAt: toDateOrNull(row.refresh_expires_at),
    scopes: row.scopes,
    accountRef: row.account_ref,
    lastRefreshAt: toDateOrNull(row.last_refresh_at),
    lastError: row.last_error,
    updatedAt: toDateOrNull(row.updated_at) ?? new Date(),
  };
}

export interface SaveEncryptedOAuthTokenParams {
  provider: OAuthProvider;
  accessToken: string;
  refreshToken: string | null;
  accessExpiresAt: Date | null;
  refreshExpiresAt?: Date | null;
  scopes?: string | null;
  accountRef?: string | null;
  encKeyB64: string;
}

/**
 * Encrypts and atomically persists access & single-use refresh tokens in `oauth_tokens`.
 * Must be called inside a single DB transaction immediately upon token exchange/refresh.
 */
export async function saveEncryptedOAuthToken(
  client: Queryable,
  params: SaveEncryptedOAuthTokenParams,
): Promise<void> {
  const accessEnc = encryptToken(params.accessToken, params.provider, params.encKeyB64);
  const refreshEnc = params.refreshToken
    ? encryptToken(params.refreshToken, params.provider, params.encKeyB64)
    : null;

  await client.query(
    `INSERT INTO oauth_tokens (
       provider, access_token_enc, refresh_token_enc, access_expires_at,
       refresh_expires_at, scopes, account_ref, last_refresh_at, last_error, updated_at
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, now(), NULL, now())
     ON CONFLICT (provider)
     DO UPDATE SET
       access_token_enc = EXCLUDED.access_token_enc,
       refresh_token_enc = COALESCE(EXCLUDED.refresh_token_enc, oauth_tokens.refresh_token_enc),
       access_expires_at = EXCLUDED.access_expires_at,
       refresh_expires_at = COALESCE(EXCLUDED.refresh_expires_at, oauth_tokens.refresh_expires_at),
       scopes = COALESCE(EXCLUDED.scopes, oauth_tokens.scopes),
       account_ref = COALESCE(EXCLUDED.account_ref, oauth_tokens.account_ref),
       last_refresh_at = now(),
       last_error = NULL,
       updated_at = now()`,
    [
      params.provider,
      accessEnc,
      refreshEnc,
      params.accessExpiresAt ? params.accessExpiresAt.toISOString() : null,
      params.refreshExpiresAt ? params.refreshExpiresAt.toISOString() : null,
      params.scopes ?? null,
      params.accountRef ?? null,
    ],
  );
}

// --- Real HTTP SoundCloud Client ---

export interface HttpSoundCloudClientConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  apiBaseUrl?: string;
  authBaseUrl?: string;
  fetchImpl?: typeof fetch;
}

interface RawScTrack {
  id?: number | string;
  urn?: string;
  title?: string;
  permalink_url?: string;
  duration?: number;
  user?: { username?: string };
}

function mapRawScTrack(raw: RawScTrack): SoundCloudTrackMeta | null {
  if (raw.id === undefined || raw.id === null || !raw.permalink_url) return null;
  return {
    trackId: String(raw.id),
    trackUrn: raw.urn ?? null,
    title: (raw.title ?? 'Untitled').trim(),
    artist: (raw.user?.username ?? 'Unknown Artist').trim(),
    permalinkUrl: validateAndCanonicalizeTrackUrl(raw.permalink_url).canonicalUrl,
    durationMs: typeof raw.duration === 'number' && Number.isFinite(raw.duration)
      ? Math.round(raw.duration)
      : null,
  };
}

export class HttpSoundCloudClient implements SoundCloudClient {
  private readonly clientId: string;
  private readonly clientSecret: string;
  private readonly redirectUri: string;
  private readonly apiBaseUrl: string;
  private readonly authBaseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly playlistLocks = new Map<string, Promise<unknown>>();

  constructor(cfg: HttpSoundCloudClientConfig) {
    this.clientId = cfg.clientId;
    this.clientSecret = cfg.clientSecret;
    this.redirectUri = cfg.redirectUri;
    this.apiBaseUrl = (cfg.apiBaseUrl ?? 'https://api.soundcloud.com').replace(/\/+$/, '');
    this.authBaseUrl = (cfg.authBaseUrl ?? 'https://secure.soundcloud.com').replace(/\/+$/, '');
    this.fetchImpl = cfg.fetchImpl ?? globalThis.fetch;
  }

  private async checkRateLimit(resp: Response): Promise<void> {
    if (resp.status === 429) {
      const retryHeader = resp.headers.get('retry-after');
      const retrySec = retryHeader ? Number.parseInt(retryHeader, 10) : 60;
      throw new SoundCloudRateLimitError(Number.isFinite(retrySec) ? retrySec : 60);
    }
  }

  private serializePlaylist<T>(playlistId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.playlistLocks.get(playlistId) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(fn);
    this.playlistLocks.set(playlistId, next);
    next.finally(() => {
      if (this.playlistLocks.get(playlistId) === next) {
        this.playlistLocks.delete(playlistId);
      }
    });
    return next;
  }

  async exchangeAuthorizationCode(
    code: string,
    codeVerifier: string,
  ): Promise<OAuthTokenResponse> {
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: this.clientId,
      client_secret: this.clientSecret,
      redirect_uri: this.redirectUri,
      code,
      code_verifier: codeVerifier,
    });
    const resp = await this.fetchImpl(`${this.authBaseUrl}/oauth/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: body.toString(),
    });
    await this.checkRateLimit(resp);
    if (!resp.ok) {
      const text = await resp.text().catch(() => '');
      throw new Error(`SoundCloud token exchange failed (${resp.status}): ${text.slice(0, 200)}`);
    }
    const json = (await resp.json()) as {
      access_token: string;
      refresh_token?: string;
      expires_in?: number;
      scope?: string;
    };
    return {
      accessToken: json.access_token,
      refreshToken: json.refresh_token ?? null,
      expiresInSec: json.expires_in ?? 3600,
      scope: json.scope ?? null,
    };
  }

  async refreshAccessToken(refreshToken: string): Promise<OAuthTokenResponse> {
    const body = new URLSearchParams({
      grant_type: 'refresh_token',
      client_id: this.clientId,
      client_secret: this.clientSecret,
      refresh_token: refreshToken,
    });
    const resp = await this.fetchImpl(`${this.authBaseUrl}/oauth/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: body.toString(),
    });
    await this.checkRateLimit(resp);
    if (!resp.ok) {
      const text = await resp.text().catch(() => '');
      throw new Error(`SoundCloud token refresh failed (${resp.status}): ${text.slice(0, 200)}`);
    }
    const json = (await resp.json()) as {
      access_token: string;
      refresh_token?: string;
      expires_in?: number;
      scope?: string;
    };
    return {
      accessToken: json.access_token,
      refreshToken: json.refresh_token ?? null,
      expiresInSec: json.expires_in ?? 3600,
      scope: json.scope ?? null,
    };
  }

  async getPlaylistTracks(
    playlistId: string,
    accessToken: string,
  ): Promise<SoundCloudTrackMeta[]> {
    const resp = await this.fetchImpl(
      `${this.apiBaseUrl}/playlists/${encodeURIComponent(playlistId)}`,
      {
        method: 'GET',
        headers: {
          authorization: `OAuth ${accessToken}`,
          accept: 'application/json',
        },
      },
    );
    await this.checkRateLimit(resp);
    if (!resp.ok) {
      const text = await resp.text().catch(() => '');
      throw new Error(
        `SoundCloud GET /playlists/${playlistId} failed (${resp.status}): ${text.slice(0, 200)}`,
      );
    }
    const json = (await resp.json()) as { tracks?: RawScTrack[] };
    const out: SoundCloudTrackMeta[] = [];
    for (const raw of json.tracks ?? []) {
      const mapped = mapRawScTrack(raw);
      if (mapped) out.push(mapped);
    }
    return out;
  }

  async resolveTrackByUrl(
    url: string,
    accessToken: string,
  ): Promise<SoundCloudTrackMeta | null> {
    const resolveUrl = new URL(`${this.apiBaseUrl}/resolve`);
    resolveUrl.searchParams.set('url', url);
    const resp = await this.fetchImpl(resolveUrl.toString(), {
      method: 'GET',
      headers: {
        authorization: `OAuth ${accessToken}`,
        accept: 'application/json',
      },
    });
    await this.checkRateLimit(resp);
    if (resp.status === 404) return null;
    if (!resp.ok) {
      const text = await resp.text().catch(() => '');
      throw new Error(`SoundCloud /resolve failed (${resp.status}): ${text.slice(0, 200)}`);
    }
    const raw = (await resp.json()) as RawScTrack;
    return mapRawScTrack(raw);
  }

  async appendPlaylistTrack(
    playlistId: string,
    trackId: string,
    accessToken: string,
  ): Promise<AppendPlaylistResult> {
    return this.serializePlaylist(playlistId, async () => {
      const existing = await this.getPlaylistTracks(playlistId, accessToken);
      const ids = existing.map((t) => t.trackId);
      if (ids.includes(trackId)) {
        return {
          playlistId,
          trackId,
          alreadyPresent: true,
          trackCount: ids.length,
          nearCap: ids.length >= SOUNDCLOUD_PLAYLIST_WARN_THRESHOLD,
          atCap: ids.length >= SOUNDCLOUD_PLAYLIST_CAP,
        };
      }
      if (ids.length >= SOUNDCLOUD_PLAYLIST_CAP) {
        return {
          playlistId,
          trackId,
          alreadyPresent: false,
          trackCount: ids.length,
          nearCap: true,
          atCap: true,
        };
      }

      const nextTracks = [...ids, trackId].map((id) => ({ id }));
      const resp = await this.fetchImpl(
        `${this.apiBaseUrl}/playlists/${encodeURIComponent(playlistId)}`,
        {
          method: 'PUT',
          headers: {
            authorization: `OAuth ${accessToken}`,
            'content-type': 'application/json',
            accept: 'application/json',
          },
          body: JSON.stringify({ playlist: { tracks: nextTracks } }),
        },
      );
      await this.checkRateLimit(resp);
      if (!resp.ok) {
        const text = await resp.text().catch(() => '');
        throw new Error(
          `SoundCloud PUT /playlists/${playlistId} failed (${resp.status}): ${text.slice(0, 200)}`,
        );
      }

      const count = nextTracks.length;
      return {
        playlistId,
        trackId,
        alreadyPresent: false,
        trackCount: count,
        nearCap: count >= SOUNDCLOUD_PLAYLIST_WARN_THRESHOLD,
        atCap: count >= SOUNDCLOUD_PLAYLIST_CAP,
      };
    });
  }
}

// --- Deterministic Offline Stub Client (`WFDJ_STUB=1`) ---

export class StubSoundCloudClient implements SoundCloudClient {
  private readonly playlists = new Map<string, SoundCloudTrackMeta[]>();
  private readonly tracksByUrl = new Map<string, SoundCloudTrackMeta>();
  private refreshCounter = 0;

  seedPlaylist(playlistId: string, tracks: SoundCloudTrackMeta[]): void {
    this.playlists.set(playlistId, [...tracks]);
    for (const t of tracks) {
      this.tracksByUrl.set(t.permalinkUrl, t);
    }
  }

  seedTrack(track: SoundCloudTrackMeta): void {
    this.tracksByUrl.set(track.permalinkUrl, track);
  }

  async exchangeAuthorizationCode(
    code: string,
    _codeVerifier: string,
  ): Promise<OAuthTokenResponse> {
    return {
      accessToken: `sc_stub_access_${code}`,
      refreshToken: `sc_stub_refresh_${code}_0`,
      expiresInSec: 3600,
      scope: 'non-expiring',
    };
  }

  async refreshAccessToken(refreshToken: string): Promise<OAuthTokenResponse> {
    this.refreshCounter += 1;
    return {
      accessToken: `sc_stub_access_refreshed_${this.refreshCounter}`,
      refreshToken: `${refreshToken}_next_${this.refreshCounter}`,
      expiresInSec: 3600,
      scope: 'non-expiring',
    };
  }

  async getPlaylistTracks(
    playlistId: string,
    _accessToken: string,
  ): Promise<SoundCloudTrackMeta[]> {
    return [...(this.playlists.get(playlistId) ?? [])];
  }

  async resolveTrackByUrl(
    url: string,
    _accessToken: string,
  ): Promise<SoundCloudTrackMeta | null> {
    const canon = validateAndCanonicalizeTrackUrl(url).canonicalUrl;
    const found = this.tracksByUrl.get(canon);
    if (found) return found;
    return {
      trackId: `stub_${createHash('sha256').update(canon).digest('hex').slice(0, 10)}`,
      trackUrn: null,
      title: 'Stub SoundCloud Track',
      artist: 'Stub Artist',
      permalinkUrl: canon,
      durationMs: 195_000,
    };
  }

  async appendPlaylistTrack(
    playlistId: string,
    trackId: string,
    _accessToken: string,
  ): Promise<AppendPlaylistResult> {
    const list = this.playlists.get(playlistId) ?? [];
    if (list.some((t) => t.trackId === trackId)) {
      return {
        playlistId,
        trackId,
        alreadyPresent: true,
        trackCount: list.length,
        nearCap: list.length >= SOUNDCLOUD_PLAYLIST_WARN_THRESHOLD,
        atCap: list.length >= SOUNDCLOUD_PLAYLIST_CAP,
      };
    }
    if (list.length >= SOUNDCLOUD_PLAYLIST_CAP) {
      return {
        playlistId,
        trackId,
        alreadyPresent: false,
        trackCount: list.length,
        nearCap: true,
        atCap: true,
      };
    }
    list.push({
      trackId,
      trackUrn: `soundcloud:tracks:${trackId}`,
      title: `Track ${trackId}`,
      artist: 'Stub Artist',
      permalinkUrl: `https://soundcloud.com/stub/track-${trackId}`,
      durationMs: 180_000,
    });
    this.playlists.set(playlistId, list);
    return {
      playlistId,
      trackId,
      alreadyPresent: false,
      trackCount: list.length,
      nearCap: list.length >= SOUNDCLOUD_PLAYLIST_WARN_THRESHOLD,
      atCap: list.length >= SOUNDCLOUD_PLAYLIST_CAP,
    };
  }
}
