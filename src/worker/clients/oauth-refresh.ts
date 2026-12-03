import type pg from 'pg';
import { encryptToken } from '../../shared/crypto.js';
import { loadDecryptedOAuthToken, type OAuthTokenResponse, type StoredOAuthToken } from './soundcloud.js';

/** Reject known transaction-pooler URLs; session locks require a direct endpoint. */
export function assertDirectOAuthDatabaseUrl(value: string): void {
  let url: URL;
  try { url = new URL(value); } catch { throw new Error('Invalid DATABASE_URL_APP_DIRECT'); }
  const host = url.hostname.toLowerCase();
  const pooled = url.searchParams.get('pgbouncer');
  if (host.includes('-pooler.') || host.endsWith('-pooler') ||
      (pooled && pooled !== '0' && pooled.toLowerCase() !== 'false') || url.searchParams.has('pool_mode')) {
    throw new Error('OAuth refresh requires DATABASE_URL_APP_DIRECT to use a direct PostgreSQL endpoint');
  }
}

type Provider = 'soundcloud' | 'tiktok';
interface Snapshot { access_token_enc: Buffer; refresh_token_enc: Buffer | null }
export interface SerializedRefreshOptions {
  pool: pg.Pool;
  provider: Provider;
  key: string;
  previousKey?: string;
  now: () => Date;
  shouldRefresh: (token: StoredOAuthToken) => boolean;
  exchange: (refreshToken: string) => Promise<OAuthTokenResponse & {openId?: string | null}>;
}
/** Uses a direct PostgreSQL connection: session locks must never go through a transaction pooler. */
export async function serializedOAuthRefresh(opts: SerializedRefreshOptions): Promise<{token: StoredOAuthToken; refreshed: boolean}> {
  const client = await opts.pool.connect();
  let locked = false;
  try {
    await client.query('SELECT pg_advisory_lock(hashtext($1), hashtext($2))', ['wfdj-oauth-refresh', opts.provider]);
    locked = true;
    const snap = (await client.query<Snapshot>('SELECT access_token_enc, refresh_token_enc FROM oauth_tokens WHERE provider = $1', [opts.provider])).rows[0];
    const current = await loadDecryptedOAuthToken(client, opts.provider, opts.key, opts.previousKey);
    if (!snap || !current) throw new Error(`${opts.provider} OAuth token not found`);
    if (!opts.shouldRefresh(current)) return {token: current, refreshed: false};
    if (!current.refreshToken) throw new Error(`${opts.provider} OAuth refresh token not found`);
    let next: OAuthTokenResponse & {openId?: string | null};
    try {
      next = await opts.exchange(current.refreshToken);
      if (!next.accessToken || !next.refreshToken || !Number.isFinite(next.expiresInSec) || next.expiresInSec <= 0) throw new Error(`${opts.provider} returned incomplete refreshed credentials`);
    }
    catch (error) {
      // Never mark a newer enrollment as failed.
      const marked = await client.query(`UPDATE oauth_tokens SET last_error = $4, updated_at = now()
        WHERE provider = $1 AND access_token_enc = $2 AND refresh_token_enc IS NOT DISTINCT FROM $3 RETURNING provider`,
        [opts.provider, snap.access_token_enc, snap.refresh_token_enc, 'refresh_failed']);
      if (!marked.rowCount) {
        const newer = await loadDecryptedOAuthToken(client, opts.provider, opts.key, opts.previousKey);
        if (newer) return {token: newer, refreshed: false};
      }
      throw error;
    }
    const now = opts.now();
    const accessExpiresAt = new Date(now.getTime() + next.expiresInSec * 1000);
    const refreshExpiresAt = next.refreshExpiresInSec != null ? new Date(now.getTime() + next.refreshExpiresInSec * 1000) : current.refreshExpiresAt;
    const updated = await client.query(`UPDATE oauth_tokens SET access_token_enc = $4, refresh_token_enc = $5,
      access_expires_at = $6, refresh_expires_at = $7, scopes = $8, account_ref = $9,
      last_refresh_at = $10, last_error = NULL, updated_at = now()
      WHERE provider = $1 AND access_token_enc = $2 AND refresh_token_enc IS NOT DISTINCT FROM $3 RETURNING provider`,
      [opts.provider, snap.access_token_enc, snap.refresh_token_enc,
       encryptToken(next.accessToken, opts.provider, opts.key), encryptToken(next.refreshToken, opts.provider, opts.key),
       accessExpiresAt, refreshExpiresAt, next.scope ?? current.scopes, next.openId ?? current.accountRef, now]);
    if (!updated.rowCount) {
      const newer = await loadDecryptedOAuthToken(client, opts.provider, opts.key, opts.previousKey);
      if (!newer) throw new Error(`${opts.provider} OAuth token disappeared during refresh`);
      return {token: newer, refreshed: false};
    }
    return {refreshed: true, token: { ...current, accessToken: next.accessToken, refreshToken: next.refreshToken,
      accessExpiresAt, refreshExpiresAt, scopes: next.scope ?? current.scopes, accountRef: next.openId ?? current.accountRef,
      lastRefreshAt: now, updatedAt: now, lastError: null }};
  } finally {
    if (locked) {
      try { await client.query('SELECT pg_advisory_unlock(hashtext($1), hashtext($2))', ['wfdj-oauth-refresh', opts.provider]); }
      catch { client.release(true); throw new Error('OAuth refresh lock release failed'); }
    }
    client.release();
  }
}
