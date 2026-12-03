/**
 * Wave 7 test suite (`node:test`):
 * - Official Sounds `sound_status_check` (alert-only HEAD, 10d lag, G2-4 < 3 buffer)
 * - Publish Gate (deliver / hold / override, Gear 2 finishing exemption, Strike Governor pause at 2/90d)
 * - Rightsholder Denylist
 * - FFmpeg `video_prep` filtergraph security (`textfile=` + `expansion=none`, clamped seek, `.ass` kinetic captions, still+showwaves fallback)
 * - `deliver_generation` external Slack upload & signed R2 links
 * - TikTok Display API dynamic OAuth refresh, `stats_pull` untracked reconcile, 2-night missing alert & `score_posts` chaining
 * - Gemini Screenshot OCR validation (`12.4K` rounding, 2% unlike drift, `<0.80` confidence reject, `>25%` API divergence reject) & Tue/Fri sound reminders
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  MemoryMediaStore,
  createLogger,
  createStubDbPool,
  encryptToken,
  loadWorkerConfig,
  type JobRow,
  type Queryable,
} from '../../src/shared/index.js';
import { StubGeminiClient, type OcrStatsResult } from '../../src/worker/clients/gemini.js';
import {
  HttpTikTokDisplayClient,
  StubTikTokDisplayClient,
  getValidTikTokAccessToken,
} from '../../src/worker/clients/tiktok.js';
import {
  buildSoundScreenshotReminder,
  buildVideoPrepFiltergraph,
  checkStrikeGovernor,
  clampBrollSeekMs,
  createPackagingHandlers,
  evaluatePublishGate,
  generateAssSubtitles,
  isRightsholderDenylisted,
  parseAbbreviatedCount,
  validateOcrResult,
  type FfmpegEncodeInput,
  type PackagingSlackClient,
} from '../../src/worker/handlers/packaging.js';
import type { JobContext } from '../../src/worker/registry.js';

const STUB_CFG = loadWorkerConfig({ WFDJ_STUB: '1' });
const SILENT_LOGGER = createLogger('test-packaging', { level: 'error', stream: () => undefined });

interface RecordedSlackCall {
  kind: 'postMessage' | 'update' | 'getUploadURLExternal' | 'completeUploadExternal';
  args: Record<string, unknown>;
}

function createMockSlack(): { client: PackagingSlackClient; calls: RecordedSlackCall[] } {
  const calls: RecordedSlackCall[] = [];
  let seq = 0;

  const client: PackagingSlackClient = {
    chat: {
      async postMessage(args) {
        seq += 1;
        calls.push({ kind: 'postMessage', args: { ...args } });
        return { ts: `1700000000.00000${seq}`, channel: args.channel };
      },
      async update(args) {
        calls.push({ kind: 'update', args: { ...args } });
        return { ts: args.ts, channel: args.channel };
      },
    },
    files: {
      async getUploadURLExternal(args) {
        seq += 1;
        calls.push({ kind: 'getUploadURLExternal', args: { ...args } });
        return {
          ok: true,
          upload_url: `https://files.slack.stub/upload/${seq}`,
          file_id: `F_STUB_${seq}`,
        };
      },
      async completeUploadExternal(args) {
        calls.push({ kind: 'completeUploadExternal', args: { ...args } });
        return { ok: true };
      },
    },
  };

  return { client, calls };
}

function makeJobContext(
  jobType: JobRow['job_type'],
  payload: Record<string, unknown>,
  pool: Queryable,
): JobContext {
  const now = new Date();
  const job: JobRow = {
    id: '11111111-1111-4111-8111-111111111111',
    job_type: jobType,
    status: 'running',
    priority: 40,
    payload,
    result: null,
    error_message: null,
    fail_reason: null,
    attempts: 1,
    max_attempts: 3,
    run_on: 'ttt-ci',
    claimed_by: 'test-worker',
    claimed_at: now,
    run_after: now,
    lease_expires_at: new Date(now.getTime() + 120_000),
    heartbeat_at: now,
    progress_at: now,
    progress_note: null,
    deadline_at: new Date(now.getTime() + 900_000),
    idempotency_key: null,
    parent_job_id: null,
    gpu_session_id: null,
    slack_channel_id: STUB_CFG.SLACK_CHANNEL_GEN,
    slack_message_ts: null,
    actor_type: 'system',
    actor_id: 'wfdj-worker',
    created_at: now,
    updated_at: now,
    finished_at: null,
  };
  return {
    job,
    pool,
    logger: SILENT_LOGGER,
    signal: new AbortController().signal,
    progress: async () => undefined,
  };
}

// ============================================================================
// 1. Publish Gate, Gear 2 Finishing Exemption, Strike Governor & Denylist
// ============================================================================

describe('Publish Gate, Gear 2 Finishing Exemption & Strike Governor (§9.2, §14.1)', () => {
  it('holds Gear 1 clip when carried Official Sound is not live_on_tiktok (zero deliverable files)', async () => {
    const pool = createStubDbPool((sql) => {
      if (sql.includes('FROM generations') && !sql.includes('FROM clip_elements ce')) {
        return {
          rows: [
            {
              id: 'gen-1',
              gear: 1,
              commercial_track: 'research_only',
              publish_gate_status: 'pending',
              project_uri: 'r2://wfdj-media/generations/gen-1/project.rpp',
              stems_export_uri: null,
            },
          ],
        };
      }
      if (sql.includes('FROM collab_events')) return { rows: [{ cleared_at: null }] };
      if (sql.includes('FROM posts')) return { rows: [] };
      if (sql.includes('FROM clip_elements')) {
        return {
          rows: [
            {
              owned_element_version_id: 'oev-1',
              official_sound_id: 'os-1',
              sound_title: 'Laser Bass Hook',
              sound_status: 'submitted_to_distro',
              tiktok_sound_url: null,
            },
          ],
        };
      }
      return { rows: [] };
    });

    const gate = await evaluatePublishGate(pool, 'gen-1');
    assert.equal(gate.status, 'held');
    assert.equal(gate.deliverClipMp4, false);
    assert.equal(gate.deliverClubWav, false);
    assert.equal(gate.deliverFinishingAssets, false);
    assert.equal(gate.gear2FinishingExempt, false);
    assert.match(gate.holdReason ?? '', /HOLD — Official Sound not live/);
    assert.equal(gate.unliveSounds.length, 1);
  });

  it('delivers Gear 1 clip when carried Official Sound is live_on_tiktok', async () => {
    const pool = createStubDbPool((sql) => {
      if (sql.includes('FROM generations') && !sql.includes('FROM clip_elements ce')) {
        return {
          rows: [
            {
              id: 'gen-live',
              gear: 1,
              commercial_track: 'research_only',
              publish_gate_status: 'pending',
              project_uri: null,
              stems_export_uri: null,
            },
          ],
        };
      }
      if (sql.includes('FROM collab_events')) return { rows: [{ cleared_at: null }] };
      if (sql.includes('FROM posts')) return { rows: [] };
      if (sql.includes('FROM clip_elements')) {
        return {
          rows: [
            {
              owned_element_version_id: 'oev-1',
              official_sound_id: 'os-1',
              sound_title: 'Laser Bass Hook',
              sound_status: 'live_on_tiktok',
              tiktok_sound_url: 'https://www.tiktok.com/music/Laser-Bass-Hook-712345',
            },
          ],
        };
      }
      return { rows: [] };
    });

    const gate = await evaluatePublishGate(pool, 'gen-live');
    assert.equal(gate.status, 'deliver');
    assert.equal(gate.deliverClipMp4, true);
    assert.equal(gate.deliverClubWav, true);
    assert.deepEqual(gate.liveSoundUrls, ['https://www.tiktok.com/music/Laser-Bass-Hook-712345']);
  });

  it('supports logged curator override on held clip', async () => {
    const pool = createStubDbPool((sql) => {
      if (sql.includes('FROM generations') && !sql.includes('FROM clip_elements ce')) {
        return {
          rows: [
            {
              id: 'gen-ovr',
              gear: 1,
              commercial_track: 'research_only',
              publish_gate_status: 'held',
              project_uri: null,
              stems_export_uri: null,
            },
          ],
        };
      }
      if (sql.includes('FROM collab_events')) return { rows: [{ cleared_at: null }] };
      if (sql.includes('FROM posts')) return { rows: [] };
      if (sql.includes('FROM clip_elements')) {
        return {
          rows: [
            {
              owned_element_version_id: 'oev-1',
              official_sound_id: 'os-1',
              sound_title: 'Pending Hook',
              sound_status: 'draft',
              tiktok_sound_url: null,
            },
          ],
        };
      }
      return { rows: [] };
    });

    const gate = await evaluatePublishGate(pool, 'gen-ovr', {
      overrideReason: 'Urgent festival promo test',
    });
    assert.equal(gate.status, 'overridden');
    assert.equal(gate.deliverClipMp4, true);
    assert.equal(gate.overrideReason, 'Urgent festival promo test');
  });

  it('explicitly exempts Gear 2 finishing assets (project.rpp, stems.zip) from TikTok hold', async () => {
    const pool = createStubDbPool((sql) => {
      if (sql.includes('FROM generations') && !sql.includes('FROM clip_elements ce')) {
        return {
          rows: [
            {
              id: 'gen-g2',
              gear: 2,
              commercial_track: 'commercial_clear',
              publish_gate_status: 'pending',
              project_uri: 'r2://wfdj-media/generations/gen-g2/project.rpp',
              stems_export_uri: 'r2://wfdj-media/generations/gen-g2/stems.zip',
            },
          ],
        };
      }
      if (sql.includes('FROM collab_events')) return { rows: [{ cleared_at: null }] };
      if (sql.includes('FROM posts')) return { rows: [] };
      if (sql.includes('FROM clip_elements')) {
        return {
          rows: [
            {
              owned_element_version_id: 'oev-g2',
              official_sound_id: null,
              sound_title: null,
              sound_status: null,
              tiktok_sound_url: null,
            },
          ],
        };
      }
      return { rows: [] };
    });

    const gate = await evaluatePublishGate(pool, 'gen-g2');
    assert.equal(gate.status, 'held');
    assert.equal(gate.deliverClipMp4, false);
    assert.equal(gate.deliverClubWav, false);
    assert.equal(gate.gear2FinishingExempt, true);
    assert.equal(gate.deliverFinishingAssets, true);
    assert.equal(gate.finishingAssetUris.projectUri, 'r2://wfdj-media/generations/gen-g2/project.rpp');
    assert.equal(gate.finishingAssetUris.stemsExportUri, 'r2://wfdj-media/generations/gen-g2/stems.zip');
  });

  it('Strike Governor warns at 1 removal/mute and pauses Gear 1 delivery ("Hold: strike review") at 2 in 90 days', async () => {
    // 1 strike -> warn, not paused
    const warnPool = createStubDbPool((sql) => {
      if (sql.includes('FROM collab_events')) return { rows: [{ cleared_at: null }] };
      if (sql.includes('FROM posts')) {
        return { rows: [{ id: 'p-1', status: 'muted', updated_at: new Date() }] };
      }
      return { rows: [] };
    });
    const warnRes = await checkStrikeGovernor(warnPool, 'tiktok');
    assert.equal(warnRes.status, 'warn');
    assert.equal(warnRes.warning, true);
    assert.equal(warnRes.paused, false);
    assert.equal(warnRes.strikeCount, 1);

    // 2 strikes -> paused ("Hold: strike review") even if Official Sound IS live
    const pausedPool = createStubDbPool((sql) => {
      if (sql.includes('FROM generations') && !sql.includes('FROM clip_elements ce')) {
        return {
          rows: [
            {
              id: 'gen-strike',
              gear: 1,
              commercial_track: 'research_only',
              publish_gate_status: 'pending',
              project_uri: null,
              stems_export_uri: null,
            },
          ],
        };
      }
      if (sql.includes('FROM collab_events')) return { rows: [{ cleared_at: null }] };
      if (sql.includes('FROM posts')) {
        return {
          rows: [
            { id: 'p-1', status: 'removed', updated_at: new Date() },
            { id: 'p-2', status: 'muted', updated_at: new Date() },
          ],
        };
      }
      if (sql.includes('FROM clip_elements')) {
        return {
          rows: [
            {
              owned_element_version_id: 'oev-1',
              official_sound_id: 'os-1',
              sound_title: 'Live Sound',
              sound_status: 'live_on_tiktok',
              tiktok_sound_url: 'https://www.tiktok.com/music/Live-Sound-999',
            },
          ],
        };
      }
      return { rows: [] };
    });

    const gate = await evaluatePublishGate(pausedPool, 'gen-strike');
    assert.equal(gate.strikeGovernor.paused, true);
    assert.equal(gate.status, 'held');
    assert.equal(gate.deliverClipMp4, false);
    assert.match(gate.holdReason ?? '', /Hold: strike review/);
  });

  it('matches rightsholder denylist case-insensitively with word boundaries', async () => {
    const pool = createStubDbPool((sql) => {
      if (sql.includes('FROM rules')) {
        return {
          rows: [{ payload: { artists: ['Drake', 'Taylor Swift'], labels: ['UMG'] } }],
        };
      }
      return { rows: [] };
    });

    const hitArtist = await isRightsholderDenylisted(pool, 'Drake feat. 21 Savage', 'OVO');
    assert.equal(hitArtist.denylisted, true);
    assert.equal(hitArtist.matchedBy, 'artist');

    const hitLabel = await isRightsholderDenylisted(pool, 'Indie Artist', 'Universal / UMG');
    assert.equal(hitLabel.denylisted, true);
    assert.equal(hitLabel.matchedBy, 'label');

    // No substring false positive ("Mandrake" != "Drake")
    const miss = await isRightsholderDenylisted(pool, 'Mandrake Bass', 'Independent');
    assert.equal(miss.denylisted, false);
  });
});

// ============================================================================
// 2. FFmpeg Filtergraph Security, B-roll Clamping & WhisperX Kinetic Captions
// ============================================================================

describe('FFmpeg Filtergraph Security & WhisperX Kinetic Captions (§9.3)', () => {
  it('clamps b-roll seek to [0, max(0, brollDurationMs - audioDurationMs)] — never negative', () => {
    // action_ms < drop_start_ms must clamp to 0, NEVER negative
    assert.equal(clampBrollSeekMs(2_000, 12_000, 45_000, 30_000), 0);
    // Normal alignment: action at 20s, drop at 10s -> seek 10s
    assert.equal(clampBrollSeekMs(20_000, 10_000, 45_000, 30_000), 10_000);
    // Too late: action at 42s, drop at 10s -> raw 32s, clamped to 45s - 30s = 15s
    assert.equal(clampBrollSeekMs(42_000, 10_000, 45_000, 30_000), 15_000);
    // B-roll shorter than audio -> clamped to 0
    assert.equal(clampBrollSeekMs(5_000, 1_000, 10_000, 30_000), 0);
    // Null action_ms -> 0
    assert.equal(clampBrollSeekMs(null, 8_000, 40_000, 20_000), 0);
  });

  it('builds safe drawtext=textfile=...:expansion=none filtergraph with zero inline text, pinned font, b-roll jitter & libass', () => {
    const built = buildVideoPrepFiltergraph({
      mode: 'broll',
      videoInputPath: '/tmp/broll.mp4',
      audioInputPath: '/tmp/club.wav',
      hookTextFilePath: '/tmp/hook.txt',
      assSubtitlePath: '/tmp/captions.ass',
      actionMs: 2_000,
      dropStartMs: 11_000,
      brollDurationMs: 45_000,
      audioDurationMs: 28_000,
      variationSeed: 'gen-seed-1',
      variationOverride: { mirror: true },
      fullOutputPath: '/tmp/clip.mp4',
      previewOutputPath: '/tmp/clip_preview.mp4',
    });

    // Never negative seek
    assert.equal(built.brollSeekMs, 0);
    assert.equal(built.fullArgs.includes('-ss'), false);

    // Safe textfile + expansion=none + pinned DejaVuSans-Bold font; ZERO inline text=
    assert.match(built.filterComplex, /drawtext=fontfile=.*DejaVuSans-Bold\.ttf:textfile=\/tmp\/hook\.txt:expansion=none/);
    assert.equal(/\btext=/.test(built.filterComplex), false, 'Must NEVER use inline drawtext=text=');

    // Subtle crop/mirror/grade jitter + libass .ass overlay
    assert.match(built.filterComplex, /crop=1080:1920:/);
    assert.match(built.filterComplex, /hflip/);
    assert.match(built.filterComplex, /eq=contrast=/);
    assert.match(built.filterComplex, /ass=\/tmp\/captions\.ass/);

    // Full 1080p vs compact 720p preview args
    assert.equal(built.fullArgs.includes('18'), true);
    assert.equal(built.fullArgs.includes('256k'), true);
    assert.equal(built.previewArgs.includes('26'), true);
    assert.equal(built.previewArgs.includes('1600k'), true);
    assert.match(built.previewArgs.join(' '), /scale=720:1280/);
  });

  it('falls back to branded still + showwaves when no b-roll is available', () => {
    const built = buildVideoPrepFiltergraph({
      mode: 'still_waveform',
      audioInputPath: '/tmp/club.wav',
      hookTextFilePath: '/tmp/hook.txt',
      audioDurationMs: 30_000,
      fullOutputPath: '/tmp/clip.mp4',
      previewOutputPath: '/tmp/clip_preview.mp4',
    });

    assert.equal(built.mode, 'still_waveform');
    assert.match(built.filterComplex, /showwaves=s=840x260/);
    assert.equal(built.fullArgs.includes('pod/assets/still.png'), true);
    assert.match(built.filterComplex, /expansion=none/);
  });

  it('generates valid .ass kinetic word-highlight subtitles and strips ASS injection characters', () => {
    const ass = generateAssSubtitles(
      [
        { word: 'wait', start_ms: 1000, end_ms: 1400 },
        { word: 'for', start_ms: 1400, end_ms: 1700 },
        { word: 'the{\\pos(0,0)}', start_ms: 1700, end_ms: 2100 },
        { word: 'DROP!', start_ms: 10_000, end_ms: 10_800 },
      ],
      10_000,
      '90,300,840,1000',
    );

    assert.match(ass, /^\[Script Info\]/);
    assert.match(ass, /PlayResX: 1080/);
    assert.match(ass, /PlayResY: 1920/);
    assert.match(ass, /\[V4\+ Styles\]/);
    assert.match(ass, /Style: Kinetic,DejaVu Sans/);
    assert.match(ass, /Style: DropKinetic,DejaVu Sans/);
    assert.match(ass, /\[Events\]/);
    assert.match(ass, /Dialogue: 0,0:00:01\.00,0:00:01\.40,Kinetic,,0,0,0,,\{\\c&H0000F0FF&\\fscx110\\fscy110\}WAIT\{\\r\} FOR THEPOS\(0,0\)/);
    assert.match(ass, /Dialogue: 0,0:00:10\.00,0:00:10\.80,DropKinetic,,0,0,0,,\{\\c&H0000D4FF&\\fscx110\\fscy110\}DROP!\{\\r\}/);
    // Injected \pos tag was neutralized
    assert.equal(ass.includes('\\pos('), false);
  });

  it('video_prep selects LRU b-roll, encodes 1080p+720p, and withholds Slack file upload on HOLD while preserving Gear 2 finishing links', async () => {
    const mediaStore = new MemoryMediaStore();
    await mediaStore.put('r2://wfdj-media/generations/gen-vp-1/club.wav', Buffer.from('WAVDATA'));
    await mediaStore.put('r2://wfdj-media/broll/clip-lru.mp4', Buffer.from('BROLLDATA'));

    const { client: slack, calls: slackCalls } = createMockSlack();
    const ffmpegCalls: FfmpegEncodeInput[] = [];
    let brollStampedId: string | null = null;
    let updatedGateStatus: string | null = null;

    const pool = createStubDbPool((sql, values) => {
      if (sql.includes('SELECT id, gear, commercial_track, master_club_uri')) {
        return {
          rows: [
            {
              id: 'gen-vp-1',
              gear: 2,
              commercial_track: 'commercial_clear',
              master_club_uri: 'r2://wfdj-media/generations/gen-vp-1/club.wav',
              master_stream_uri: null,
              project_uri: 'r2://wfdj-media/generations/gen-vp-1/project.rpp',
              stems_export_uri: 'r2://wfdj-media/generations/gen-vp-1/stems.zip',
              video_uri: null,
              duration_ms: 28_000,
              drop_start_ms: 10_000,
              hook_text: "DROP IT %{localtime} $(whoami)",
              caption_text: 'Bass house drop #basshouse',
              bpm: 126,
              camelot: '8A',
              qa_report: { passed: true, master: { club: { lufs_i: -7.5, true_peak_dbtp: -1.1 } } },
              publish_gate_status: 'pending',
              slack_channel_id: null,
              slack_message_ts: null,
              parent_song_id: null,
              prompt: 'rap bass house',
            },
          ],
        };
      }
      if (sql.includes('SELECT id, gear, commercial_track, publish_gate_status')) {
        return {
          rows: [
            {
              id: 'gen-vp-1',
              gear: 2,
              commercial_track: 'commercial_clear',
              publish_gate_status: 'pending',
              project_uri: 'r2://wfdj-media/generations/gen-vp-1/project.rpp',
              stems_export_uri: 'r2://wfdj-media/generations/gen-vp-1/stems.zip',
            },
          ],
        };
      }
      if (sql.includes('FROM media_objects') && sql.includes("kind = 'broll'")) {
        return {
          rows: [
            {
              id: 'broll-lru-1',
              uri: 'r2://wfdj-media/broll/clip-lru.mp4',
              metadata: { duration_ms: 40_000, action_ms: 18_000 },
            },
          ],
        };
      }
      if (sql.includes('UPDATE media_objects SET last_used_at')) {
        brollStampedId = String(values?.[0] ?? '');
        return { rows: [] };
      }
      if (sql.includes('FROM collab_events')) return { rows: [{ cleared_at: null }] };
      if (sql.includes('FROM posts')) return { rows: [] };
      if (sql.includes('FROM clip_elements') && sql.includes('official_sounds')) {
        return {
          rows: [
            {
              owned_element_version_id: 'oev-1',
              official_sound_id: 'os-1',
              sound_title: 'Unlive Hook',
              sound_status: 'submitted_to_distro',
              tiktok_sound_url: null,
            },
          ],
        };
      }
      if (sql.includes('UPDATE generations') && sql.includes('video_uri')) {
        updatedGateStatus = String(values?.[2] ?? '');
        return { rows: [] };
      }
      return { rows: [] };
    });

    const handlers = createPackagingHandlers({
      pool,
      mediaStore,
      gemini: new StubGeminiClient(),
      tiktok: new StubTikTokDisplayClient(),
      slack,
      cfg: STUB_CFG,
      logger: SILENT_LOGGER,
      ffmpegRunner: async (input) => {
        ffmpegCalls.push(input);
        const { writeFile } = await import('node:fs/promises');
        await writeFile(input.outputPath, Buffer.from(`MP4_${input.variant}`));
      },
    });

    const res = (await handlers.video_prep(
      makeJobContext('video_prep', { generation_id: 'gen-vp-1' }, pool),
    )) as Record<string, unknown>;

    assert.equal(brollStampedId, 'broll-lru-1');
    assert.equal(ffmpegCalls.length, 2);
    // Untrusted hook_text with %{localtime} and $(whoami) NEVER appears in FFmpeg args!
    for (const call of ffmpegCalls) {
      const joined = call.args.join(' ');
      assert.equal(joined.includes('%{localtime}'), false);
      assert.equal(joined.includes('$(whoami)'), false);
      assert.match(joined, /textfile=.*hook\.txt:expansion=none/);
    }
    assert.equal(updatedGateStatus, 'held');
    assert.equal(res.publish_gate_status, 'held');
    // ZERO Slack preview file uploaded while held
    assert.equal(
      slackCalls.filter((c) => c.kind === 'getUploadURLExternal').length,
      0,
    );
    // Gear 2 finishing assets ARE included in delivered_links, while clipMp4/clubWav are NOT
    assert.deepEqual(res.delivered_links, ['stemsZipUrl', 'projectRppUrl']);
  });

  it('deliver_generation uploads compact 720p preview via external Slack flow and mints signed R2 links on curator override', async () => {
    const mediaStore = new MemoryMediaStore();
    await mediaStore.put('r2://wfdj-media/generations/gen-del-1/clip.mp4', Buffer.from('FULL_1080P'));
    await mediaStore.put(
      'r2://wfdj-media/generations/gen-del-1/clip_preview.mp4',
      Buffer.from('COMPACT_720P'),
    );

    const { client: slack, calls: slackCalls } = createMockSlack();
    let loggedOverrideDecision = false;
    let hasTypedAudit = true;

    const pool = createStubDbPool((sql) => {
      if (sql.includes('FROM decision_log')) return {rows:hasTypedAudit ? [{id:'typed-audit'}] : []};
      if (sql.includes('SELECT id, gear, commercial_track, master_club_uri')) {
        return {
          rows: [
            {
              id: 'gen-del-1',
              gear: 1,
              commercial_track: 'research_only',
              master_club_uri: 'r2://wfdj-media/generations/gen-del-1/club.wav',
              master_stream_uri: null,
              project_uri: null,
              stems_export_uri: null,
              video_uri: 'r2://wfdj-media/generations/gen-del-1/clip.mp4',
              duration_ms: 28_000,
              drop_start_ms: 10_000,
              hook_text: 'BASS DROP',
              caption_text: 'Drop test',
              bpm: 140,
              camelot: '6A',
              qa_report: null,
              publish_gate_status: 'held',
              slack_channel_id: STUB_CFG.SLACK_CHANNEL_GEN,
              slack_message_ts: '1700000000.000100',
              parent_song_id: null,
              prompt: null,
            },
          ],
        };
      }
      if (sql.includes('SELECT id, gear, commercial_track, publish_gate_status')) {
        return {
          rows: [
            {
              id: 'gen-del-1',
              gear: 1,
              commercial_track: 'research_only',
              publish_gate_status: 'held',
              project_uri: null,
              stems_export_uri: null,
            },
          ],
        };
      }
      if (sql.includes('FROM collab_events')) return { rows: [{ cleared_at: null }] };
      if (sql.includes('FROM posts')) return { rows: [] };
      if (sql.includes('FROM clip_elements') && sql.includes('official_sounds')) {
        return {
          rows: [
            {
              owned_element_version_id: 'oev-1',
              official_sound_id: 'os-1',
              sound_title: 'Still Pending',
              sound_status: 'submitted_to_distro',
              tiktok_sound_url: null,
            },
          ],
        };
      }
      if (sql.includes('INSERT INTO decision_log')) {
        loggedOverrideDecision = true;
        return { rows: [] };
      }
      return { rows: [] };
    });

    const handlers = createPackagingHandlers({
      pool,
      mediaStore,
      gemini: new StubGeminiClient(),
      tiktok: new StubTikTokDisplayClient(),
      slack,
      cfg: STUB_CFG,
      logger: SILENT_LOGGER,
    });

    const overrideCtx = makeJobContext('deliver_generation', {
      generation_id: 'gen-del-1', trigger: 'curator_override',
      override_reason: 'Need clip tonight for DFW promo', actor_id: STUB_CFG.SLACK_USER_BRYSON,
    }, pool);
    await assert.rejects(() => handlers.deliver_generation(overrideCtx), /Authenticated typed curator override required/);
    overrideCtx.job.actor_type = 'curator';
    overrideCtx.job.actor_id = STUB_CFG.SLACK_USER_BRYSON;
    hasTypedAudit = false;
    await assert.rejects(() => handlers.deliver_generation(overrideCtx), /Authenticated typed curator override required/);
    hasTypedAudit = true;
    const res = (await handlers.deliver_generation(overrideCtx)) as { publish_gate_status: string; slack_preview_file_id: string | null; links: Record<string, string> };

    assert.equal(res.publish_gate_status, 'overridden');
    assert.equal(loggedOverrideDecision, true);
    assert.ok(res.slack_preview_file_id);
    assert.ok(res.links.clipMp4Url?.includes('X-Amz-Signature='));
    assert.ok(res.links.clubWavUrl?.includes('X-Amz-Signature='));
    assert.equal(
      slackCalls.filter((c) => c.kind === 'getUploadURLExternal').length,
      1,
    );
    assert.equal(
      slackCalls.filter((c) => c.kind === 'completeUploadExternal').length,
      1,
    );
  });
});

// ============================================================================
// 3. Screenshot OCR Validation & `ocr_stats` Handler (§9.4)
// ============================================================================

describe('Screenshot OCR Validation & Sound Reminders (§9.4)', () => {
  it('accepts TikTok 12.4K display rounding (within 5%) and 2% unlike/unsave downward drift', () => {
    assert.equal(parseAbbreviatedCount('12.4K'), 12_400);
    assert.equal(parseAbbreviatedCount('1.2M'), 1_200_000);

    const ocr: OcrStatsResult = {
      views: 12_400, // 12.4K vs prev 12,450 -> 0.4% rounding
      likes: 980, // 2% unlike drift vs prev 1,000
      comments: 40,
      shares: 150,
      saves: 490, // 2% unsave drift vs prev 500
      sound_videos: null,
      captured_at_text: 'now',
      confidence: 0.94,
    };

    const res = validateOcrResult(
      ocr,
      { views: 12_450, likes: 1_000, comments: 40, shares: 150, saves: 500 },
      { views: 12_500 },
    );

    assert.equal(res.ok, true);
    assert.equal(res.requiresManualEntry, false);
    assert.equal(res.reasons.length, 0);
  });

  it('rejects OCR with confidence < 0.80', () => {
    const res = validateOcrResult({
      views: 15_000,
      likes: 1_000,
      comments: 20,
      shares: 80,
      saves: 210,
      sound_videos: null,
      captured_at_text: null,
      confidence: 0.72,
    });

    assert.equal(res.ok, false);
    assert.equal(res.requiresManualEntry, true);
    assert.match(res.reasons[0] ?? '', /confidence/i);
  });

  it('rejects OCR when views diverge > 25% from latest Display API snapshot', () => {
    const res = validateOcrResult(
      {
        views: 15_000,
        likes: 1_000,
        comments: 30,
        shares: 100,
        saves: 250,
        sound_videos: null,
        captured_at_text: null,
        confidence: 0.95,
      },
      { views: 10_000 },
      { views: 10_000 }, // 50% divergence > 25%
    );

    assert.equal(res.ok, false);
    assert.equal(res.requiresManualEntry, true);
    assert.match(res.reasons[0] ?? '', /diverges 50\.0%/);
  });

  it('rejects OCR when non-view drop exceeds 5% downward drift', () => {
    const res = validateOcrResult(
      {
        views: 12_400,
        likes: 900, // 10% drop > 5%
        comments: 40,
        shares: 150,
        saves: 495,
        sound_videos: null,
        captured_at_text: null,
        confidence: 0.92,
      },
      { views: 12_400, likes: 1_000, saves: 500 },
    );

    assert.equal(res.ok, false);
    assert.match(res.reasons[0] ?? '', /OCR likes/);
  });

  it('ocr_stats stores evidence in R2, inserts valid snapshot, and chains score_posts; rejects bad OCR without inserting', async () => {
    const mediaStore = new MemoryMediaStore();
    const { client: slack, calls: slackCalls } = createMockSlack();
    let insertedSnapshots = 0;
    let chainedScoreJobs = 0;

    const pool = createStubDbPool((sql) => {
      if (sql.includes('INSERT INTO post_stat_snapshots')) {
        insertedSnapshots += 1;
        return { rows: [{ id: 'snap-1' }] };
      }
      if (sql.includes('INSERT INTO jobs')) {
        chainedScoreJobs += 1;
        return { rows: [{ id: 'job-score-1' }] };
      }
      return { rows: [] };
    });

    const handlers = createPackagingHandlers({
      pool,
      mediaStore,
      gemini: new StubGeminiClient(),
      tiktok: new StubTikTokDisplayClient(),
      slack,
      cfg: STUB_CFG,
      logger: SILENT_LOGGER,
    });

    const okRes = (await handlers.ocr_stats(
      makeJobContext(
        'ocr_stats',
        {
          scope: 'post',
          post_id: '22222222-2222-4222-8222-222222222222',
          slack_file_id: 'F_OCR_1',
          slack_url_private: 'https://files.slack.stub/ocr1.png',
        },
        pool,
      ),
    )) as { accepted: boolean; evidence_uri: string };

    assert.equal(okRes.accepted, true);
    assert.equal(insertedSnapshots, 1);
    assert.equal(chainedScoreJobs, 1);
    assert.equal((await mediaStore.head(okRes.evidence_uri)).exists, true);
    assert.ok(slackCalls.some((c) => c.kind === 'postMessage' && String(c.args.text).includes('OCR saved')));

    // Rejected low-confidence OCR must NOT insert a snapshot or chain score_posts
    const lowConfGemini = new StubGeminiClient();
    lowConfGemini.ocrStatsScreenshot = async () => ({
      views: 12_000,
      likes: 500,
      comments: 10,
      shares: 40,
      saves: 80,
      sound_videos: null,
      captured_at_text: 'blurry',
      confidence: 0.62,
    });
    const rejectHandlers = createPackagingHandlers({
      pool,
      mediaStore,
      gemini: lowConfGemini,
      tiktok: new StubTikTokDisplayClient(),
      slack,
      cfg: STUB_CFG,
      logger: SILENT_LOGGER,
    });
    const badRes = (await rejectHandlers.ocr_stats(
      makeJobContext(
        'ocr_stats',
        {
          scope: 'post',
          post_id: '22222222-2222-4222-8222-222222222222',
          slack_file_id: 'F_OCR_BAD',
          slack_url_private: 'https://files.slack.stub/ocr-bad.png',
        },
        pool,
      ),
    )) as { accepted: boolean; reasons: string[] };

    assert.equal(badRes.accepted, false);
    assert.equal(insertedSnapshots, 1, 'Rejected OCR must NOT insert a snapshot');
    assert.equal(chainedScoreJobs, 1, 'Rejected OCR must NOT chain score_posts');
    assert.ok(slackCalls.some((c) => c.kind === 'postMessage' && String(c.args.text).includes('OCR rejected')));
  });

  it('buildSoundScreenshotReminder fires on Tuesday & Friday (America/Chicago) and stays silent on Wednesday', () => {
    const activeSounds = [
      {
        id: 'os-1',
        title: 'Bass Hook V1',
        tiktokSoundUrl: 'https://www.tiktok.com/music/Bass-Hook-V1-111',
        lastFanVideos: 42,
      },
    ];

    // 2026-12-01 15:00 UTC = Tuesday 09:00 America/Chicago
    const tue = buildSoundScreenshotReminder(activeSounds, new Date('2026-12-01T15:00:00Z'));
    assert.equal(tue.shouldSend, true);
    assert.equal(tue.weekdayName, 'Tue');

    // 2026-12-04 15:00 UTC = Friday 09:00 America/Chicago
    const fri = buildSoundScreenshotReminder(activeSounds, new Date('2026-12-04T15:00:00Z'));
    assert.equal(fri.shouldSend, true);
    assert.equal(fri.weekdayName, 'Fri');

    // 2026-12-02 15:00 UTC = Wednesday 09:00 America/Chicago
    const wed = buildSoundScreenshotReminder(activeSounds, new Date('2026-12-02T15:00:00Z'));
    assert.equal(wed.shouldSend, false);
    assert.equal(wed.weekdayName, 'Wed');
  });
});

// ============================================================================
// 4. `sound_status_check` (Alert-Only HEAD, 10d Lag, G2-4 < 3 Buffer)
// ============================================================================

describe('sound_status_check (§9.1, G2-4)', () => {
  it('enforces alert-only HEAD on 2 consecutive 404s (NEVER auto-mutates status), sends 10d lag reminder, and opens work_item when live < 3', async () => {
    const { client: slack, calls: slackCalls } = createMockSlack();
    const executedSql: string[] = [];
    let workItemInserted = false;

    const pool = createStubDbPool((sql) => {
      executedSql.push(sql);
      if (sql.includes("status = 'submitted_to_distro'")) {
        return {
          rows: [
            {
              id: 'os-lag-1',
              title: 'Delayed Sound',
              distributor: 'distrokid',
              submitted_at: new Date('2026-11-15T12:00:00Z'),
            },
          ],
        };
      }
      if (sql.includes("status = 'live_on_tiktok'")) {
        return {
          rows: [
            {
              id: 'os-404-1',
              title: 'Missing Sound',
              tiktok_sound_url: 'https://www.tiktok.com/music/Missing-404',
              metadata: { consecutive_404_count: 1 }, // 2nd consecutive 404 today!
            },
            {
              id: 'os-403-1',
              title: 'BotBlocked Sound',
              tiktok_sound_url: 'https://www.tiktok.com/music/BotBlocked-403',
              metadata: { consecutive_404_count: 1 }, // 403 should reset, NOT alert
            },
          ],
        };
      }
      if (sql.includes('INSERT INTO work_items')) {
        workItemInserted = true;
        return { rows: [{ id: 'wi-1' }] };
      }
      if (sql.includes('INSERT INTO ops_incidents')) {
        return { rows: [{ id: 'inc-1' }] };
      }
      return { rows: [] };
    });

    const headFetch = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('Missing-404')) {
        return new Response(null, { status: 404 });
      }
      return new Response(null, { status: 403 });
    }) as typeof fetch;

    const handlers = createPackagingHandlers({
      pool,
      mediaStore: new MemoryMediaStore(),
      gemini: new StubGeminiClient(),
      tiktok: new StubTikTokDisplayClient(),
      slack,
      cfg: STUB_CFG,
      logger: SILENT_LOGGER,
      headFetchImpl: headFetch,
      now: () => new Date('2026-12-02T15:00:00Z'), // Wed
    });

    const res = (await handlers.sound_status_check(
      makeJobContext('sound_status_check', {}, pool),
    )) as {
      lag_reminders: number;
      live_sound_count: number;
      buffer_low: boolean;
      buffer_work_item_created: boolean;
      head_404_alerts: string[];
    };

    assert.equal(res.lag_reminders, 1);
    assert.equal(res.live_sound_count, 2);
    assert.equal(res.buffer_low, true);
    assert.equal(res.buffer_work_item_created, true);
    assert.equal(workItemInserted, true);
    assert.deepEqual(res.head_404_alerts, ['os-404-1']);

    // CRITICAL INVARIANT: NEVER auto-mutates `official_sounds.status` to `taken_down`
    const mutatedStatus = executedSql.some(
      (s) => s.includes('UPDATE official_sounds') && s.includes('taken_down'),
    );
    assert.equal(mutatedStatus, false, 'HEAD check must NEVER auto-mutate official_sounds.status');

    // Ops alert sent for 2nd consecutive 404, Brain alerts sent for lag & G2-4 buffer
    assert.ok(
      slackCalls.some(
        (c) =>
          c.kind === 'postMessage' &&
          c.args.channel === STUB_CFG.SLACK_CHANNEL_OPS &&
          String(c.args.text).includes('NOT auto-mutated'),
      ),
    );
    assert.ok(
      slackCalls.some(
        (c) =>
          c.kind === 'postMessage' &&
          c.args.channel === STUB_CFG.SLACK_CHANNEL_BRAIN &&
          String(c.args.text).includes('G2-4 Official Sound buffer LOW'),
      ),
    );
  });
});

// ============================================================================
// 5. TikTok Display API OAuth Refresh & `stats_pull` Reconcile (§9.3, §9.4)
// ============================================================================

describe('TikTok Display API & stats_pull Reconcile (§9.3, §9.4)', () => {
  it('reads dynamic expires_in & refresh_expires_in on OAuth refresh and persists encrypted tokens in oauth_tokens', async () => {
    const nowDate = new Date('2026-12-01T12:00:00Z');
    const initialAccessEnc = encryptToken('old_access', 'tiktok', STUB_CFG.WFDJ_TOKEN_ENC_KEY);
    const initialRefreshEnc = encryptToken('old_refresh', 'tiktok', STUB_CFG.WFDJ_TOKEN_ENC_KEY);

    let persistedAccessExpiresAt: string | null = null;
    let persistedRefreshExpiresAt: string | null = null;

    const pool = createStubDbPool((sql, values) => {
      if (sql.includes('SELECT provider, access_token_enc')) {
        return {
          rows: [
            {
              provider: 'tiktok',
              access_token_enc: initialAccessEnc,
              refresh_token_enc: initialRefreshEnc,
              access_expires_at: new Date('2026-12-01T12:01:00Z'), // expires in 60s (< 300s minValidSec)
              refresh_expires_at: new Date('2027-06-01T00:00:00Z'),
              scopes: 'user.info.basic,user.info.stats,video.list',
              account_ref: 'open_123',
              last_refresh_at: null,
              last_error: null,
              updated_at: nowDate,
            },
          ],
        };
      }
      if (sql.includes('SELECT access_token_enc, refresh_token_enc')) {
        return { rows: [{access_token_enc: initialAccessEnc, refresh_token_enc: initialRefreshEnc}] };
      }
      if (sql.includes('UPDATE oauth_tokens SET access_token_enc')) {
        persistedAccessExpiresAt = (values?.[5] as Date).toISOString();
        persistedRefreshExpiresAt = (values?.[6] as Date).toISOString();
        return { rows: [{ provider: 'tiktok' }] };
      }
      return { rows: [] };
    });

    // Test real HttpTikTokDisplayClient parsing dynamic TTLs from mock fetch
    const httpClient = new HttpTikTokDisplayClient({
      clientKey: 'ck_test',
      clientSecret: 'cs_test',
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({
            open_id: 'open_123',
            scope: 'user.info.basic,user.info.stats,video.list',
            access_token: 'new_access_xyz',
            expires_in: 43_200, // dynamic 12h
            refresh_token: 'new_refresh_xyz',
            refresh_expires_in: 15_552_000, // dynamic 180d
            token_type: 'Bearer',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )) as typeof fetch,
    });

    const result = await getValidTikTokAccessToken({
      client: pool,
      tiktok: httpClient,
      encKeyB64: STUB_CFG.WFDJ_TOKEN_ENC_KEY,
      now: () => nowDate,
    });

    assert.equal(result.refreshed, true);
    assert.equal(result.accessToken, 'new_access_xyz');
    assert.equal(
      persistedAccessExpiresAt,
      new Date(nowDate.getTime() + 43_200 * 1000).toISOString(),
    );
    assert.equal(
      persistedRefreshExpiresAt,
      new Date(nowDate.getTime() + 15_552_000 * 1000).toISOString(),
    );
  });

  it('stats_pull nightly reconcile logs Display API snapshots, asks "Which generation is this?" for untracked videos, alerts #wfdj-ops at 2 missing nights without auto-mutating status, and chains score_posts', async () => {
    const nowDate = new Date('2026-12-02T08:30:00Z');
    const accessEnc = encryptToken('valid_tt_access', 'tiktok', STUB_CFG.WFDJ_TOKEN_ENC_KEY);
    const { client: slack, calls: slackCalls } = createMockSlack();

    const tiktok = new StubTikTokDisplayClient();
    tiktok.seedVideos([
      {
        id: '7001',
        title: 'Tracked Bass Clip',
        videoDescription: 'Tracked',
        createTimeSec: 1700000000,
        durationSec: 28,
        shareUrl: 'https://www.tiktok.com/@wfdj/video/7001',
        viewCount: 18_500,
        likeCount: 1_420,
        commentCount: 55,
        shareCount: 310,
      },
      {
        id: '7999',
        title: 'Forgotten Mark Posted Clip',
        videoDescription: 'Untracked video',
        createTimeSec: 1700001000,
        durationSec: 30,
        shareUrl: 'https://www.tiktok.com/@wfdj/video/7999',
        viewCount: 4_200,
        likeCount: 310,
        commentCount: 14,
        shareCount: 45,
      },
    ]);

    const executedSql: string[] = [];
    const chainedScorePayloads: Record<string, unknown>[] = [];

    const pool = createStubDbPool((sql, values) => {
      executedSql.push(sql);
      if (sql.includes('SELECT provider, access_token_enc')) {
        return {
          rows: [
            {
              provider: 'tiktok',
              access_token_enc: accessEnc,
              refresh_token_enc: null,
              access_expires_at: new Date('2026-12-03T08:30:00Z'),
              refresh_expires_at: null,
              scopes: 'user.info.basic,user.info.stats,video.list',
              account_ref: 'open_1',
              last_refresh_at: null,
              last_error: null,
              updated_at: nowDate,
            },
          ],
        };
      }
      if (sql.includes('FROM posts') && sql.includes("platform = 'tiktok'")) {
        return {
          rows: [
            {
              id: 'post-tracked-1',
              external_id: '7001',
              url: 'https://www.tiktok.com/@wfdj/video/7001',
              published_at: new Date('2026-11-30T08:30:00Z'),
              status: 'posted',
              metadata: {},
            },
            {
              id: 'post-missing-2',
              external_id: '7002',
              url: 'https://www.tiktok.com/@wfdj/video/7002',
              published_at: new Date('2026-11-28T08:30:00Z'),
              status: 'posted',
              metadata: { consecutive_missing_nights: 1 }, // Missing 2nd consecutive night!
            },
          ],
        };
      }
      if (sql.includes('FROM generations') && !sql.includes('FROM clip_elements ce')) {
        return { rows: [{ id: 'gen-recent-1', hook_text: 'Dubstep Drop' }] };
      }
      if (sql.includes('INSERT INTO ops_incidents')) {
        return { rows: [{ id: 'inc-miss-1' }] };
      }
      if (sql.includes('INSERT INTO jobs')) {
        chainedScorePayloads.push(JSON.parse(String(values?.[2] ?? '{}')) as Record<string, unknown>);
        return { rows: [{ id: 'job-score-nightly' }] };
      }
      return { rows: [] };
    });

    const handlers = createPackagingHandlers({
      pool,
      mediaStore: new MemoryMediaStore(),
      gemini: new StubGeminiClient(),
      tiktok,
      slack,
      cfg: STUB_CFG,
      logger: SILENT_LOGGER,
      now: () => nowDate,
    });

    const res = (await handlers.stats_pull(
      makeJobContext('stats_pull', { mode: 'nightly_reconcile', chain_nightly: true }, pool),
    )) as {
      snapshots_inserted: number;
      untracked_video_ids: string[];
      missing_two_night_post_ids: string[];
      chained_score_posts_job_id: string;
    };

    assert.equal(res.snapshots_inserted, 1);
    assert.deepEqual(res.untracked_video_ids, ['7999']);
    assert.deepEqual(res.missing_two_night_post_ids, ['post-missing-2']);
    assert.equal(res.chained_score_posts_job_id, 'job-score-nightly');
    assert.equal(chainedScorePayloads[0]?.chain_nightly_rollup, true);

    // Must NOT auto-mutate `posts.status` to `removed`
    const mutatedPostStatus = executedSql.some(
      (s) => s.includes('UPDATE posts') && s.includes("status = 'removed'"),
    );
    assert.equal(mutatedPostStatus, false);

    // Untracked video prompted in #wfdj-stats
    assert.ok(
      slackCalls.some(
        (c) =>
          c.kind === 'postMessage' &&
          c.args.channel === STUB_CFG.SLACK_CHANNEL_STATS &&
          String(c.args.text).includes('Which generation is this?') &&
          String(c.args.text).includes('7999'),
      ),
    );

    // 2-night missing video confirmation alert sent to #wfdj-ops
    assert.ok(
      slackCalls.some(
        (c) =>
          c.kind === 'postMessage' &&
          c.args.channel === STUB_CFG.SLACK_CHANNEL_OPS &&
          String(c.args.text).includes('2 consecutive nights') &&
          String(c.args.text).includes('removed') &&
          String(c.args.text).includes('deleted'),
      ),
    );
  });
});

it('disabled TikTok nightly run chains OCR scoring and rollup without synthetic snapshots', async () => {
  const writes: string[] = [];
  const pool = createStubDbPool((sql, values) => {
    writes.push(sql);
    if (sql.includes('INSERT INTO jobs')) {
      const payload = JSON.parse(String(values?.[2]));
      assert.equal(payload.chain_nightly_rollup, true);
      return { rows: [{ id: 'score-job' }] };
    }
    return { rows: [] };
  });
  const handlers = createPackagingHandlers({pool, mediaStore: new MemoryMediaStore(), gemini: new StubGeminiClient(),
    tiktok: new StubTikTokDisplayClient(), tiktokDisabled: true, slack: createMockSlack().client, cfg: STUB_CFG, logger: SILENT_LOGGER});
  const result = await handlers.stats_pull(makeJobContext('stats_pull', { mode: 'nightly_reconcile', chain_nightly: true }, pool)) as {ocr_only: boolean};
  assert.equal(result.ocr_only, true);
  assert.equal(writes.some(sql => sql.includes('post_stat_snapshots')), false);
});
