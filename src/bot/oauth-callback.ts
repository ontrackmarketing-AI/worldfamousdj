/** Separate loopback-only OAuth receiver; expose only through a TLS reverse proxy. */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { consumeEnrollment, type EnrollmentProvider } from './oauth-state.js';
import { HttpSoundCloudClient, saveEncryptedOAuthToken, type SoundCloudClient } from '../worker/clients/soundcloud.js';
import { HttpTikTokDisplayClient, TIKTOK_DISPLAY_SCOPES, type TikTokDisplayClient } from '../worker/clients/tiktok.js';
import { withTransaction } from '../shared/index.js';

export interface CallbackDeps {
  db: pg.Pool;
  key: string;
  soundcloud?: SoundCloudClient;
  tiktok?: TikTokDisplayClient;
  now?: () => Date;
  resolveSoundCloudIdentity?: (token: string) => Promise<{id: string; permalink: string | null}>;
}
export async function handleOAuthCallback(req: IncomingMessage, res: ServerResponse, deps: CallbackDeps): Promise<void> {
  const reply = (status: number, text: string) => { res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff' }); res.end(text); };
  try {
    if (req.method !== 'GET' || !req.url || req.url.length > 4096) return reply(400, 'Invalid request.');
    const url = new URL(req.url, 'http://127.0.0.1');
    const provider: EnrollmentProvider | null = url.pathname === '/oauth/soundcloud/callback' ? 'soundcloud' : url.pathname === '/oauth/tiktok/callback' ? 'tiktok' : null;
    if (!provider || !deps[provider]) return reply(404, 'Not found.');
    const states = url.searchParams.getAll('state'); const codes = url.searchParams.getAll('code');
    if (states.length !== 1 || codes.length !== 1 || !codes[0] || codes[0].length > 2048 || url.searchParams.has('error')) return reply(400, 'Invalid authorization response.');
    const enrollment = await consumeEnrollment(deps.db, provider, states[0]!, deps.key);
    if (!enrollment) return reply(400, 'Authorization expired or already used. Start again in Slack.');
    const token = provider === 'soundcloud'
      ? await deps.soundcloud!.exchangeAuthorizationCode(codes[0]!, enrollment.verifier)
      : await deps.tiktok!.exchangeAuthorizationCode(codes[0]!);
    if (!token.accessToken || !token.refreshToken || !Number.isFinite(token.expiresInSec) || token.expiresInSec <= 0) throw new Error('Incomplete token response');
    if (provider === 'tiktok') {
      const granted = new Set((token.scope ?? '').split(',').map(value => value.trim()).filter(Boolean));
      if (TIKTOK_DISPLAY_SCOPES.split(',').some(scope => !granted.has(scope))) return reply(403, 'Required TikTok permissions were not granted. Start again in Slack.');
    }
    let identity: {id: string; permalink: string | null} | undefined;
    if (provider === 'soundcloud') {
      const resolve = deps.resolveSoundCloudIdentity ?? (async (accessToken: string) => {
        const response = await fetch('https://api.soundcloud.com/me', {headers: {authorization: `OAuth ${accessToken}`, accept: 'application/json'}});
        if (!response.ok) throw new Error('SoundCloud identity lookup failed');
        const body = await response.json() as {id?: string | number; permalink_url?: string};
        if (!body.id) throw new Error('SoundCloud identity missing');
        return {id: String(body.id), permalink: body.permalink_url ?? null};
      });
      identity = await resolve(token.accessToken);
    }
    const now = (deps.now ?? (() => new Date()))();
    await withTransaction(deps.db, async (client) => {
      await saveEncryptedOAuthToken(client, { provider, accessToken: token.accessToken,
      refreshToken: token.refreshToken, accessExpiresAt: new Date(now.getTime() + token.expiresInSec * 1000),
      refreshExpiresAt: token.refreshExpiresInSec ? new Date(now.getTime() + token.refreshExpiresInSec * 1000) : null,
      scopes: token.scope, accountRef: 'openId' in token && typeof token.openId === 'string' ? token.openId : null, encKeyB64: deps.key });
      if (identity) await client.query(`INSERT INTO soundcloud_accounts
      (slack_user_id, actor_type, soundcloud_user_id, soundcloud_permalink, active)
      VALUES ($1, $2, $3, $4, true) ON CONFLICT (slack_user_id) DO UPDATE SET
      actor_type = EXCLUDED.actor_type, soundcloud_user_id = EXCLUDED.soundcloud_user_id,
      soundcloud_permalink = EXCLUDED.soundcloud_permalink, active = true, updated_at = now()`,
      [enrollment.actorId, enrollment.actorType, identity.id, identity.permalink]);
    });
    return reply(200, 'Authorization complete. You may close this window.');
  } catch {
    // Never log request URLs, codes, tokens, or provider error bodies.
    return reply(500, 'Authorization failed. Start again in Slack.');
  }
}

export function startOAuthCallback(env: NodeJS.ProcessEnv = process.env) {
  if (env.WFDJ_OAUTH_CALLBACK_ENABLED !== '1') throw new Error('OAuth callback is disabled');
  const key = env.WFDJ_TOKEN_ENC_KEY; const connectionString = env.DATABASE_URL;
  if (!key || !connectionString) throw new Error('OAuth callback configuration is incomplete');
  const pool = new pg.Pool({connectionString});
  const soundcloud = env.SOUNDCLOUD_CLIENT_ID && env.SOUNDCLOUD_CLIENT_SECRET && env.SOUNDCLOUD_REDIRECT_URI
    ? new HttpSoundCloudClient({clientId: env.SOUNDCLOUD_CLIENT_ID, clientSecret: env.SOUNDCLOUD_CLIENT_SECRET, redirectUri: env.SOUNDCLOUD_REDIRECT_URI}) : undefined;
  const tiktok = env.TIKTOK_CLIENT_KEY && env.TIKTOK_CLIENT_SECRET && env.TIKTOK_REDIRECT_URI
    ? new HttpTikTokDisplayClient({clientKey: env.TIKTOK_CLIENT_KEY, clientSecret: env.TIKTOK_CLIENT_SECRET, redirectUri: env.TIKTOK_REDIRECT_URI}) : undefined;
  const server = createServer((req, res) => { void handleOAuthCallback(req, res, {db: pool, key, soundcloud, tiktok}); });
  const port = Number(env.WFDJ_OAUTH_CALLBACK_PORT ?? 8787);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid callback port');
  server.listen(port, '127.0.0.1');
  return {server, pool};
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) startOAuthCallback();

