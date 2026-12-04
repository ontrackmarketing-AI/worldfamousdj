import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  ConfigError,
  loadBotConfig,
  loadWatchdogConfig,
  loadWorkerConfig,
  resolveSlackActor,
} from '../../src/shared/config.js';
import {
  decryptToken,
  encryptToken,
  randomHexToken,
  sha256Hex,
  sha256Uint32Fraction,
} from '../../src/shared/crypto.js';
import {
  closePool,
  createDbPool,
  createStubDbPool,
  withTransaction,
} from '../../src/shared/db.js';
import {
  computeLocalDateInstant,
  computeNightlyBoundary,
  getLocalParts,
  getNightlyDrainStatus,
  isInNightlyDrainWindow,
} from '../../src/shared/dst.js';
import {
  computeBackoffSec,
  enqueueJob,
  recordIncident,
  upsertServiceHeartbeat,
} from '../../src/shared/job-utils.js';
import { createLogger, redactObject } from '../../src/shared/logger.js';
import {
  MemoryMediaStore,
  R2MediaStore,
  createSigV4Headers,
  createSigV4PresignedUrl,
  formatMediaUri,
  parseListObjectsV2Xml,
  parseMediaUri,
} from '../../src/shared/media-store.js';
import {
  checkCamelotCompat,
  checkEnergyLift,
  checkMidiScale,
  checkPitchShift,
  checkTempoRatio,
  resolveCompatibleCamelots,
  transposeCamelot,
  type MidiNote,
  type PitchRole,
  type ScaleName,
} from '../../src/shared/theory.js';
import {
  BATCH_JOB_TYPES,
  INTERACTIVE_JOB_TYPES,
  JOB_SPECS,
  JOB_TYPES,
  POD_JOB_TYPES,
} from '../../src/shared/types.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const REPO_ROOT = resolve(__dirname, '..', '..');

describe('types & JOB_SPECS', () => {
  it('defines all 21 canonical job types partitioned across 3 lanes', () => {
    assert.equal(JOB_TYPES.length, 21);
    assert.equal(Object.keys(JOB_SPECS).length, 21);
    assert.equal(
      INTERACTIVE_JOB_TYPES.length + BATCH_JOB_TYPES.length + POD_JOB_TYPES.length,
      21,
    );
    assert.deepEqual([...POD_JOB_TYPES].sort(), ['deconstruct_track', 'music_make']);
    assert.equal(JOB_SPECS.gpu_start.priority, 10);
    assert.equal(JOB_SPECS.gpu_start.maxRuntimeSec, 420);
    assert.equal(JOB_SPECS.music_make.maxRuntimeSec, 2400);
    assert.equal(JOB_SPECS.backup_dump.lane, 'batch');
    assert.equal(JOB_SPECS.hydrate_track.lane, 'interactive');
  });
});

