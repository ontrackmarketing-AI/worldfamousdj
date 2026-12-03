import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import pg from 'pg';
import { beginEnrollment } from '../../src/bot/oauth-state.js';
import { handleOAuthCallback } from '../../src/bot/oauth-callback.js';
import { loadDecryptedOAuthToken, type SoundCloudClient } from '../../src/worker/clients/soundcloud.js';
import type { TikTokDisplayClient } from '../../src/worker/clients/tiktok.js';

const key = Buffer.alloc(32, 7).toString('base64');
test('OAuth callbacks reject forged, duplicate, replayed and expired state and persist encrypted tokens', {skip: !(process.env.TEST_APP_DATABASE_URL_DIRECT ?? process.env.TEST_DATABASE_URL_DIRECT)}, async () => {
  const pool = new pg.Pool({connectionString: process.env.TEST_APP_DATABASE_URL_DIRECT ?? process.env.TEST_DATABASE_URL_DIRECT});
  const fixtureLock = await pool.connect();
  await fixtureLock.query("SELECT pg_advisory_lock(hashtext('wfdj-oauth-test-fixture'))");
  let calls = 0; let verifierSeen = ''; let tiktokScope = 'user.info.basic,user.info.stats,video.list';
  const soundcloud = { async exchangeAuthorizationCode(_code: string, verifier: string) { calls++; verifierSeen = verifier; return {accessToken:'sc-secret',refreshToken:'sc-refresh',expiresInSec:3600}; }} as SoundCloudClient;
  const tiktok = { async exchangeAuthorizationCode() { calls++; return {accessToken:'tt-secret',refreshToken:'tt-refresh',expiresInSec:3600, refreshExpiresInSec:86400,scope:tiktokScope,openId:'test-open-id',tokenType:'Bearer'}; }} as unknown as TikTokDisplayClient;
  const server = createServer((req, res) => { void handleOAuthCallback(req, res, {db: pool, key, soundcloud, tiktok, resolveSoundCloudIdentity: async () => ({id: 'sc-test-id', permalink: null})}); });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('missing address');
  const base = `http://127.0.0.1:${address.port}`;
  try {
    await pool.query(`INSERT INTO oauth_enrollment_states (state_hash, provider, expires_at, slack_user_id, actor_type)
      SELECT 'cleanup-fixture-' || generate_series(1, 101), 'tiktok', now() - interval '2 days', 'U_TEST', 'curator'
      ON CONFLICT DO NOTHING`);
    await beginEnrollment(pool, 'tiktok', key, {id:'U_TEST', type:'curator'});
    const remaining = await pool.query(`SELECT count(*)::int AS n FROM oauth_enrollment_states WHERE state_hash LIKE 'cleanup-fixture-%'`);
    assert.ok(remaining.rows[0].n >= 1 && remaining.rows[0].n < 101);
    await pool.query(`DELETE FROM oauth_enrollment_states WHERE state_hash LIKE 'cleanup-fixture-%'`);
    const sc = await beginEnrollment(pool, 'soundcloud', key, {id:'U_TEST', type:'curator'});
    const request = (path: string) => fetch(base + path);
    assert.equal((await request(`/oauth/soundcloud/callback?state=${'0'.repeat(32)}&code=x`)).status, 400);
    assert.equal((await request(`/oauth/tiktok/callback?state=${sc.state}&code=x`)).status, 400);
    assert.equal((await request(`/oauth/soundcloud/callback?state=${sc.state}&state=${sc.state}&code=x`)).status, 400);
    assert.equal((await request(`/oauth/soundcloud/callback?state=${sc.state}&code=abc`)).status, 200);
    assert.equal(verifierSeen, sc.codeVerifier);
    assert.equal((await request(`/oauth/soundcloud/callback?state=${sc.state}&code=abc`)).status, 400);
    const expired = await beginEnrollment(pool, 'soundcloud', key, {id:'U_TEST', type:'curator'}, new Date(Date.now() - 11 * 60_000));
    assert.equal((await request(`/oauth/soundcloud/callback?state=${expired.state}&code=abc`)).status, 400);
    const tt = await beginEnrollment(pool, 'tiktok', key, {id:'U_TEST', type:'curator'});
    assert.equal((await request(`/oauth/tiktok/callback?state=${tt.state}&code=abc`)).status, 200);
    const denied = await beginEnrollment(pool, 'tiktok', key, {id:'U_TEST', type:'curator'});
    tiktokScope = 'user.info.basic';
    assert.equal((await request(`/oauth/tiktok/callback?state=${denied.state}&code=abc`)).status, 403);
    assert.equal(calls, 3);
    assert.equal((await loadDecryptedOAuthToken(pool, 'soundcloud', key))?.accessToken, 'sc-secret');
    assert.equal((await loadDecryptedOAuthToken(pool, 'tiktok', key))?.refreshToken, 'tt-refresh');
    const raw = await pool.query("SELECT access_token_enc FROM oauth_tokens WHERE provider='soundcloud'");
    assert.equal(raw.rows[0].access_token_enc.includes(Buffer.from('sc-secret')), false);
  } finally { server.close(); await fixtureLock.query("SELECT pg_advisory_unlock(hashtext('wfdj-oauth-test-fixture'))"); fixtureLock.release(); await pool.end(); }
});
