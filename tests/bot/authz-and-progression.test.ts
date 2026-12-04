import assert from 'node:assert/strict';
import { dirname, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import type pg from 'pg';

import {
  AUTHZ_MATRIX,
  authorizeAndAudit,
  evaluateAuthz,
  type AuthzAction,
} from '../../src/bot/authz.js';
import {
  AckLatencyRingBuffer,
  CardUpdater,
} from '../../src/bot/card-updater.js';
import {
  handleButtonAction,
  handleModalSubmission,
} from '../../src/bot/actions.js';
import {
  handleSlashCommand,
  parseMakeCommandArgs,
} from '../../src/bot/commands.js';
import { startBot } from '../../src/bot/main.js';
import {
  applyTwoPartnerGrade,
  buildMixSetup,
  parseMomentLines,
  resolveTwoPartnerGenerationStatus,
  resolveTwoPartnerSongStatus,
  rubricSubmissionSchema,
} from '../../src/bot/rubric.js';
import {
  CANONICAL_EMBEDDING_MODEL_CODE,
  runEmbedEntity,
} from '../../src/rag/embed.js';
import {
  splitMarkdownIntoChunks,
  syncPlaybooks,
} from '../../src/rag/sync-playbooks.js';
import {
  MemoryMediaStore,
  createLogger,
  createStubDbPool,
  loadBotConfig,
  type JobRow,
  type ProgressionStatus,
} from '../../src/shared/index.js';
import { StubGeminiClient } from '../../src/worker/clients/gemini.js';
import {
  StubSoundCloudClient,
  resolveAndCanonicalizeTrackUrl,
  validateAndCanonicalizeTrackUrl,
} from '../../src/worker/clients/soundcloud.js';
import {
  createProgressionHandlers,
  validateLosslessProbe,
} from '../../src/worker/handlers/progression.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const REPO_ROOT = resolve(__dirname, '..', '..');

const TEST_CFG = loadBotConfig({ WFDJ_STUB: '1' });
const SILENT_LOGGER = createLogger('test', { stream: () => undefined });

// ---------------------------------------------------------------------------
// 1. Full §3.3 AuthZ Matrix Tests
// ---------------------------------------------------------------------------

describe('§3.3 Slack AuthZ Matrix', () => {
  const curatorOnlyActions: AuthzAction[] = [
    'review:archive',
    'sound:mutate',
    'budget:override',
    'ops:mutate',
    'spend:override',
    'publish:override',
    'lesson:decide',
    'tool_gate:decide',
    'asset:commercial_clear',
  ];

  const validChannelForAction = (action: AuthzAction): string => {
    const rule = AUTHZ_MATRIX[action];
    if (rule.channels === 'any_allowed' || rule.channels === 'modal_or_any_allowed') {
      return TEST_CFG.SLACK_CHANNEL_GEN;
    }
    const first = rule.channels[0]!;
    switch (first) {
      case 'ingest':
        return TEST_CFG.SLACK_CHANNEL_INGEST;
      case 'grades':
        return TEST_CFG.SLACK_CHANNEL_GRADES;
      case 'gen':
        return TEST_CFG.SLACK_CHANNEL_GEN;
      case 'stats':
        return TEST_CFG.SLACK_CHANNEL_STATS;
      case 'ops':
        return TEST_CFG.SLACK_CHANNEL_OPS;
      case 'brain':
        return TEST_CFG.SLACK_CHANNEL_BRAIN;
    }
  };

  it('denies an unknown 3rd Slack user across EVERY action and logs authz_denied (never actor_type=system)', async () => {
    const loggedEvents: Array<{ sql: string; values: unknown[] }> = [];
    const pool = createStubDbPool((sql, values) => {
      if (sql.includes('INSERT INTO collab_events')) {
        loggedEvents.push({ sql, values: values ?? [] });
      }
      return { rows: [] };
    });

    const allActions = Object.keys(AUTHZ_MATRIX) as AuthzAction[];
    for (const action of allActions) {
      const res = await authorizeAndAudit(
        pool,
        {
          teamId: TEST_CFG.SLACK_TEAM_ID,
          userId: 'U_INTRUDER_999',
          channelId: validChannelForAction(action),
          action,
        },
        TEST_CFG,
      );
      assert.equal(res.allowed, false, `Expected 3rd user denied for ${action}`);
      assert.equal(res.reason, 'unknown_user');
      assert.equal(res.actor, null);
    }

    assert.equal(loggedEvents.length, allActions.length);
    for (const ev of loggedEvents) {
      assert.notEqual(ev.values[0], 'system', 'Unknown user must NEVER map to system (F-071)');
      assert.equal(ev.values[0], 'crowd');
      assert.equal(ev.values[1], 'unauthorized:U_INTRUDER_999');
    }
  });

  it('rejects wrong SLACK_TEAM_ID and wrong channel even for Bryson', () => {
    const wrongTeam = evaluateAuthz(
      {
        teamId: 'T_OTHER_WORKSPACE',
        userId: TEST_CFG.SLACK_USER_BRYSON,
        channelId: TEST_CFG.SLACK_CHANNEL_GEN,
        action: 'music:start',
      },
      TEST_CFG,
    );
    assert.equal(wrongTeam.allowed, false);
    assert.equal(wrongTeam.reason, 'wrong_team');

    const wrongChannel = evaluateAuthz(
      {
        teamId: TEST_CFG.SLACK_TEAM_ID,
        userId: TEST_CFG.SLACK_USER_BRYSON,
        channelId: TEST_CFG.SLACK_CHANNEL_OPS,
        action: 'music:make',
      },
      TEST_CFG,
    );
    assert.equal(wrongChannel.allowed, false);
    assert.equal(wrongChannel.reason, 'wrong_channel');
  });

  it('authorizes the master source selector only on the hydration surface', async () => {
    const songId = 'aaaaaaaa-0000-4000-8000-000000000001';
    const updates: unknown[][] = [];
    const pool = createStubDbPool((sql, params = []) => {
      if (sql.includes('UPDATE songs SET master_source')) updates.push(params);
      return { rows: [] };
    });
    const deps = { pool, config: TEST_CFG, logger: SILENT_LOGGER };
    const chooseSource = (channelId: string, userId = TEST_CFG.SLACK_USER_BRYSON) =>
      handleButtonAction({
        actionId: 'hydration_select_master_source',
        value: JSON.stringify({ songId, source: 'own_recording' }),
        teamId: TEST_CFG.SLACK_TEAM_ID,
        userId,
        channelId,
      }, deps);

    assert.equal((await chooseSource(TEST_CFG.SLACK_CHANNEL_INGEST)).ok, true);
    assert.equal((await chooseSource(TEST_CFG.SLACK_CHANNEL_GRADES, TEST_CFG.SLACK_USER_GRAYSON)).ok, true);
    assert.equal((await chooseSource(TEST_CFG.SLACK_CHANNEL_GEN)).ok, false);
    assert.equal((await chooseSource(TEST_CFG.SLACK_CHANNEL_INGEST, 'U_INTRUDER_999')).ok, false);
    assert.deepEqual(updates, [[songId, 'own_recording'], [songId, 'own_recording']]);
  });

  it('uses the authorized curator identity for the actual resume action', async () => {
    let values: unknown[] = [];
    const pool = createStubDbPool((sql, params = []) => {
      if (sql.includes('INSERT INTO jobs')) { values = params; return {rows:[{id:'aaaaaaaa-0000-4000-8000-000000000001'}]}; }
      return {rows: []};
    });
    const result = await handleButtonAction({actionId:'make_override_jev_degraded',
      value: JSON.stringify({planningSessionId:'bbbbbbbb-0000-4000-8000-000000000002', actor_id:'U_SPOOFED'}),
      teamId:TEST_CFG.SLACK_TEAM_ID, userId:TEST_CFG.SLACK_USER_BRYSON, channelId:TEST_CFG.SLACK_CHANNEL_GEN},
      {pool, config:TEST_CFG, logger:SILENT_LOGGER});
    assert.equal(result.ok, true);
    const payload = JSON.parse(String(values[2]));
    assert.equal(payload.overridden_by, TEST_CFG.SLACK_USER_BRYSON);
    assert.equal(values[11], 'curator'); assert.equal(values[12], TEST_CFG.SLACK_USER_BRYSON);
  });

  it('denies Grayson on all curator-only commands and spend-override buttons, allows collaborator surface', async () => {
    const auditLogs: Array<unknown[]> = [];
    const pool = createStubDbPool((sql, values) => {
      if (sql.includes('INSERT INTO collab_events')) {
        auditLogs.push(values ?? []);
      }
      return { rows: [] };
    });

    // Curator-only actions must deny Grayson and allow Bryson
    for (const action of curatorOnlyActions) {
      const channelId = validChannelForAction(action);

      const grayson = await authorizeAndAudit(
        pool,
        {
          teamId: TEST_CFG.SLACK_TEAM_ID,
          userId: TEST_CFG.SLACK_USER_GRAYSON,
          channelId,
          action,
        },
        TEST_CFG,
      );
      assert.equal(grayson.allowed, false, `Expected Grayson denied for ${action}`);
      assert.equal(grayson.reason, 'curator_only');

      const bryson = evaluateAuthz(
        {
          teamId: TEST_CFG.SLACK_TEAM_ID,
          userId: TEST_CFG.SLACK_USER_BRYSON,
          channelId,
          action,
        },
        TEST_CFG,
      );
      assert.equal(bryson.allowed, true, `Expected Bryson allowed for ${action}`);
    }
    assert.equal(auditLogs.length, curatorOnlyActions.length);

    // End-to-end command & button checks for Grayson denial
    const budgetOverrideRes = await handleSlashCommand(
      {
        command: '/budget',
        text: 'override 50 4',
        teamId: TEST_CFG.SLACK_TEAM_ID,
        userId: TEST_CFG.SLACK_USER_GRAYSON,
        channelId: TEST_CFG.SLACK_CHANNEL_OPS,
      },
      { pool, config: TEST_CFG, logger: SILENT_LOGGER },
    );
    assert.equal(budgetOverrideRes.ok, false);
    assert.match(budgetOverrideRes.text, /Not authorized/i);

    const soundAddRes = await handleSlashCommand(
      {
        command: '/sound',
        text: 'add 00000000-0000-0000-0000-000000000001',
        teamId: TEST_CFG.SLACK_TEAM_ID,
        userId: TEST_CFG.SLACK_USER_GRAYSON,
        channelId: TEST_CFG.SLACK_CHANNEL_BRAIN,
      },
      { pool, config: TEST_CFG, logger: SILENT_LOGGER },
    );
    assert.equal(soundAddRes.ok, false);

    const makeAnywayBtn = await handleButtonAction(
      {
        actionId: 'make_override_answerability',
        value: JSON.stringify({ planningSessionId: 'ps-1' }),
        teamId: TEST_CFG.SLACK_TEAM_ID,
        userId: TEST_CFG.SLACK_USER_GRAYSON,
        channelId: TEST_CFG.SLACK_CHANNEL_GEN,
      },
      { pool, config: TEST_CFG, logger: SILENT_LOGGER },
    );
    assert.equal(makeAnywayBtn.ok, false);

    const unrankedBtn = await handleButtonAction(
      {
        actionId: 'make_override_jev_degraded',
        value: JSON.stringify({ planningSessionId: 'ps-1' }),
        teamId: TEST_CFG.SLACK_TEAM_ID,
        userId: TEST_CFG.SLACK_USER_GRAYSON,
        channelId: TEST_CFG.SLACK_CHANNEL_GEN,
      },
      { pool, config: TEST_CFG, logger: SILENT_LOGGER },
    );
    assert.equal(unrankedBtn.ok, false);

    // Grayson IS allowed /sound list, /ops health, /budget show
    const soundListRes = await handleSlashCommand(
      {
        command: '/sound',
        text: 'list',
        teamId: TEST_CFG.SLACK_TEAM_ID,
        userId: TEST_CFG.SLACK_USER_GRAYSON,
        channelId: TEST_CFG.SLACK_CHANNEL_BRAIN,
      },
      { pool, config: TEST_CFG, logger: SILENT_LOGGER },
    );
    assert.equal(soundListRes.ok, true);

    const opsHealthRes = await handleSlashCommand(
      {
        command: '/ops',
        text: 'health',
        teamId: TEST_CFG.SLACK_TEAM_ID,
        userId: TEST_CFG.SLACK_USER_GRAYSON,
        channelId: TEST_CFG.SLACK_CHANNEL_OPS,
      },
      { pool, config: TEST_CFG, logger: SILENT_LOGGER },
    );
    assert.equal(opsHealthRes.ok, true);
  });

  it('parses /music make flags cleanly', () => {
    const parsed = parseMakeCommandArgs(
      'rap vocal over heavy bass house drop --gear 2 --owned own-1 --song s-1 --asset a-1 --asset a-2 --sound-edit',
    );
    assert.equal(parsed.brief, 'rap vocal over heavy bass house drop');
    assert.equal(parsed.gear, 2);
    assert.equal(parsed.ownedId, 'own-1');
    assert.deepEqual(parsed.songIds, ['s-1']);
    assert.deepEqual(parsed.assetIds, ['a-1', 'a-2']);
    assert.equal(parsed.soundEdit, true);
  });
});

// ---------------------------------------------------------------------------
// 2. 10-Field Rubric Parser, Validation & Mix Setup
// ---------------------------------------------------------------------------

describe('10-field ADR Rubric & moment parser', () => {
  it('parses valid m:ss-m:ss label [note] lines and rejects end <= start or unknown labels', () => {
    const valid = parseMomentLines(
      '0:45-1:15 drop heavy bass house switch\n1:30-1:45 vocal_chop clean hook\n2:00-2:16 mix_move',
    );
    assert.equal(valid.ok, true);
    if (valid.ok) {
      assert.equal(valid.moments.length, 3);
      assert.equal(valid.moments[0]!.startMs, 45_000);
      assert.equal(valid.moments[0]!.endMs, 75_000);
      assert.equal(valid.moments[0]!.label, 'drop');
      assert.equal(valid.moments[0]!.note, 'heavy bass house switch');
      assert.equal(valid.moments[1]!.label, 'vocal_chop');
      assert.equal(valid.moments[2]!.note, null);
    }

    const badEnd = parseMomentLines('1:30-1:15 drop inverted');
    assert.equal(badEnd.ok, false);
    if (!badEnd.ok) {
      assert.match(badEnd.errors[0]!, /greater than start/i);
    }

    const equalEnd = parseMomentLines('1:00-1:00 drop zero length');
    assert.equal(equalEnd.ok, false);

    const badLabel = parseMomentLines('0:10-0:30 laserbeam invalid');
    assert.equal(badLabel.ok, false);
    if (!badLabel.ok) {
      assert.match(badLabel.errors[0]!, /unknown label/i);
    }
  });

  it('validates all 10 ADR rubric fields and builds canonical mix_setup', () => {
    const ok = rubricSubmissionSchema.safeParse({
      hook_strength: 5,
      dancefloor_energy: 5,
      brand_fit: 4,
      release_ready: true,
      overall: 5,
      why_picked: 'Insane 126 BPM bass house drop pocket',
      best_moments_raw: '0:45-1:01 drop main switch',
      mix_setup: { entry_bar: 9, hpf_hz: 120, pitch_semitones: -1, target_bpm: 126, snap: 'downbeat' },
      reference_use: 'mix_fuel',
      decision: 'accept',
    });
    assert.equal(ok.success, true);

    const ms = buildMixSetup({ entry_bar: 9, hpf_hz: 120, notes: 'cut lows on intro' });
    assert.deepEqual(ms, { entry_bar: 9, hpf_hz: 120, notes: 'cut lows on intro' });

    const badScore = rubricSubmissionSchema.safeParse({
      hook_strength: 6,
      dancefloor_energy: 4,
      brand_fit: 4,
      release_ready: false,
      overall: 4,
      why_picked: 'too high',
      best_moments_raw: '',
      reference_use: 'learn',
      decision: 'accept',
    });
    assert.equal(badScore.success, false);
  });
});

// ---------------------------------------------------------------------------
// 3. Two-Partner Grading Table + Curator Reversals + B5 (`accept_never_boots_gpu`)
// ---------------------------------------------------------------------------

describe('Two-partner grading (§3.4) & B5 accept_never_boots_gpu', () => {
  it('implements the complete §3.4 pure song & generation state tables including reversals', () => {
    // Song table
    assert.equal(resolveTwoPartnerSongStatus('accept', null, 'awaiting_grades').nextStatus, 'scored');
    assert.equal(resolveTwoPartnerSongStatus('accept', 'reject', 'pending_curator').nextStatus, 'scored');
    assert.equal(resolveTwoPartnerSongStatus('reject', 'accept', 'scored').nextStatus, 'rejected');
    assert.equal(resolveTwoPartnerSongStatus('reject', 'accept', 'scored').deactivateAssets, true);
    assert.equal(resolveTwoPartnerSongStatus('accept', null, 'rejected').reactivateAssets, true);
    assert.equal(resolveTwoPartnerSongStatus(null, 'accept', 'awaiting_grades').nextStatus, 'scored');
    assert.equal(resolveTwoPartnerSongStatus(null, 'reject', 'awaiting_grades').nextStatus, 'pending_curator');
    assert.equal(resolveTwoPartnerSongStatus(null, null, 'awaiting_grades').nextStatus, 'awaiting_grades');

    // Generation table (default ALLOW_COLLAB_PUBLISH_APPROVE=false)
    assert.equal(
      resolveTwoPartnerGenerationStatus(null, 'accept', 'awaiting_grade', false),
      'awaiting_grade',
    );
    assert.equal(
      resolveTwoPartnerGenerationStatus(null, 'accept', 'awaiting_grade', true),
      'approved',
    );
    assert.equal(
      resolveTwoPartnerGenerationStatus('accept', 'reject', 'awaiting_grade', false),
      'approved',
    );
    assert.equal(
      resolveTwoPartnerGenerationStatus('reject', 'accept', 'approved', false),
      'rejected',
    );
  });

  it('accept_never_boots_gpu (B5): song accept locks FOR UPDATE, inserts ONLY ttt-ci embed_entity jobs, ZERO GPU jobs/sessions', async () => {
    const songId = '11111111-1111-4111-8111-111111111111';
    let songStatus: ProgressionStatus = 'awaiting_grades';
    let assetsActive = true;
    const feedbackRows: Array<{ actor_type: 'curator' | 'collaborator'; decision: string }> = [];
    const insertedJobs: Array<{ jobType: string; runOn: string; payload: unknown }> = [];
    const executedSql: string[] = [];
    let idSeq = 0;

    const client = {
      query: async (sql: string, values: unknown[] = []) => {
        executedSql.push(sql);

        if (sql.includes('FROM songs') && sql.includes('FOR UPDATE')) {
          return {
            rows: [
              {
                id: songId,
                progression_status: songStatus,
                hydration_status: 'metadata_only',
                primary_genre_id: null,
              },
            ],
          };
        }

        if (sql.includes('INSERT INTO feedback_events')) {
          const actorType = values[0] as 'curator' | 'collaborator';
          const decision = values[8] as string;
          feedbackRows.push({ actor_type: actorType, decision });
          return { rows: [{ id: `fb-${++idSeq}` }] };
        }

        if (sql.includes('INSERT INTO song_highlights')) {
          return { rows: [{ id: `hl-${++idSeq}` }] };
        }

        if (sql.includes('INSERT INTO library_assets')) {
          // Verify B8: commercial_track is hardcoded to 'research_only'
          assert.ok(sql.includes("'research_only'"), 'library_assets must default to research_only');
          return { rows: [{ id: `asset-${++idSeq}` }] };
        }

        if (sql.includes('SELECT DISTINCT ON (actor_type)')) {
          const latestByActor = new Map<'curator' | 'collaborator', string>();
          for (const r of feedbackRows) {
            if (r.decision === 'accept' || r.decision === 'reject') {
              latestByActor.set(r.actor_type, r.decision);
            }
          }
          return {
            rows: [...latestByActor.entries()].map(([actor_type, decision]) => ({
              actor_type,
              decision,
            })),
          };
        }

        if (sql.includes('UPDATE songs') && sql.includes('progression_status =')) {
          songStatus = values[1] as ProgressionStatus;
          return { rows: [] };
        }

        if (sql.includes('UPDATE library_assets') && sql.includes('active = false')) {
          assetsActive = false;
          return { rows: [] };
        }

        if (sql.includes('UPDATE library_assets') && sql.includes('active = true')) {
          assetsActive = true;
          return { rows: [] };
        }

        if (sql.includes('SELECT id FROM library_assets')) {
          return { rows: [{ id: 'asset-2' }] };
        }

        if (sql.includes('INSERT INTO jobs')) {
          const jobType = values[0] as string;
          const runOn = values[4] as string;
          insertedJobs.push({ jobType, runOn, payload: JSON.parse(values[2] as string) });
          return {
            rows: [
              {
                id: `job-${++idSeq}`,
                job_type: jobType,
                status: 'pending',
                run_on: runOn,
              } as unknown as JobRow,
            ],
          };
        }

        return { rows: [] };
      },
    } as unknown as pg.PoolClient;

    // 1. Collaborator accepts with 2 moments and reference_use='mix_fuel'
    const acceptRes = await applyTwoPartnerGrade(client, {
      targetType: 'song',
      targetId: songId,
      actor: { actorType: 'collaborator', actorId: TEST_CFG.SLACK_USER_GRAYSON },
      submission: {
        hook_strength: 5,
        dancefloor_energy: 5,
        brand_fit: 5,
        release_ready: true,
        overall: 5,
        why_picked: 'Massive dubstep drop',
        best_moments_raw: '0:45-1:15 drop big sub\n1:30-1:45 vocal hook',
        reference_use: 'mix_fuel',
        decision: 'accept',
      },
    });

    assert.equal(acceptRes.newStatus, 'scored');
    assert.equal(acceptRes.createdHighlightIds.length, 2);
    assert.equal(acceptRes.createdAssetIds.length, 2);
    assert.equal(acceptRes.shouldPromptHydration, true);
    assert.equal(acceptRes.zeroHighlightsNotice, false);

    // B5 CRITICAL ASSERTIONS:
    assert.ok(executedSql.some((s) => s.includes('FOR UPDATE')), 'Must lock song row FOR UPDATE');
    assert.equal(insertedJobs.length, 3, 'Should enqueue 1 song + 2 asset embed_entity jobs');
    for (const j of insertedJobs) {
      assert.equal(j.jobType, 'embed_entity', `Unexpected job type on accept: ${j.jobType}`);
      assert.equal(j.runOn, 'ttt-ci', `Accept must NEVER enqueue runpod jobs (got ${j.runOn})`);
    }
    assert.equal(
      executedSql.some((s) => s.toLowerCase().includes('gpu_sessions')),
      false,
      'Accept must NEVER touch gpu_sessions',
    );

    // 2. Curator reversal: reject demotes song to rejected & deactivates assets
    const rejectRes = await applyTwoPartnerGrade(client, {
      targetType: 'song',
      targetId: songId,
      actor: { actorType: 'curator', actorId: TEST_CFG.SLACK_USER_BRYSON },
      submission: {
        hook_strength: 2,
        dancefloor_energy: 2,
        brand_fit: 1,
        release_ready: false,
        overall: 2,
        why_picked: 'Not on brand',
        best_moments_raw: '',
        reference_use: 'skip_create',
        decision: 'reject',
      },
    });
    assert.equal(rejectRes.newStatus, 'rejected');
    assert.equal(assetsActive, false);

    // 3. Later curator reversal: accept restores song to scored & reactivates assets
    const restoreRes = await applyTwoPartnerGrade(client, {
      targetType: 'song',
      targetId: songId,
      actor: { actorType: 'curator', actorId: TEST_CFG.SLACK_USER_BRYSON },
      submission: {
        hook_strength: 5,
        dancefloor_energy: 5,
        brand_fit: 5,
        release_ready: true,
        overall: 5,
        why_picked: 'Reconsidered — works great live',
        best_moments_raw: '',
        reference_use: 'learn',
        decision: 'accept',
      },
    });
    assert.equal(restoreRes.newStatus, 'scored');
    assert.equal(assetsActive, true);
    assert.equal(restoreRes.zeroHighlightsNotice, true);
    assert.equal(restoreRes.shouldPromptHydration, false);
  });

  it('updates media_objects.expires_at on generation approve/reject and blocks reversal if posted', async () => {
    const genId = '22222222-2222-4222-8222-222222222222';
    let genStatus = 'awaiting_grade';
    let hasPost = false;
    const expiryActions: string[] = [];
    const feedbackRows: Array<{ actor_type: 'curator' | 'collaborator'; decision: string }> = [];

    const client = {
      query: async (sql: string, values: unknown[] = []) => {
        if (sql.includes('FROM generations') && sql.includes('FOR UPDATE')) {
          return { rows: [{ id: genId, status: genStatus }] };
        }
        if (sql.includes('INSERT INTO feedback_events')) {
          feedbackRows.push({
            actor_type: values[0] as 'curator' | 'collaborator',
            decision: values[8] as string,
          });
          return { rows: [{ id: `fb-${feedbackRows.length}` }] };
        }
        if (sql.includes('SELECT DISTINCT ON (actor_type)')) {
          const latest = new Map<'curator' | 'collaborator', string>();
          for (const r of feedbackRows) latest.set(r.actor_type, r.decision);
          return {
            rows: [...latest.entries()].map(([actor_type, decision]) => ({ actor_type, decision })),
          };
        }
        if (sql.includes('FROM posts WHERE generation_id')) {
          return { rows: hasPost ? [{ id: 'post-1' }] : [] };
        }
        if (sql.includes('UPDATE generations')) {
          genStatus = values[1] as string;
          return { rows: [] };
        }
        if (sql.includes('UPDATE media_objects')) {
          expiryActions.push(sql.includes('expires_at = NULL') ? 'cleared' : 'set_14d');
          return { rows: [] };
        }
        return { rows: [] };
      },
    } as unknown as pg.PoolClient;

    const approved = await applyTwoPartnerGrade(client, {
      targetType: 'generation',
      targetId: genId,
      actor: { actorType: 'curator', actorId: TEST_CFG.SLACK_USER_BRYSON },
      submission: {
        hook_strength: 5,
        dancefloor_energy: 5,
        brand_fit: 5,
        release_ready: true,
        overall: 5,
        why_picked: 'Ship it',
        best_moments_raw: '',
        reference_use: 'mix_fuel',
        decision: 'accept',
      },
    });
    assert.equal(approved.newStatus, 'approved');
    assert.equal(approved.mediaExpiryAction, 'cleared');

    // Reversal blocked once a post exists
    hasPost = true;
    await assert.rejects(
      () =>
        applyTwoPartnerGrade(client, {
          targetType: 'generation',
          targetId: genId,
          actor: { actorType: 'curator', actorId: TEST_CFG.SLACK_USER_BRYSON },
          submission: {
            hook_strength: 1,
            dancefloor_energy: 1,
            brand_fit: 1,
            release_ready: false,
            overall: 1,
            why_picked: 'Oops',
            best_moments_raw: '',
            reference_use: 'skip_create',
            decision: 'reject',
          },
        }),
      /a post already references it/i,
    );

    // Without a post, curator reject sets 14-day expiry
    hasPost = false;
    const rejected = await applyTwoPartnerGrade(client, {
      targetType: 'generation',
      targetId: genId,
      actor: { actorType: 'curator', actorId: TEST_CFG.SLACK_USER_BRYSON },
      submission: {
        hook_strength: 1,
        dancefloor_energy: 1,
        brand_fit: 1,
        release_ready: false,
        overall: 1,
        why_picked: 'Clipped sub',
        best_moments_raw: '',
        reference_use: 'skip_create',
        decision: 'reject',
      },
    });
    assert.equal(rejected.newStatus, 'rejected');
    assert.equal(rejected.mediaExpiryAction, 'set_14d');
    assert.deepEqual(expiryActions, ['cleared', 'set_14d']);
  });
});

// ---------------------------------------------------------------------------
// 4. URL Canonicalization (including on.soundcloud.com)
// ---------------------------------------------------------------------------

describe('SoundCloud & multi-host URL canonicalization', () => {
  it('canonicalizes all 7 allowed hosts, strips tracking params, and rejects unknown hosts', async () => {
    const sc = validateAndCanonicalizeTrackUrl(
      'https://m.soundcloud.com/knock2/dashstar/?si=abc123&utm_source=ig&in=playlist',
    );
    assert.equal(sc.platform, 'soundcloud');
    assert.equal(sc.canonicalUrl, 'https://soundcloud.com/knock2/dashstar');
    assert.equal(sc.needsRedirectResolve, false);

    const scShort = validateAndCanonicalizeTrackUrl('https://on.soundcloud.com/XyZ123/?si=track');
    assert.equal(scShort.platform, 'soundcloud');
    assert.equal(scShort.canonicalUrl, 'https://on.soundcloud.com/XyZ123');
    assert.equal(scShort.needsRedirectResolve, true);

    const resolved = await resolveAndCanonicalizeTrackUrl(
      'https://on.soundcloud.com/XyZ123',
      async () =>
        new Response(null, {
          status: 302,
          headers: { location: 'https://soundcloud.com/iso-xo/beam?utm_medium=share' },
        }),
    );
    assert.equal(resolved.canonicalUrl, 'https://soundcloud.com/iso-xo/beam');
    assert.equal(resolved.needsRedirectResolve, false);

    // Reject short link redirecting off SoundCloud
    await assert.rejects(
      () =>
        resolveAndCanonicalizeTrackUrl(
          'https://on.soundcloud.com/Evil',
          async () =>
            new Response(null, {
              status: 302,
              headers: { location: 'https://evil.example.com/malware.wav' },
            }),
        ),
      /Unsupported host|disallowed/i,
    );

    const bp = validateAndCanonicalizeTrackUrl(
      'https://www.beatport.com/track/dashstar/12345678/?utm_campaign=x',
    );
    assert.equal(bp.platform, 'beatport');
    assert.equal(bp.externalId, '12345678');

    const bc = validateAndCanonicalizeTrackUrl('https://artistname.bandcamp.com/track/heater/');
    assert.equal(bc.platform, 'bandcamp');
    assert.equal(bc.canonicalUrl, 'https://artistname.bandcamp.com/track/heater');

    const yt = validateAndCanonicalizeTrackUrl('https://youtu.be/dQw4w9WgXcQ?si=track123');
    assert.equal(yt.platform, 'youtube');
    assert.equal(yt.canonicalUrl, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');
    assert.equal(yt.externalId, 'dQw4w9WgXcQ');

    const sp = validateAndCanonicalizeTrackUrl(
      'https://open.spotify.com/intl-en/track/4cOdK2wGLETKBW3PvgPWqT?si=abc',
    );
    assert.equal(sp.platform, 'spotify');
    assert.equal(sp.canonicalUrl, 'https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT');
    assert.equal(sp.externalId, '4cOdK2wGLETKBW3PvgPWqT');

    assert.throws(
      () => validateAndCanonicalizeTrackUrl('https://example.com/some-song'),
      /Unsupported host/i,
    );
  });
});

// ---------------------------------------------------------------------------
// 5. `ffprobe` Lossless Validation (§6.3)
// ---------------------------------------------------------------------------

describe('ffprobe lossless hydration validator (§6.3)', () => {
  it('accepts 24-bit stereo WAV, 32-bit float pcm_f32le (bits_per_sample=0), and mono vocal stems', () => {
    const wav24 = validateLosslessProbe(
      {
        format: { format_name: 'wav', duration: '180.5' },
        streams: [
          {
            codec_type: 'audio',
            codec_name: 'pcm_s24le',
            sample_rate: '44100',
            channels: 2,
            bits_per_sample: 24,
          },
        ],
      },
      { sizeBytes: 45_000_000, expectedDurationMs: 181_000 },
    );
    assert.equal(wav24.ok, true);
    if (wav24.ok) {
      assert.equal(wav24.container, 'wav');
      assert.equal(wav24.bitDepth, 24);
      assert.equal(wav24.channels, 2);
    }

    // 32-bit float WAV where ffprobe reports bits_per_sample = 0 / N/A
    const wavFloat = validateLosslessProbe(
      {
        format: { format_name: 'wav', duration: '120.0' },
        streams: [
          {
            codec_type: 'audio',
            codec_name: 'pcm_f32le',
            sample_rate: '48000',
            channels: 2,
            bits_per_sample: 0,
            bits_per_raw_sample: 'N/A',
            sample_fmt: 'flt',
          },
        ],
      },
      { sizeBytes: 40_000_000 },
    );
    assert.equal(wavFloat.ok, true);
    if (wavFloat.ok) {
      assert.equal(wavFloat.isFloat, true);
      assert.equal(wavFloat.bitDepth, 32);
    }

    // Mono vocal stem (channels = 1)
    const monoVocal = validateLosslessProbe(
      {
        format: { format_name: 'flac', duration: '90.0' },
        streams: [
          {
            codec_type: 'audio',
            codec_name: 'flac',
            sample_rate: '44100',
            channels: 1,
            bits_per_raw_sample: '24',
          },
        ],
      },
      { sizeBytes: 12_000_000 },
    );
    assert.equal(monoVocal.ok, true);
    if (monoVocal.ok) {
      assert.equal(monoVocal.channels, 1);
      assert.equal(monoVocal.container, 'flac');
    }
  });

  it('rejects MP3/lossy, low sample rate, oversize > 400 MB, and flags > ±3 s duration mismatch', () => {
    const mp3 = validateLosslessProbe(
      {
        format: { format_name: 'mp3', duration: '180.0' },
        streams: [{ codec_type: 'audio', codec_name: 'mp3', sample_rate: '44100', channels: 2 }],
      },
      { sizeBytes: 5_000_000 },
    );
    assert.equal(mp3.ok, false);
    if (!mp3.ok) assert.match(mp3.reason, /lossy/i);

    const oversize = validateLosslessProbe(
      {
        format: { format_name: 'wav', duration: '180.0' },
        streams: [
          { codec_type: 'audio', codec_name: 'pcm_s24le', sample_rate: '48000', channels: 2 },
        ],
      },
      { sizeBytes: 500_000_000 },
    );
    assert.equal(oversize.ok, false);
    if (!oversize.ok) assert.equal(oversize.kind, 'size_exceeded');

    const mismatch = validateLosslessProbe(
      {
        format: { format_name: 'wav', duration: '221.0' },
        streams: [
          { codec_type: 'audio', codec_name: 'pcm_s24le', sample_rate: '44100', channels: 2 },
        ],
      },
      { sizeBytes: 30_000_000, expectedDurationMs: 192_000 },
    );
    assert.equal(mismatch.ok, false);
    if (!mismatch.ok) {
      assert.equal(mismatch.kind, 'duration_mismatch');
      assert.match(mismatch.promptMessage!, /Use it anyway\?/);
    }
  });

  it('hydrate_track stores master in R2 and enqueues pending deconstruct_track without booting GPU', async () => {
    const songId = '33333333-3333-4333-8333-333333333333';
    const mediaStore = new MemoryMediaStore();
    const stagingUri = `r2://wfdj-media/media/masters/${songId}/staging/up1`;
    await mediaStore.put(stagingUri, Buffer.from('RIFF....WAVEfmt lossless-test-bytes'));

    const insertedJobs: Array<{ jobType: string; runOn: string }> = [];
    const postedMessages: string[] = [];

    const pool = createStubDbPool((sql, values = []) => {
      if (sql.includes('SELECT id, title, duration_ms FROM songs')) {
        return { rows: [{ id: songId, title: 'Test Track', duration_ms: 180_000 }] };
      }
      if (sql.includes('WHERE master_sha256 =')) {
        return { rows: [] };
      }
      if (sql.includes('INSERT INTO jobs')) {
        insertedJobs.push({ jobType: values[0] as string, runOn: values[4] as string });
        return { rows: [{ id: 'deconstruct-job-1', job_type: values[0], run_on: values[4] }] };
      }
      return { rows: [] };
    });

    const handlers = createProgressionHandlers({
      config: {
        SLACK_BOT_TOKEN: 'xoxb-stub',
        SLACK_CHANNEL_GRADES: TEST_CFG.SLACK_CHANNEL_GRADES,
        SLACK_CHANNEL_OPS: TEST_CFG.SLACK_CHANNEL_OPS,
        SLACK_TEAM_ID: TEST_CFG.SLACK_TEAM_ID,
        R2_BUCKET_MEDIA: 'wfdj-media',
        CACHE_ROOT: '/tmp/wfdj-test',
        HYDRATION_MAX_BYTES: 419_430_400,
        SOUNDCLOUD_REVIEW_PLAYLIST_ID: 'pl-1',
        WFDJ_TOKEN_ENC_KEY: Buffer.from('01234567890123456789012345678901').toString('base64'),
        WFDJ_STUB: true,
      },
      mediaStore,
      soundCloud: new StubSoundCloudClient(),
      slack: {
        chat: {
          postMessage: async (args) => {
            postedMessages.push(args.text);
            return { ts: '1700000000.1' };
          },
        },
      },
      probeBuffer: async () => ({
        format: { format_name: 'wav', duration: '180.0' },
        streams: [
          {
            codec_type: 'audio',
            codec_name: 'pcm_f32le',
            sample_rate: '48000',
            channels: 2,
            bits_per_sample: 0,
          },
        ],
      }),
    });

    const res = await handlers.hydrate_track({
      job: {
        id: 'hyd-1',
        job_type: 'hydrate_track',
        payload: { song_id: songId, staging_uri: stagingUri },
        actor_type: 'curator',
        actor_id: TEST_CFG.SLACK_USER_BRYSON,
      } as unknown as JobRow,
      pool,
      logger: SILENT_LOGGER,
      progress: async () => undefined,
    });

    assert.equal((res as { status: string }).status, 'hydrated_pending_deconstruct');
    assert.deepEqual(insertedJobs, [{ jobType: 'deconstruct_track', runOn: 'runpod' }]);
    assert.equal((await mediaStore.head(stagingUri)).exists, false, 'Staging object must be deleted');
    assert.ok(postedMessages.some((m) => /master source/i.test(m)));
  });
});

// ---------------------------------------------------------------------------
// 6. Split-TX `embed_entity` (HTTP outside DB TX) + OQ-05 + `sync-playbooks`
// ---------------------------------------------------------------------------

describe('Split-TX embed_entity, OQ-05 filtering & sync-playbooks', () => {
  it('runs Gemini HTTP strictly OUTSIDE any Postgres transaction and advances scored -> indexed -> in_library', async () => {
    const songId = '44444444-4444-4444-8444-444444444444';
    let txDepth = 0;
    let txCount = 0;
    let txDepthDuringGeminiHttp = -1;
    let embeddedTextSeen = '';
    const songTransitions: string[] = [];
    let supersededCount = 0;

    const pool = createStubDbPool((sql, values = []) => {
      const upper = sql.trim().toUpperCase();
      if (upper === 'BEGIN') {
        txDepth += 1;
        txCount += 1;
        return { rows: [] };
      }
      if (upper === 'COMMIT' || upper === 'ROLLBACK') {
        txDepth -= 1;
        return { rows: [] };
      }

      if (sql.includes('FROM embedding_models')) {
        return { rows: [{ id: 'model-uuid-1', dimensions: 1536 }] };
      }
      if (sql.includes('FROM songs s') && sql.includes('LEFT JOIN genres')) {
        return {
          rows: [
            {
              id: songId,
              title: 'SECRET_SOUNDCLOUD_API_TITLE',
              artist: 'SECRET_SOUNDCLOUD_API_ARTIST',
              external_platform: 'soundcloud',
              bpm: 126,
              camelot: '8A',
              metadata: {},
              genre_name: 'Bass House',
            },
          ],
        };
      }
      if (sql.includes('FROM feedback_events')) {
        return {
          rows: [
            {
              why_picked: 'Human typed punchy bass house groove',
              hook_strength: 5,
              dancefloor_energy: 5,
              brand_fit: 4,
              overall: 5,
              reference_use: 'mix_fuel',
              mix_setup: { entry_bar: 9, hpf_hz: 120 },
            },
          ],
        };
      }
      if (sql.includes('SELECT id, status') && sql.includes('FROM embedding_registry')) {
        return { rows: [] };
      }
      if (sql.includes('INSERT INTO embedding_registry')) {
        assert.equal(txDepth, 1, 'TX1 upsert must run inside a transaction');
        return { rows: [{ id: 'reg-new-1' }] };
      }
      if (sql.includes('INSERT INTO embeddings')) {
        assert.equal(txDepth, 1, 'TX2 embeddings insert must run inside a transaction');
        return { rows: [] };
      }
      if (sql.includes("SET status = 'superseded'")) {
        supersededCount += 1;
        return { rows: [{ id: 'reg-old-0' }] };
      }
      if (sql.includes('INSERT INTO retrieval_documents')) {
        embeddedTextSeen = String(values[4] ?? '');
        return { rows: [] };
      }
      if (sql.includes('AS song_ready')) {
        return { rows: [{ progression_status: 'scored', song_ready: true, pending_assets: 0 }] };
      }
      if (sql.includes("SET progression_status = 'indexed'")) {
        songTransitions.push('indexed');
        return { rows: [] };
      }
      if (sql.includes("SET progression_status = 'in_library'")) {
        songTransitions.push('in_library');
        return { rows: [] };
      }
      return { rows: [] };
    });

    const gemini = new StubGeminiClient({
      onCall: () => {
        txDepthDuringGeminiHttp = txDepth;
      },
    });

    const res = await runEmbedEntity(
      pool,
      { gemini, modelCode: CANONICAL_EMBEDDING_MODEL_CODE },
      { sourceTable: 'songs', sourceId: songId, modality: 'text' },
    );

    assert.equal(res.chunks_embedded, 1);
    assert.equal(res.song_advanced_to_in_library, true);
    assert.equal(txDepth, 0, 'No transaction may remain open after runEmbedEntity');
    assert.equal(txCount, 2, 'Expected exactly 2 separate transactions (TX1 + TX2)');
    assert.equal(
      txDepthDuringGeminiHttp,
      0,
      'Gemini HTTP call MUST happen with zero open Postgres transactions',
    );
    assert.equal(supersededCount, 1);
    assert.deepEqual(songTransitions, ['indexed', 'in_library']);

    // OQ-05 check: SoundCloud API strings must NOT appear in embedded text
    assert.equal(embeddedTextSeen.includes('SECRET_SOUNDCLOUD_API_TITLE'), false);
    assert.equal(embeddedTextSeen.includes('SECRET_SOUNDCLOUD_API_ARTIST'), false);
    assert.equal(embeddedTextSeen.includes('Human typed punchy bass house groove'), true);
  });

  it('splits markdown on ## headings <= 1800 tokens and syncs docs/agent-manual/*.md', async () => {
    const md = `# Title\nIntro\n## Section One\n${'word '.repeat(50)}\n## Section Two\n${'bass '.repeat(50)}`;
    const chunks = splitMarkdownIntoChunks(md, 1800);
    assert.equal(chunks.length, 3);
    assert.equal(chunks[1]!.heading, 'Section One');
    assert.equal(chunks[2]!.heading, 'Section Two');

    const enqueuedPlaybooks: string[] = [];
    const pool = createStubDbPool((sql, values = []) => {
      if (sql.includes('SELECT id, content_hash FROM playbooks')) {
        return { rows: [] };
      }
      if (sql.includes('INSERT INTO playbooks')) {
        return { rows: [{ id: `pb-${values[0]}` }] };
      }
      if (sql.includes('INSERT INTO jobs')) {
        enqueuedPlaybooks.push(String(values[0]));
        return { rows: [{ id: `job-${enqueuedPlaybooks.length}`, job_type: values[0] }] };
      }
      return { rows: [] };
    });

    const syncRes = await syncPlaybooks(pool, { repoRoot: REPO_ROOT });
    assert.ok(syncRes.scanned >= 4, 'Expected agent-manual markdown files');
    assert.equal(syncRes.upserted, syncRes.scanned);
    assert.equal(enqueuedPlaybooks.length, syncRes.scanned);
  });
});

// ---------------------------------------------------------------------------
// 7. CardUpdater Coalescing, Ack Ring Buffer & Stub Bot Boot (No HTTP Port)
// ---------------------------------------------------------------------------

describe('CardUpdater, AckLatencyRingBuffer, Modal Error Re-open & Stub Bot', () => {
  it('coalesces rapid chat.update calls to >= 3s per card and computes 1h ack p99', async () => {
    const updates: string[] = [];
    let clock = 10_000;
    const updater = new CardUpdater(
      {
        chat: {
          update: async ({ text }) => {
            updates.push(text);
          },
        },
      },
      { minIntervalMs: 3_000, now: () => clock },
    );

    assert.equal(await updater.scheduleUpdate({ channel: 'C1', ts: '1.1', text: 'first' }), true);
    clock = 10_500;
    assert.equal(await updater.scheduleUpdate({ channel: 'C1', ts: '1.1', text: 'second' }), false);
    clock = 11_000;
    assert.equal(await updater.scheduleUpdate({ channel: 'C1', ts: '1.1', text: 'third' }), false);
    assert.deepEqual(updates, ['first']);

    await updater.flushAll();
    assert.deepEqual(updates, ['first', 'third'], 'Coalesced updates should emit only latest payload');
    updater.close();

    const buf = new AckLatencyRingBuffer(3_600_000);
    const t0 = 1_000_000;
    for (let i = 1; i <= 100; i++) {
      buf.record(i * 10, t0 + i * 1000);
    }
    // 99th percentile of 10..1000 step 10 is 990
    assert.equal(buf.getP99Ms(t0 + 100_000), 990);
    // After > 1 hour, all samples expire
    assert.equal(buf.getP99Ms(t0 + 4_000_000), null);
  });

  it('returns modal validation errors on bad moment line without touching DB writes', async () => {
    const pool = createStubDbPool();
    const res = await handleModalSubmission(
      {
        callbackId: 'rubric_grade_submit',
        teamId: TEST_CFG.SLACK_TEAM_ID,
        userId: TEST_CFG.SLACK_USER_BRYSON,
        privateMetadata: JSON.stringify({
          targetType: 'song',
          targetId: '11111111-1111-4111-8111-111111111111',
          channelId: TEST_CFG.SLACK_CHANNEL_GRADES,
          messageTs: '1700000000.1',
        }),
        values: {
          hook_strength: { value: { selected_option: { value: '5' } } },
          dancefloor_energy: { value: { selected_option: { value: '5' } } },
          brand_fit: { value: { selected_option: { value: '5' } } },
          release_ready: { value: { selected_option: { value: 'true' } } },
          overall: { value: { selected_option: { value: '5' } } },
          why_picked: { value: { value: 'Great' } },
          best_moments_raw: { value: { value: '2:00-1:00 drop bad range' } },
          reference_use: { value: { selected_option: { value: 'mix_fuel' } } },
          decision: { value: { selected_option: { value: 'accept' } } },
        },
      },
      { pool, config: TEST_CFG, logger: SILENT_LOGGER },
    );

    assert.equal(res.ok, false);
    if (!res.ok) {
      assert.ok(res.errors?.best_moments_raw);
      assert.match(res.errors!.best_moments_raw!, /greater than start/i);
    }
  });

  it('boots and cleanly stops wfdj-bot in WFDJ_STUB=1 mode with zero HTTP port', async () => {
    const handle = await startBot({ WFDJ_STUB: '1', LOG_LEVEL: 'error' });
    assert.equal(handle.getSocketState(), 'stub');
    await handle.stop();
    assert.equal(handle.getSocketState(), 'disconnected');
  });
});