describe('config & Slack actor authorization (F-071)', () => {
  it('fails fatally in production mode naming every missing required variable', () => {
    assert.throws(
      () => loadBotConfig({}),
      (err: unknown) => {
        assert.ok(err instanceof ConfigError);
        assert.match(err.message, /DATABASE_URL/);
        assert.match(err.message, /SLACK_BOT_TOKEN/);
        assert.match(err.message, /SLACK_APP_TOKEN/);
        assert.match(err.message, /SLACK_TEAM_ID/);
        return true;
      },
    );

    assert.throws(
      () => loadWorkerConfig({}),
      (err: unknown) => {
        assert.ok(err instanceof ConfigError);
        assert.match(err.message, /DATABASE_URL_APP_DIRECT/);
        assert.match(err.message, /RUNPOD_API_KEY/);
        assert.match(err.message, /WFDJ_TOKEN_ENC_KEY/);
        assert.match(err.message, /R2_ACCOUNT_ID/);
        return true;
      },
    );

    assert.throws(
      () => loadWatchdogConfig({}),
      (err: unknown) => {
        assert.ok(err instanceof ConfigError);
        assert.match(err.message, /SLACK_ALERT_WEBHOOK_URL/);
        assert.match(err.message, /HEALTHCHECK_PING_URL/);
        return true;
      },
    );
  });

  it('loads all three service configs cleanly under WFDJ_STUB=1 with accurate boolean parsing', () => {
    const bot = loadBotConfig({
      WFDJ_STUB: '1',
      ALLOW_COLLAB_PUBLISH_APPROVE: 'false',
    });
    assert.equal(bot.WFDJ_STUB, true);
    assert.equal(bot.ALLOW_COLLAB_PUBLISH_APPROVE, false);
    assert.equal(bot.NIGHTLY_STOP_LOCAL_TIME, '02:00');
    assert.equal(bot.TZ, 'America/Chicago');

    const worker = loadWorkerConfig({
      WFDJ_STUB: '1',
      JEV_ENABLED: 'false',
      RAG_AUDIO_LEG: 'false',
    });
    assert.equal(worker.MEDIA_STORE_DRIVER, 'r2');
    assert.equal(worker.JEV_ENABLED, false);
    assert.equal(worker.RAG_AUDIO_LEG, false);
    assert.equal(worker.WORKER_POLL_MS, 2000);
    assert.equal(worker.WORKER_LEASE_TTL_SEC, 120);
    assert.equal(worker.RUNPOD_PROVISION_TIMEOUT_SEC, 420);
    assert.equal(worker.NEON_AI_GATEWAY_CHAT_BASE_URL, 'https://gateway.stub.local/v1');

    const watchdog = loadWatchdogConfig({ WFDJ_STUB: '1' });
    assert.equal(watchdog.RUNPOD_RECONCILE_SEC, 60);
    assert.equal(watchdog.RUNPOD_ORPHAN_GRACE_SEC, 300);
    assert.equal(watchdog.SOUNDCLOUD_POLL_SECONDS, 180);
  });

  it('resolveSlackActor rejects unknown/empty Slack users (returns null, NEVER system)', () => {
    const cfg = {
      SLACK_USER_BRYSON: 'U01BRYSON',
      SLACK_USER_GRAYSON: 'U02GRAYSON',
    };
    assert.deepEqual(resolveSlackActor('U01BRYSON', cfg), {
      actorType: 'curator',
      actorId: 'U01BRYSON',
    });
    assert.deepEqual(resolveSlackActor('U02GRAYSON', cfg), {
      actorType: 'collaborator',
      actorId: 'U02GRAYSON',
    });
    assert.equal(resolveSlackActor('U99STRANGER', cfg), null);
    assert.equal(resolveSlackActor('', cfg), null);
    assert.equal(resolveSlackActor(undefined, cfg), null);
    assert.equal(resolveSlackActor(null, cfg), null);
  });
});

describe('logger secret redaction & RunPod env stripping', () => {
  it('recursively masks secret-like keys, strips RunPod env arrays, and scrubs URL passwords', () => {
    const lines: string[] = [];
    const logger = createLogger('wfdj-worker', {
      level: 'debug',
      stream: (line) => lines.push(line),
      redactValues: ['super-live-bearer-value'],
    });

    logger.info('pod_created', {
      podId: 'pod_123',
      SLACK_BOT_TOKEN: 'xoxb-secret',
      nested: {
        api_key: 'rpa_999',
        clientSecret: 'sec_abc',
        password: 'pw',
        authorization: 'Bearer xyz',
        credential: 'cred',
        cookie: 'sid=1',
        database_url: 'postgres://wfdj_app:topsecret@ep-host/neondb',
        safeField: 'hello super-live-bearer-value world',
      },
      runpodResponse: {
        id: 'pod_123',
        env: [
          { key: 'DATABASE_URL_MUSIC', value: 'postgres://wfdj_music:pw@host/db' },
          { key: 'VLLM_API_KEY', value: 'deadbeef' },
        ],
      },
      err: new Error('connect failed postgres://user:mypassword@neon.tech/db'),
    });

    assert.equal(lines.length, 1);
    const parsed = JSON.parse(lines[0]!) as Record<string, unknown>;
    assert.equal(parsed.service, 'wfdj-worker');
    assert.equal(parsed.podId, 'pod_123');
    assert.equal(parsed.SLACK_BOT_TOKEN, '[REDACTED]');

    const nested = parsed.nested as Record<string, unknown>;
    assert.equal(nested.api_key, '[REDACTED]');
    assert.equal(nested.clientSecret, '[REDACTED]');
    assert.equal(nested.password, '[REDACTED]');
    assert.equal(nested.authorization, '[REDACTED]');
    assert.equal(nested.credential, '[REDACTED]');
    assert.equal(nested.cookie, '[REDACTED]');
    assert.equal(nested.database_url, '[REDACTED]');
    assert.equal(nested.safeField, 'hello [REDACTED] world');

    const rp = parsed.runpodResponse as Record<string, unknown>;
    assert.equal(rp.env, '[STRIPPED_ENV]');

    const errObj = parsed.err as Record<string, unknown>;
    assert.equal(errObj.message, 'connect failed postgres://user:[REDACTED]@neon.tech/db');
  });

  it('handles circular references safely', () => {
    const a: Record<string, unknown> = { ok: true };
    a.self = a;
    const redacted = redactObject(a) as Record<string, unknown>;
    assert.equal(redacted.self, '[Circular]');
  });
});

