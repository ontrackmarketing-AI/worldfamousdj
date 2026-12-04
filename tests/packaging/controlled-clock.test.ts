import assert from 'node:assert/strict';
import { test } from 'node:test';
import { handleModalSubmission } from '../../src/bot/actions.js';
import { createLogger, createStubDbPool, loadBotConfig } from '../../src/shared/index.js';

test('mark posted schedules 24h, 72h and seven-day pulls from controlled registration time', async () => {
  const cfg = loadBotConfig({ WFDJ_STUB: '1' });
  const calls: { sql: string; args: unknown[] }[] = [];
  const postId = '22222222-2222-4222-8222-222222222222';
  const pool = createStubDbPool((sql, values = []) => {
    calls.push({ sql, args: values });
    if (sql.includes('FROM generations g')) return { rows: [{ status: 'approved', is_exploration: false, official_sound_id: null, clip_element_id: null }] };
    if (sql.includes('INSERT INTO posts')) return { rows: [{ id: postId }] };
    if (sql.includes('INSERT INTO jobs')) return { rows: [{ id: 'job' }] };
    return { rows: [] };
  });
  const result = await handleModalSubmission({
    callbackId: 'post_mark_posted_submit', teamId: cfg.SLACK_TEAM_ID, userId: cfg.SLACK_USER_BRYSON,
    privateMetadata: JSON.stringify({ generationId: '11111111-1111-4111-8111-111111111111', channelId: cfg.SLACK_CHANNEL_GEN }),
    values: { url: { value: { value: 'https://example.com/video/123456' } }, platform: { value: { selected_option: { value: 'tiktok' } } } },
  }, { pool, config: cfg, logger: createLogger('test', { stream: () => undefined }), now: () => new Date('2026-12-03T18:00:00Z') });
  assert.equal(result.ok, true);
  const jobs = calls.filter(call => call.sql.includes('INSERT INTO jobs'));
  assert.equal(jobs.length, 3);
  assert.deepEqual(jobs.map(j => j.args[5]), ['2026-12-04T18:00:00.000Z', '2026-12-06T18:00:00.000Z', '2026-12-10T18:00:00.000Z']);
  assert.deepEqual(jobs.map(j => JSON.parse(String(j.args[2])).horizon), ['24h', '72h', '7d']);
  assert.ok(jobs.every(j => JSON.parse(String(j.args[2])).post_id === postId));
});
