import assert from 'node:assert/strict';
import { test } from 'node:test';
import pg from 'pg';
import { createLogger } from '../../src/shared/index.js';
import { rotateOAuthTokensEncryption } from '../../src/worker/handlers/backup-and-rotation.js';
import { serializedOAuthRefresh, assertDirectOAuthDatabaseUrl } from '../../src/worker/clients/oauth-refresh.js';
import { loadDecryptedOAuthToken, saveEncryptedOAuthToken } from '../../src/worker/clients/soundcloud.js';
const url = process.env.TEST_APP_DATABASE_URL_DIRECT;
const key = Buffer.alloc(32, 7).toString('base64');
const now = () => new Date();
const defer = () => { let resolve!: () => void; const promise = new Promise<void>(r => {resolve = r;}); return {promise, resolve}; };

test('direct app role serializes rotating refresh and preserves newer enrollment', {skip: !url}, async () => {
  const pool = new pg.Pool({connectionString: url, max: 6});
  const fixtureLock = await pool.connect();
  await fixtureLock.query("SELECT pg_advisory_lock(hashtext('wfdj-oauth-test-fixture'))");
  const save = (provider: 'soundcloud' | 'tiktok', access: string, refresh: string) => saveEncryptedOAuthToken(pool, {provider, accessToken: access, refreshToken: refresh, accessExpiresAt: new Date(Date.now() - 1000), accountRef: 'legacy-account-id', encKeyB64: key});
  try {
    for (const provider of ['soundcloud', 'tiktok'] as const) {
      await save(provider, 'old-access', 'old-refresh');
      let calls = 0;
      const firstEntered = defer(), proceed = defer();
      const opts = {pool, provider, key, now, shouldRefresh: (t: {accessExpiresAt: Date | null}) => !!t.accessExpiresAt && t.accessExpiresAt.getTime() < Date.now(),
        exchange: async (refresh: string) => { calls++; assert.equal(refresh, 'old-refresh'); firstEntered.resolve(); await proceed.promise; return {accessToken:'new-access', refreshToken:'new-refresh', expiresInSec:3600}; }};
      const first = serializedOAuthRefresh(opts); await firstEntered.promise;
      const second = serializedOAuthRefresh(opts); proceed.resolve();
      const results = await Promise.all([first, second]);
      assert.equal(calls, 1); assert.equal(results.filter(r => r.refreshed).length, 1);
      assert.equal((await loadDecryptedOAuthToken(pool, provider, key))?.refreshToken, 'new-refresh');
      assert.equal((await loadDecryptedOAuthToken(pool, provider, key))?.accountRef, 'legacy-account-id');
      await save(provider, 'old-access', 'old-refresh');
      const entered = defer(), finish = defer();
      const inFlight = serializedOAuthRefresh({...opts, exchange: async () => {entered.resolve(); await finish.promise; return {accessToken:'stale', refreshToken:'stale-refresh', expiresInSec:3600}; }});
      await entered.promise;
      await save(provider, 'enrolled-access', 'enrolled-refresh');
      finish.resolve();
      const result = await inFlight;
      assert.equal(result.refreshed, false);
      const stored = await loadDecryptedOAuthToken(pool, provider, key);
      assert.equal(stored?.accessToken, 'enrolled-access'); assert.equal(stored?.refreshToken, 'enrolled-refresh');
      await save(provider, 'old-access', 'old-refresh');
      const enteredFail = defer(), finishFail = defer();
      const failing = serializedOAuthRefresh({...opts, exchange: async () => { enteredFail.resolve(); await finishFail.promise; throw new Error('provider failure'); }});
      await enteredFail.promise; await save(provider, 'enrolled-again', 'refresh-again'); finishFail.resolve();
      const recovered = await failing;
      assert.equal(recovered.token.accessToken, 'enrolled-again'); assert.equal(recovered.token.lastError, null);
    }
  } finally { await fixtureLock.query("SELECT pg_advisory_unlock(hashtext('wfdj-oauth-test-fixture'))"); fixtureLock.release(); await pool.end(); }
});


test('rejects known transaction poolers', () => {
  assert.throws(() => assertDirectOAuthDatabaseUrl('postgres://u:p@ep-pooler.example/db'));
  assert.throws(() => assertDirectOAuthDatabaseUrl('postgres://u:p@db.example/db?pgbouncer=true'));
  assert.doesNotThrow(() => assertDirectOAuthDatabaseUrl('postgres://u:p@db.example/db'));
});

test('key rotation waits for in-flight token refresh', {skip: !url}, async () => {
  const pool = new pg.Pool({connectionString: url, max: 4});
  const fixtureLock = await pool.connect();
  await fixtureLock.query("SELECT pg_advisory_lock(hashtext('wfdj-oauth-test-fixture'))");
  const newKey = Buffer.alloc(32, 8).toString('base64');
  try {
    await saveEncryptedOAuthToken(pool, {provider:'soundcloud', accessToken:'old', refreshToken:'old-refresh', accessExpiresAt:new Date(0), encKeyB64:key});
    const entered = defer(), release = defer();
    const refresh = serializedOAuthRefresh({pool, provider:'soundcloud', key, now, shouldRefresh:()=>true,
      exchange: async () => {entered.resolve(); await release.promise; return {accessToken:'new',refreshToken:'new-refresh',expiresInSec:3600};}});
    await entered.promise;
    let finished = false;
    const rotation = rotateOAuthTokensEncryption(pool, newKey, key, createLogger('test')).then(() => {finished = true;});
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(finished, false);
    release.resolve(); await refresh; await rotation;
    assert.equal((await loadDecryptedOAuthToken(pool, 'soundcloud', newKey))?.refreshToken, 'new-refresh');
  } finally { await fixtureLock.query("SELECT pg_advisory_unlock(hashtext('wfdj-oauth-test-fixture'))"); fixtureLock.release(); await pool.end(); }
});