describe('crypto AES-256-GCM token vault & SHA-256 helpers', () => {
  const key1 = Buffer.alloc(32, 0x11).toString('base64');
  const key2 = Buffer.alloc(32, 0x22).toString('base64');

  it('encrypts/decrypts using wire format 0x01 || 12B IV || ct || 16B tag with provider AAD', () => {
    const enc1 = encryptToken('sc-access-token-abc', 'soundcloud', key1);
    const enc2 = encryptToken('sc-access-token-abc', 'soundcloud', key1);

    assert.equal(enc1[0], 0x01);
    assert.ok(enc1.length === 1 + 12 + Buffer.byteLength('sc-access-token-abc') + 16);
    assert.notDeepEqual(enc1.subarray(1, 13), enc2.subarray(1, 13)); // fresh random IV

    assert.equal(decryptToken(enc1, 'soundcloud', key1), 'sc-access-token-abc');
  });

  it('fails decryption on wrong AAD (provider tamper) or ciphertext mutation', () => {
    const enc = encryptToken('tiktok-secret-token', 'tiktok', key1);

    // Wrong provider AAD
    assert.throws(() => decryptToken(enc, 'soundcloud', key1), /decryption failed/i);

    // Mutate ciphertext byte
    const tampered = Buffer.from(enc);
    tampered[15] = tampered[15]! ^ 0xff;
    assert.throws(() => decryptToken(tampered, 'tiktok', key1), /decryption failed/i);

    // Invalid version byte
    const badVer = Buffer.from(enc);
    badVer[0] = 0x02;
    assert.throws(() => decryptToken(badVer, 'tiktok', key1), /Unsupported encrypted token version/i);
  });

  it('supports dual-key rotation via prevKeyBase64', () => {
    const encWithOld = encryptToken('rotated-oauth-refresh', 'soundcloud', key1);
    assert.throws(() => decryptToken(encWithOld, 'soundcloud', key2));
    assert.equal(decryptToken(encWithOld, 'soundcloud', key2, key1), 'rotated-oauth-refresh');
  });

  it('computes deterministic sha256Uint32Fraction in [0, 1) and randomHexToken', () => {
    const u1 = sha256Uint32Fraction('planning-session-uuid-1');
    const u2 = sha256Uint32Fraction('planning-session-uuid-1');
    const uTie = sha256Uint32Fraction('planning-session-uuid-1', 4);

    assert.equal(u1, u2);
    assert.ok(u1 >= 0 && u1 < 1);
    assert.ok(uTie >= 0 && uTie < 1);
    assert.notEqual(u1, uTie);

    const tok = randomHexToken(32);
    assert.equal(tok.length, 64);
    assert.match(tok, /^[0-9a-f]{64}$/);
  });
});

describe('media-store: MemoryMediaStore & R2 SigV4 signing', () => {
  it('supports put/get/head/list/delete and presigned URLs in MemoryMediaStore', async () => {
    const store = new MemoryMediaStore();
    const uri = store.formatUri('wfdj-media', 'media/masters/song-1/abc123.wav');
    assert.equal(uri, 'r2://wfdj-media/media/masters/song-1/abc123.wav');
    assert.deepEqual(parseMediaUri(uri), {
      driver: 'r2',
      bucket: 'wfdj-media',
      key: 'media/masters/song-1/abc123.wav',
    });

    const data = Buffer.from('RIFF....WAVEfmt lossless-data');
    const putRes = await store.put(uri, data, {
      contentType: 'audio/wav',
      metadata: { song_id: 'song-1' },
    });
    assert.equal(putRes.size, data.length);
    assert.equal(putRes.sha256, sha256Hex(data));

    const headRes = await store.head(uri);
    assert.equal(headRes.exists, true);
    assert.equal(headRes.size, data.length);
    assert.equal(headRes.contentType, 'audio/wav');
    assert.equal(headRes.metadata?.song_id, 'song-1');

    const got = await store.get(uri);
    assert.deepEqual(got, data);

    const listed = await store.list('r2://wfdj-media/media/masters/');
    assert.equal(listed.length, 1);
    assert.equal(listed[0]!.uri, uri);

    const putUrl = await store.presignPut(uri, { expiresInSec: 900 });
    const getUrl = await store.presignGet(uri, { expiresInSec: 300 });
    assert.match(putUrl, /X-Amz-Algorithm=AWS4-HMAC-SHA256/);
    assert.match(putUrl, /X-Amz-Expires=900/);
    assert.match(getUrl, /X-Amz-Expires=300/);

    await store.delete(uri);
    assert.equal((await store.head(uri)).exists, false);
  });

  it('rejects unsafe R2 URIs (path traversal / invalid driver)', () => {
    assert.throws(() => parseMediaUri('s3://wfdj-media/foo'));
    assert.throws(() => parseMediaUri('r2://wfdj-media/../etc/passwd'));
    assert.throws(() => formatMediaUri('INVALID_BUCKET', 'file.wav'));
  });

  it('produces deterministic AWS SigV4 headers, presigned URLs, and handles R2 fetch operations', async () => {
    const fixedNow = new Date('2026-12-01T12:00:00.000Z');
    const endpointUrl = new URL('https://acct123.r2.cloudflarestorage.com');

    const signed = createSigV4Headers({
      method: 'PUT',
      endpointUrl,
      path: '/wfdj-media/media/slices/asset-1.flac',
      headers: { 'content-type': 'audio/flac' },
      payloadHash: sha256Hex('flac-bytes'),
      accessKeyId: 'AKIASTUBACCESS',
      secretAccessKey: 'stub-secret-access-key',
      region: 'auto',
      now: fixedNow,
    });
    assert.equal(
      signed.url,
      'https://acct123.r2.cloudflarestorage.com/wfdj-media/media/slices/asset-1.flac',
    );
    assert.equal(signed.headers['x-amz-date'], '20261201T120000Z');
    assert.match(
      signed.headers.authorization!,
      /^AWS4-HMAC-SHA256 Credential=AKIASTUBACCESS\/20261201\/auto\/s3\/aws4_request, SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/,
    );

    const presignedPut = createSigV4PresignedUrl({
      method: 'PUT',
      endpointUrl,
      path: '/wfdj-media/media/masters/s1/staging.wav',
      accessKeyId: 'AKIASTUBACCESS',
      secretAccessKey: 'stub-secret-access-key',
      region: 'auto',
      expiresInSec: 900,
      contentType: 'audio/wav',
      now: fixedNow,
    });
    const parsedUrl = new URL(presignedPut);
    assert.equal(parsedUrl.searchParams.get('X-Amz-Algorithm'), 'AWS4-HMAC-SHA256');
    assert.equal(
      parsedUrl.searchParams.get('X-Amz-Credential'),
      'AKIASTUBACCESS/20261201/auto/s3/aws4_request',
    );
    assert.equal(parsedUrl.searchParams.get('X-Amz-Date'), '20261201T120000Z');
    assert.equal(parsedUrl.searchParams.get('X-Amz-Expires'), '900');
    assert.equal(parsedUrl.searchParams.get('X-Amz-SignedHeaders'), 'content-type;host');
    assert.match(parsedUrl.searchParams.get('X-Amz-Signature') ?? '', /^[0-9a-f]{64}$/);

    // End-to-end R2MediaStore with injected offline fetch
    const calls: { url: string; method: string; auth?: string }[] = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method ?? 'GET';
      const headers = (init?.headers ?? {}) as Record<string, string>;
      calls.push({ url, method, auth: headers.authorization });

      if (method === 'PUT') {
        return new Response(null, { status: 200, headers: { etag: '"etag123"' } });
      }
      if (method === 'GET' && url.includes('list-type=2')) {
        const xml = `<?xml version="1.0" encoding="UTF-8"?>
          <ListBucketResult>
            <IsTruncated>false</IsTruncated>
            <Contents>
              <Key>backups/2026-12-01/dump.age</Key>
              <Size>4096</Size>
              <ETag>"e1"</ETag>
              <LastModified>2026-12-01T09:45:00.000Z</LastModified>
            </Contents>
          </ListBucketResult>`;
        return new Response(xml, { status: 200 });
      }
      if (method === 'GET') {
        return new Response(Buffer.from('payload-bytes'), { status: 200 });
      }
      if (method === 'HEAD') {
        return new Response(null, { status: 404 });
      }
      return new Response(null, { status: 204 });
    };

    const r2 = new R2MediaStore({
      accountId: 'acct123',
      accessKeyId: 'AKIASTUBACCESS',
      secretAccessKey: 'stub-secret-access-key',
      fetchImpl: mockFetch,
      now: () => fixedNow,
    });

    const res = await r2.put('r2://wfdj-private/backups/2026-12-01/dump.age', 'payload-bytes');
    assert.equal(res.etag, 'etag123');
    const fetched = await r2.get('r2://wfdj-private/backups/2026-12-01/dump.age');
    assert.equal(fetched.toString('utf8'), 'payload-bytes');
    const headMissing = await r2.head('r2://wfdj-private/backups/missing.age');
    assert.equal(headMissing.exists, false);
    const entries = await r2.list('wfdj-private', 'backups/');
    assert.equal(entries.length, 1);
    assert.equal(entries[0]!.uri, 'r2://wfdj-private/backups/2026-12-01/dump.age');
    assert.equal(entries[0]!.size, 4096);
    await r2.delete('r2://wfdj-private/backups/2026-12-01/dump.age');
    assert.equal(calls.length, 5);
    assert.ok(calls.every((c) => c.auth?.startsWith('AWS4-HMAC-SHA256 ')));

    // XML entity unescaping check
    const xmlParsed = parseListObjectsV2Xml(
      'wfdj-media',
      '<ListBucketResult><IsTruncated>false</IsTruncated><Contents><Key>a&amp;b.wav</Key><Size>10</Size></Contents></ListBucketResult>',
    );
    assert.equal(xmlParsed.entries[0]!.key, 'a&b.wav');
  });
});

describe('DST nightly boundary (America/Chicago)', () => {
  it('computes normal winter (CST = UTC-6) and summer (CDT = UTC-5) 02:00 boundaries', () => {
    // Normal winter evening: 2026-01-14 23:00 CST = 2026-01-15T05:00:00Z -> 2026-01-15 02:00 CST = 08:00Z
    const winterBoundary = computeNightlyBoundary(new Date('2026-01-15T05:00:00Z'));
    assert.equal(winterBoundary.toISOString(), '2026-01-15T08:00:00.000Z');
    const wp = getLocalParts(winterBoundary, 'America/Chicago');
    assert.equal(wp.hour, 2);
    assert.equal(wp.minute, 0);

    // Normal summer evening: 2026-07-14 23:00 CDT = 2026-07-15T04:00:00Z -> 2026-07-15 02:00 CDT = 07:00Z
    const summerBoundary = computeNightlyBoundary(new Date('2026-07-15T04:00:00Z'));
    assert.equal(summerBoundary.toISOString(), '2026-07-15T07:00:00.000Z');
    const sp = getLocalParts(summerBoundary, 'America/Chicago');
    assert.equal(sp.hour, 2);
    assert.equal(sp.minute, 0);
  });

  it('handles spring-forward night (2026-03-08): 02:00 does not exist -> 03:00 CDT (08:00Z)', () => {
    // 2026-03-08 01:30 CST = 2026-03-08T07:30:00Z
    // At 07:59:59Z it is 01:59:59 CST; at 08:00:00Z clocks jump to 03:00:00 CDT.
    const boundary = computeNightlyBoundary(new Date('2026-03-08T07:30:00Z'));
    assert.equal(boundary.toISOString(), '2026-03-08T08:00:00.000Z');
    const parts = getLocalParts(boundary, 'America/Chicago');
    assert.equal(parts.year, 2026);
    assert.equal(parts.month, 3);
    assert.equal(parts.day, 8);
    assert.equal(parts.hour, 3);
    assert.equal(parts.minute, 0);

    // Drain window is [07:45Z, 08:00Z) — 15 elapsed minutes before jump
    assert.equal(isInNightlyDrainWindow(new Date('2026-03-08T07:44:59Z'), boundary, 15), false);
    assert.equal(isInNightlyDrainWindow(new Date('2026-03-08T07:45:00Z'), boundary, 15), true);
    assert.equal(isInNightlyDrainWindow(new Date('2026-03-08T07:59:59Z'), boundary, 15), true);
    assert.equal(isInNightlyDrainWindow(new Date('2026-03-08T08:00:00Z'), boundary, 15), false);

    // At exact boundary 08:00Z (03:00 CDT), next boundary moves to 2026-03-09 02:00 CDT (07:00Z)
    const afterBoundary = computeNightlyBoundary(new Date('2026-03-08T08:00:00Z'));
    assert.equal(afterBoundary.toISOString(), '2026-03-09T07:00:00.000Z');
  });

  it('handles fall-back night (2026-11-01): 01:00-01:59 repeats, single 02:00 CST (08:00Z)', () => {
    // First 01:30 CDT = 06:30Z; second 01:30 CST = 07:30Z; single 02:00 CST = 08:00Z
    const bFromFirstHour = computeNightlyBoundary(new Date('2026-11-01T06:30:00Z'));
    const bFromSecondHour = computeNightlyBoundary(new Date('2026-11-01T07:30:00Z'));
    assert.equal(bFromFirstHour.toISOString(), '2026-11-01T08:00:00.000Z');
    assert.equal(bFromSecondHour.toISOString(), '2026-11-01T08:00:00.000Z');

    const parts = getLocalParts(bFromFirstHour, 'America/Chicago');
    assert.equal(parts.hour, 2);
    assert.equal(parts.minute, 0);

    // First 01:45 CDT (06:45Z) is 75 minutes before 02:00 CST -> NOT in 15-min drain window!
    assert.equal(isInNightlyDrainWindow(new Date('2026-11-01T06:45:00Z'), bFromFirstHour, 15), false);
    // Second 01:45 CST (07:45Z) IS 15 minutes before 02:00 CST -> IN drain window!
    const status = getNightlyDrainStatus(new Date('2026-11-01T07:50:00Z'));
    assert.equal(status.inDrainWindow, true);
    assert.equal(status.minutesRemaining, 10);

    // Direct local date check
    assert.equal(
      computeLocalDateInstant(2026, 11, 1, '02:00', 'America/Chicago').toISOString(),
      '2026-11-01T08:00:00.000Z',
    );
  });
});

describe('theory.ts vs contracts/fixtures/theory-parity.json (DAW7)', () => {
  interface TheoryFixtureFile {
    camelot_cases: Array<{
      id: string;
      rule: string;
      input: { a: string; b: string; pitch_shift_b: number; stem_role?: PitchRole };
      expected: { ok: boolean; rule?: string; effective_b?: string; soft_warnings?: string[] };
    }>;
    energy_lift_cases: Array<{
      id: string;
      rule: string;
      input: { from_camelot: string; to_camelot: string; at_drop_boundary: boolean };
      expected: { ok: boolean; rule?: string; semitones?: number };
    }>;
    tempo_cases: Array<{
      id: string;
      rule: string;
      input: { stem_bpm: number; target_bpm: number; soft_max_stretch_pct: number };
      expected: {
        ok: boolean;
        rule?: string;
        ratio?: string;
        stretch_pct?: number;
        chop_required?: boolean;
        soft_warnings?: string[];
      };
    }>;
    midi_scale_cases: Array<{
      id: string;
      rule: string;
      input: {
        track: string;
        camelot: string;
        scale: ScaleName;
        notes: Array<{ midi: number; start_beat: number; duration_beats: number }>;
      };
      expected: { ok: boolean; rule?: string };
    }>;
  }

  const fixturePath = resolve(REPO_ROOT, 'contracts', 'fixtures', 'theory-parity.json');
  const fixtures = JSON.parse(readFileSync(fixturePath, 'utf8')) as TheoryFixtureFile;

  it('passes all Camelot & pitch-shift parity cases', () => {
    assert.ok(fixtures.camelot_cases.length >= 10);
    for (const tc of fixtures.camelot_cases) {
      const res = checkPitchShift(tc.input.b, tc.input.a, {
        role: tc.input.stem_role ?? 'borrowed_vocal',
        requestedShiftSemitones: tc.input.pitch_shift_b,
      });
      assert.equal(res.ok, tc.expected.ok, `${tc.id}: ok mismatch`);
      if (tc.expected.effective_b !== undefined) {
        assert.equal(res.shiftedCamelot, tc.expected.effective_b, `${tc.id}: effective_b mismatch`);
      }
      if (tc.expected.rule !== undefined && !tc.expected.ok) {
        assert.equal(res.rule, tc.expected.rule, `${tc.id}: rule mismatch`);
      }
      if (tc.expected.soft_warnings !== undefined) {
        assert.deepEqual(res.softWarnings, tc.expected.soft_warnings, `${tc.id}: soft_warnings mismatch`);
      }
    }
  });

  it('passes all energy-lift parity cases', () => {
    for (const tc of fixtures.energy_lift_cases) {
      const res = checkEnergyLift(tc.input.from_camelot, tc.input.to_camelot, {
        atDropBoundary: tc.input.at_drop_boundary,
      });
      assert.equal(res.ok, tc.expected.ok, `${tc.id}: ok mismatch`);
      if (tc.expected.semitones !== undefined) {
        assert.equal(res.liftSemitones, tc.expected.semitones, `${tc.id}: semitones mismatch`);
      }
      if (tc.expected.rule !== undefined && !tc.expected.ok) {
        assert.equal(res.rule, tc.expected.rule, `${tc.id}: rule mismatch`);
      }
    }
  });

  it('passes all tempo-ratio & chop_required parity cases', () => {
    for (const tc of fixtures.tempo_cases) {
      const res = checkTempoRatio(tc.input.target_bpm, tc.input.stem_bpm, {
        maxStretchPct: tc.input.soft_max_stretch_pct,
      });
      assert.equal(res.ok, tc.expected.ok, `${tc.id}: ok mismatch`);
      if (tc.expected.ratio !== undefined) {
        assert.equal(res.ratioLabel, tc.expected.ratio, `${tc.id}: ratio mismatch`);
      }
      if (tc.expected.chop_required !== undefined) {
        assert.equal(res.needsChop, tc.expected.chop_required, `${tc.id}: needsChop mismatch`);
      }
      if (tc.expected.stretch_pct !== undefined) {
        assert.ok(
          Math.abs(res.stretchPct - tc.expected.stretch_pct) < 0.05,
          `${tc.id}: stretch_pct mismatch (got ${res.stretchPct}, want ${tc.expected.stretch_pct})`,
        );
      }
      if (tc.expected.soft_warnings !== undefined) {
        assert.deepEqual(res.softWarnings, tc.expected.soft_warnings, `${tc.id}: soft_warnings mismatch`);
      }
      if (tc.expected.rule !== undefined && !tc.expected.ok) {
        assert.equal(res.rule, tc.expected.rule, `${tc.id}: rule mismatch`);
      }
    }
  });

  it('passes all MIDI scale, Phrygian, Sub_Bass floor/legato, and low-register octave parity cases', () => {
    for (const tc of fixtures.midi_scale_cases) {
      const notes: MidiNote[] = tc.input.notes.map((n) => ({
        pitch: n.midi,
        startBeat: n.start_beat,
        durationBeats: n.duration_beats,
      }));
      const res = checkMidiScale(notes, {
        camelot: tc.input.camelot,
        scale: tc.input.scale,
        trackName: tc.input.track,
      });
      assert.equal(res.ok, tc.expected.ok, `${tc.id}: ok mismatch (violations: ${JSON.stringify(res.violations)})`);
      if (tc.expected.rule !== undefined && !tc.expected.ok) {
        assert.equal(res.rule, tc.expected.rule, `${tc.id}: rule mismatch`);
      }
    }
  });

  it('resolveCompatibleCamelots returns exact reachable keys for maxShiftSt=0 and maxShiftSt=2', () => {
    assert.deepEqual(resolveCompatibleCamelots('8A', 0), ['7A', '8A', '8B', '9A']);
    const within2 = resolveCompatibleCamelots('8A', 2);
    assert.ok(within2.includes('8A'));
    assert.ok(within2.includes('10A')); // 10A - 2 st = 8A
    assert.ok(within2.includes('1A')); // 1A + 1 st = 8A
    assert.ok(!within2.includes('9B')); // diagonal cannot reach 8A/7A/9A/8B within ±2? Wait: 9B - 2 = 7B != 8B; 9B + 1 = 4B; 9B - 1 = 2B; 9B + 2 = 11B -> not compatible!
    assert.equal(checkCamelotCompat(transposeCamelot('10A', -2), '8A'), true);
  });
});

describe('db & job-utils offline behavior', () => {
  it('computes exponential retry backoff min(1800, 30 * 4^(attempts-1))', () => {
    assert.equal(computeBackoffSec(1), 30);
    assert.equal(computeBackoffSec(2), 120);
    assert.equal(computeBackoffSec(3), 480);
    assert.equal(computeBackoffSec(4), 1800);
    assert.equal(computeBackoffSec(10), 1800);
  });

  it('handles stub pool transactions, rollback, enqueueJob, heartbeat, and incident recording', async () => {
    const queries: Array<{ sql: string; values?: unknown[] }> = [];
    const pool = createStubDbPool((text, values) => {
      queries.push({ sql: text, values });
      if (text.includes('INSERT INTO jobs')) {
        return {
          rows: [
            {
              id: '00000000-0000-0000-0000-000000000001',
              job_type: values?.[0],
              status: 'pending',
              priority: values?.[1],
              run_on: values?.[4],
            },
          ],
        };
      }
      if (text.includes('INSERT INTO ops_incidents')) {
        return { rows: [{ id: '00000000-0000-0000-0000-000000000099' }] };
      }
      return { rows: [] };
    });

    const result = await withTransaction(pool, async (client) => {
      const enq = await enqueueJob(client, {
        jobType: 'hydrate_track',
        payload: { song_id: 's1' },
        idempotencyKey: 'hydrate:s1',
        actorType: 'curator',
        actorId: 'U01BRYSON',
      });
      await upsertServiceHeartbeat(client, 'wfdj-worker', { slots_busy: 1 });
      const inc = await recordIncident(client, {
        severity: 'warn',
        source: 'worker',
        message: 'test incident',
        dedupeKey: 'test:1',
      });
      return { enq, inc };
    });

    assert.equal(result.enq.inserted, true);
    assert.equal(result.enq.job.job_type, 'hydrate_track');
    assert.equal(result.enq.job.run_on, 'ttt-ci');
    assert.equal(result.inc.id, '00000000-0000-0000-0000-000000000099');
    assert.equal(queries[0]!.sql, 'BEGIN');
    assert.equal(queries[queries.length - 1]!.sql, 'COMMIT');

    // Rollback path
    await assert.rejects(
      () =>
        withTransaction(pool, async () => {
          throw new Error('boom');
        }),
      /boom/,
    );
    assert.equal(queries[queries.length - 1]!.sql, 'ROLLBACK');

    // createDbPool with stub:// attaches error handler without crashing
    const logs: string[] = [];
    const logger = createLogger('test-db', { stream: (l) => logs.push(l) });
    const stubPool = createDbPool('stub://wfdj@localhost/db', logger);
    stubPool.emit('error', new Error('idle disconnect'));
    assert.equal(logs.length, 1);
    assert.match(logs[0]!, /pg_pool_idle_error/);
    await closePool(stubPool, logger);
    await closePool(pool, logger);
  });
});


it('worker Vital archive digest validates lowercase SHA-256', () => {
  assert.equal(loadWorkerConfig({WFDJ_STUB:'1'}).WFDJ_VITAL_ARCHIVE_SHA256, 'a'.repeat(64));
  assert.throws(() => loadWorkerConfig({WFDJ_STUB:'1', WFDJ_VITAL_ARCHIVE_SHA256:'invalid'}), /WFDJ_VITAL_ARCHIVE_SHA256/);
  assert.throws(() => loadWorkerConfig({WFDJ_STUB:'1', WFDJ_VITAL_ARCHIVE_SHA256:'A'.repeat(64)}), /WFDJ_VITAL_ARCHIVE_SHA256/);
});
