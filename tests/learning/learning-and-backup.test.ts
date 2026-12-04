/**
 * Wave 8 comprehensive test suite:
 * - Experiments, deterministic hashing, zero-safe reward math, multi-platform decision_outcomes
 * - Post scoring, 72 h & 7 d Pop Trigger, silent-mute anomaly, Gear 2 sprint checklist, 60-post kill-or-pivot
 * - 6-Condition Proof Law (each condition failing individually + passing together + Holm-Bonferroni + survivorship)
 * - Soft-rule validation, hard ceilings, previous_payload save & revert
 * - Nightly rollup (confidence_applied_at watermark idempotency, contradictions, empirical genre cards)
 * - Monthly hygiene (10% decay, threshold transitions, orphan embedding cleanup)
 * - Weekly lesson synthesis (strict validation, fail-soft scoreboard, exploration share warning)
 * - Training-pure dataset export (single-v path normalization, curator/collaborator purity vs crowd)
 * - Direct-connection backup_dump (pg_dump --format=custom --enable-row-security + age + 35/12 pruning)
 * - Dual-key OAuth token rotation inside one transaction + collab_events audit
 */

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import {
  MemoryMediaStore,
  createLogger,
  createStubDbPool,
  decryptToken,
  encryptToken,
  sha256Hex,
  type JobRow,
  type OAuthProvider,
} from '../../src/shared/index.js';
import type { JobContext } from '../../src/worker/registry.js';
import {
  NIL_UUID,
  computeCombinedReward,
  computeGradeReward,
  computePostReward,
  pickBalancedVariant,
  shouldExplore,
  upsertDecisionOutcome,
} from '../../src/learning/experiments.js';
import {
  buildGear2SprintChecklist,
  checkKillOrPivot,
  computeMedian,
  computePostEfficiency,
  createScorePostsHandler,
  detectSilentMuteAnomaly,
  evaluatePopTrigger,
} from '../../src/learning/score-posts.js';
import {
  applySoftRulePatch,
  evaluateExperimentProof,
  holmBonferroni,
  mannWhitneyUOneSided,
  revertSoftRulePatch,
  validateSoftRulePatch,
  type ExperimentPostSample,
  type ExperimentProofInput,
  type RuleRowLike,
} from '../../src/learning/proof-law.js';
import {
  computeEmpiricalGenreConfidence,
  createMonthlyHygieneHandler,
  createNightlyRollupHandler,
  evaluateMonthlyLessonDecay,
} from '../../src/learning/rollup-and-hygiene.js';
import {
  createLessonSynthesisHandler,
  evaluateExplorationShareWarning,
  parseAndValidateLessonProposals,
  type OpsLlmClient,
} from '../../src/learning/lesson-synthesis.js';
import {
  assertTrainingPurity,
  normalizeSemverTag,
  runDatasetExport,
} from '../../src/learning/export-dataset.js';
import {
  assertDirectDatabaseUrl,
  buildPgDumpBackupPlan,
  createBackupDumpHandler,
  pruneOldBackups,
  rotateOAuthTokensEncryption,
} from '../../src/worker/handlers/backup-and-rotation.js';

const silentLogger = createLogger('wave8-test', {
  level: 'error',
  stream: () => undefined,
});

function makeJobContext(jobType: JobRow['job_type'], payload: Record<string, unknown> = {}): JobContext {
  const now = new Date('2026-12-06T23:00:00Z');
  const job: JobRow = {
    id: '11111111-1111-4111-8111-111111111111',
    job_type: jobType,
    status: 'running',
    priority: 150,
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
    lease_expires_at: null,
    heartbeat_at: now,
    progress_at: now,
    progress_note: null,
    deadline_at: null,
    idempotency_key: null,
    parent_job_id: null,
    gpu_session_id: null,
    slack_channel_id: null,
    slack_message_ts: null,
    actor_type: 'system',
    actor_id: 'wfdj-worker',
    created_at: now,
    updated_at: now,
    finished_at: null,
  };
  return {
    job,
    pool: createStubDbPool(),
    logger: silentLogger,
    signal: new AbortController().signal,
    progress: async () => undefined,
  };
}

// ---------------------------------------------------------------------------
// 1. Experiments, reward math & multi-platform decision_outcomes
// ---------------------------------------------------------------------------

test('computePostReward is zero-safe for E=0 and baselineMedian<=0 and clamps log2 ratio', () => {
  // E === 0 -> -1.0 (even when baselineMedian > 0 or baselineMedian === 0)
  assert.deepEqual(computePostReward(0, 0.05), {
    rPost: -1.0,
    vsBaselineRatio: 0,
    success: false,
  });
  assert.deepEqual(computePostReward(0, 0), {
    rPost: -1.0,
    vsBaselineRatio: null,
    success: false,
  });

  // baselineMedian <= 0 or null with E > 0 -> 0.0
  assert.deepEqual(computePostReward(0.08, 0), {
    rPost: 0.0,
    vsBaselineRatio: null,
    success: false,
  });
  assert.deepEqual(computePostReward(0.08, -0.02), {
    rPost: 0.0,
    vsBaselineRatio: null,
    success: false,
  });
  assert.deepEqual(computePostReward(0.08, null), {
    rPost: 0.0,
    vsBaselineRatio: null,
    success: false,
  });

  // Exact log2 scaling: 1x -> 0, 2x -> 0.5, 4x -> 1.0, 8x -> clamped 1.0, 0.5x -> -0.5, 0.1x -> clamped -1.0
  assert.equal(computePostReward(0.05, 0.05).rPost, 0);
  assert.equal(computePostReward(0.05, 0.05).success, true);
  assert.equal(computePostReward(0.10, 0.05).rPost, 0.5);
  assert.equal(computePostReward(0.20, 0.05).rPost, 1.0);
  assert.equal(computePostReward(0.50, 0.05).rPost, 1.0);
  assert.equal(computePostReward(0.025, 0.05).rPost, -0.5);
  assert.equal(computePostReward(0.025, 0.05).success, false);
  assert.equal(computePostReward(0.005, 0.05).rPost, -1.0);
});

test('computeGradeReward weights curator=1.0, collaborator=0.5, takes latest per actor, excludes crowd', () => {
  const res = computeGradeReward([
    { actorType: 'curator', actorId: 'U_BRYSON', overall: 2, decision: 'reject', createdAt: '2026-12-01T10:00:00Z' },
    { actorType: 'curator', actorId: 'U_BRYSON', overall: 5, decision: 'accept', createdAt: '2026-12-01T11:00:00Z' },
    { actorType: 'collaborator', actorId: 'U_GRAYSON', overall: 3, decision: 'reject', createdAt: '2026-12-01T11:05:00Z' },
    { actorType: 'crowd', actorId: 'tiktok_1', overall: 1, decision: 'reject', createdAt: '2026-12-01T11:10:00Z' },
  ]);
  assert.ok(res);
  // Curator: (5-3)/2 = 1.0 * 1.0 = 1.0; Collaborator: (3-3)/2 = 0.0 * 0.5 = 0.0 -> 1.0 / 1.5 = 0.666667
  assert.equal(res.rGrade, 0.666667);
  assert.equal(res.success, true); // curator decision wins
  assert.equal(res.actorCount, 2);

  assert.equal(computeCombinedReward(0.5, 1.0), 0.8);
  assert.equal(computeCombinedReward(0.5, null), 0.5);
});

test('shouldExplore is deterministic and pickBalancedVariant picks fewest assignments with SHA-256 bytes 4..8 tie-break', () => {
  const sessionId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const first = shouldExplore(sessionId, 0.175);
  for (let i = 0; i < 10; i += 1) {
    assert.equal(shouldExplore(sessionId, 0.175), first);
  }

  // Empirical distribution over 2000 deterministic IDs should stay close to 17.5%
  let exploreCount = 0;
  for (let i = 0; i < 2000; i += 1) {
    if (shouldExplore(`session-${i}`, 0.175)) exploreCount += 1;
  }
  const share = exploreCount / 2000;
  assert.ok(share > 0.14 && share < 0.21, `expected share near 0.175, got ${share}`);

  // Balanced arm picks lowest count
  const picked = pickBalancedVariant(sessionId, [
    { id: 'var-a', assignmentCount: 5 },
    { id: 'var-b', assignmentCount: 2 },
    { id: 'var-c', assignmentCount: 4 },
  ]);
  assert.equal(picked.id, 'var-b');

  // Tie-break is deterministic regardless of input array order
  const tieA = pickBalancedVariant(sessionId, [
    { id: 'var-1', assignmentCount: 3 },
    { id: 'var-2', assignmentCount: 3 },
    { id: 'var-3', assignmentCount: 3 },
  ]);
  const tieB = pickBalancedVariant(sessionId, [
    { id: 'var-3', assignmentCount: 3 },
    { id: 'var-1', assignmentCount: 3 },
    { id: 'var-2', assignmentCount: 3 },
  ]);
  assert.equal(tieA.id, tieB.id);
});

test('upsertDecisionOutcome targets multi-platform unique key (decision_log_id, outcome_type, COALESCE(post_id, nil_uuid))', async () => {
  const store = new Map<string, Record<string, unknown>>();
  const queries: string[] = [];

  const pool = createStubDbPool((sql, values) => {
    queries.push(sql);
    const [decisionLogId, outcomeType, postId, success, score, notes, payloadJson] = values as [
      string,
      string,
      string | null,
      boolean,
      number,
      string | null,
      string,
    ];
    const key = `${decisionLogId}|${outcomeType}|${postId ?? NIL_UUID}`;
    const row = {
      id: `out-${store.size + 1}`,
      decision_log_id: decisionLogId,
      outcome_type: outcomeType,
      post_id: postId,
      success,
      score,
      notes,
      payload: JSON.parse(payloadJson),
      created_at: new Date(),
    };
    store.set(key, row);
    return { rows: [row], rowCount: 1 };
  });

  const planDecisionId = '22222222-2222-4222-8222-222222222222';
  await upsertDecisionOutcome(pool, {
    decisionLogId: planDecisionId,
    outcomeType: 'post_72h',
    postId: '33333333-3333-4333-8333-333333333331',
    success: true,
    score: 0.75,
    payload: { platform: 'tiktok' },
  });
  await upsertDecisionOutcome(pool, {
    decisionLogId: planDecisionId,
    outcomeType: 'post_72h',
    postId: '33333333-3333-4333-8333-333333333332',
    success: false,
    score: -0.25,
    payload: { platform: 'instagram_reels' },
  });
  await upsertDecisionOutcome(pool, {
    decisionLogId: planDecisionId,
    outcomeType: 'slack_grade',
    postId: null,
    success: true,
    score: 0.5,
  });

  assert.equal(store.size, 3);
  assert.ok(queries[0]!.includes(`COALESCE(post_id, '${NIL_UUID}'::uuid)`));
});

// ---------------------------------------------------------------------------
// 2. Post Scoring, 72 h & 7 d Pop Trigger, Silent Mute, Sprint & Kill-or-Pivot
// ---------------------------------------------------------------------------

test('computePostEfficiency separates v1_saves_share and v1_shares_only and computeMedian works', () => {
  const withSaves = computePostEfficiency(1000, 20, 30);
  assert.equal(withSaves.formulaVersion, 'v1_saves_share');
  assert.equal(withSaves.efficiency, 0.05);
  assert.equal(withSaves.savesPerView, 0.03);
  assert.equal(withSaves.sharesPerView, 0.02);

  const sharesOnly = computePostEfficiency(1000, 20, null);
  assert.equal(sharesOnly.formulaVersion, 'v1_shares_only');
  assert.equal(sharesOnly.efficiency, 0.02);
  assert.equal(sharesOnly.savesPerView, null);

  assert.equal(computeMedian([10, 2, 8]), 8);
  assert.equal(computeMedian([10, 2, 8, 4]), 6);
  assert.equal(computeMedian([]), 0);
});

test('evaluatePopTrigger handles 72h, 7d, sound-snapshot arrival, cold-start, zero baseline, and COALESCE(prior7dMean, 0)', () => {
  // 24h never fires
  const h24 = evaluatePopTrigger({
    horizon: '24h',
    views: 5000,
    efficiency: 0.2,
    baselineMedian: 0.05,
    baselineN: 20,
  });
  assert.equal(h24.isPop, false);

  // Cold start (< 15) blocks pop
  const cold = evaluatePopTrigger({
    horizon: '72h',
    views: 5000,
    efficiency: 0.2,
    baselineMedian: 0.05,
    baselineN: 14,
  });
  assert.equal(cold.isPop, false);
  assert.equal(cold.coldStartBlocked, true);

  // Views < 1000 blocks pop
  const lowViews = evaluatePopTrigger({
    horizon: '72h',
    views: 999,
    efficiency: 0.2,
    baselineMedian: 0.05,
    baselineN: 20,
  });
  assert.equal(lowViews.isPop, false);

  // 72h efficiency pop (>= 2.5x)
  const pop72h = evaluatePopTrigger({
    horizon: '72h',
    views: 2500,
    efficiency: 0.125,
    baselineMedian: 0.05,
    baselineN: 18,
  });
  assert.equal(pop72h.isPop, true);
  assert.equal(pop72h.efficiencyPop, true);
  assert.equal(pop72h.vsBaselineRatio, 2.5);

  // 7d slow-burn efficiency pop
  const pop7d = evaluatePopTrigger({
    horizon: '7d',
    views: 8000,
    efficiency: 0.15,
    baselineMedian: 0.05,
    baselineN: 20,
  });
  assert.equal(pop7d.isPop, true);
  assert.equal(pop7d.efficiencyPop, true);

  // Zero baseline skips efficiency pop safely, but sound_velocity_ok with prior7dMean=null (COALESCE -> 0) can still fire
  const soundPop = evaluatePopTrigger({
    horizon: 'sound_snapshot',
    views: 3000,
    efficiency: 0.04,
    baselineMedian: 0,
    baselineN: 15,
    soundVelocity: {
      officialSoundAttached: true,
      latestFanVideos: 80,
      prevFanVideos: 20,
      hoursBetweenSnapshots: 48, // 30 videos/day >= max(25, 3 * 0)
      oldestSnapshotAgeHours: 60,
      prior7dMean: null,
    },
  });
  assert.equal(soundPop.vsBaselineRatio, null);
  assert.equal(soundPop.efficiencyPop, false);
  assert.equal(soundPop.soundVelocityOk, true);
  assert.equal(soundPop.requiredSoundDailyGrowth, 25);
  assert.equal(soundPop.isPop, true);

  // Sound velocity fails if prior7dMean makes required threshold > actual
  const soundNoPop = evaluatePopTrigger({
    horizon: '7d',
    views: 3000,
    efficiency: 0.04,
    baselineMedian: 0.05,
    baselineN: 20,
    soundVelocity: {
      officialSoundAttached: true,
      latestFanVideos: 80,
      prevFanVideos: 20,
      hoursBetweenSnapshots: 48, // 30/day < max(25, 3 * 15 = 45)
      oldestSnapshotAgeHours: 60,
      prior7dMean: 15,
    },
  });
  assert.equal(soundNoPop.soundVelocityOk, false);
  assert.equal(soundNoPop.requiredSoundDailyGrowth, 45);
  assert.equal(soundNoPop.isPop, false);
});

test('detectSilentMuteAnomaly, buildGear2SprintChecklist, and checkKillOrPivot behave per PRD', () => {
  assert.equal(detectSilentMuteAnomaly(200, 0, 0, 0), true);
  assert.equal(detectSilentMuteAnomaly(500, 0, 0, 0), true);
  assert.equal(detectSilentMuteAnomaly(199, 0, 0, 0), false);
  assert.equal(detectSilentMuteAnomaly(500, 1, 0, 0), false);

  const checklist = buildGear2SprintChecklist({
    postId: '44444444-4444-4444-8444-444444444444',
    platform: 'tiktok',
    caption: 'Bass House flip test',
    hasBorrowedVocal: true,
  });
  assert.equal(checklist.goal.horizon, 'week');
  assert.equal(checklist.goal.targetDaysMin, 7);
  assert.equal(checklist.goal.targetDaysMax, 14);
  assert.equal(checklist.includesViralVocalReplacementOption, true);
  assert.ok(
    checklist.workItems.some((w) => w.description.toLowerCase().includes('viral-vocal replacement')),
  );

  // 60 posts without >= 5.0x triggers
  const noBreakout = Array.from({ length: 60 }, () => 2.1);
  const kopHit = checkKillOrPivot(noBreakout);
  assert.equal(kopHit.triggered, true);
  assert.ok(kopHit.message?.includes('60 posts without a 5× breakout'));

  // 59 posts does not trigger
  assert.equal(checkKillOrPivot(noBreakout.slice(0, 59)).triggered, false);

  // Repeat suppression within 30 posts
  const kopSuppressed = checkKillOrPivot(noBreakout, { postsSinceLastAlert: 12 });
  assert.equal(kopSuppressed.triggered, false);
  assert.equal(kopSuppressed.suppressedByRepeatWindow, true);

  // One 5.0x post clears kill-or-pivot
  const withBreakout = [...noBreakout.slice(0, 59), 5.0];
  assert.equal(checkKillOrPivot(withBreakout).triggered, false);
});

test('createScorePostsHandler writes separate api_snapshot_id & ocr_snapshot_id, upserts outcomes, and chains nightly_rollup', async () => {
  const insertedScores: Array<{ apiSnap: unknown; ocrSnap: unknown; formula: unknown; horizon: unknown; isPop: unknown }> = [];
  const slackMessages: Array<{ channel: string; text: string }> = [];
  let chainedRollup = false;

  const postId = '55555555-5555-4555-8555-555555555555';
  const apiSnap72 = '66666666-6666-4666-8666-666666666661';
  const ocrSnap72 = '66666666-6666-4666-8666-666666666662';
  const apiSnap24 = '66666666-6666-4666-8666-666666666663';
  const planDecisionId = '77777777-7777-4777-8777-777777777777';

  const pool = createStubDbPool((sql, values) => {
    if (sql.includes("code = 'soft.pop_thresholds'")) {
      return { rows: [] };
    }
    if (sql.includes('FROM posts p') && sql.includes('LEFT JOIN generations g')) {
      return {
        rows: [
          {
            id: postId,
            platform: 'tiktok',
            url: 'https://tiktok.com/@wfdj/video/1',
            caption: 'Drop test',
            generation_id: '88888888-8888-4888-8888-888888888888',
            official_sound_id: null,
            published_at: '2026-12-03T12:00:00Z',
            status: 'posted',
            planning_session_id: '99999999-9999-4999-8999-999999999999',
            plan_decision_log_id: planDecisionId,
          },
        ],
      };
    }
    if (sql.includes('FROM post_stat_snapshots')) {
      return {
        rows: [
          {
            id: apiSnap24,
            post_id: postId,
            official_sound_id: null,
            scope: 'post',
            capture_method: 'tiktok_display_api',
            captured_at: '2026-12-04T12:00:00Z',
            hours_since_post: 24,
            views: 300,
            likes: 0,
            comments: 0,
            shares: 0,
            saves: null,
            fan_videos: null,
          },
          {
            id: apiSnap72,
            post_id: postId,
            official_sound_id: null,
            scope: 'post',
            capture_method: 'tiktok_display_api',
            captured_at: '2026-12-06T12:00:00Z',
            hours_since_post: 72,
            views: 4000,
            likes: 300,
            comments: 40,
            shares: 200,
            saves: null,
            fan_videos: null,
          },
          {
            id: ocrSnap72,
            post_id: postId,
            official_sound_id: null,
            scope: 'post',
            capture_method: 'slack_vision_ocr',
            captured_at: '2026-12-06T12:30:00Z',
            hours_since_post: 72.5,
            views: 4000,
            likes: null,
            comments: null,
            shares: null,
            saves: 400,
            fan_videos: null,
          },
        ],
      };
    }
    if (sql.includes('SELECT ps.efficiency_score')) {
      // Return 16 baseline posts with median 0.02
      return {
        rows: Array.from({ length: 16 }, () => ({ efficiency_score: 0.02 })),
      };
    }
    if (sql.includes('INSERT INTO post_scores')) {
      insertedScores.push({
        horizon: values?.[1],
        formula: values?.[2],
        isPop: values?.[12],
        apiSnap: values?.[13],
        ocrSnap: values?.[14],
      });
      return { rows: [], rowCount: 1 };
    }
    if (sql.includes('INSERT INTO decision_outcomes')) {
      return {
        rows: [{ id: 'do-1', decision_log_id: values?.[0], outcome_type: values?.[1], post_id: values?.[2], success: values?.[3], score: values?.[4], notes: values?.[5], payload: {}, created_at: new Date() }],
        rowCount: 1,
      };
    }
    if (sql.includes('INSERT INTO ops_incidents')) {
      return { rows: [{ id: 'inc-1' }], rowCount: 1 };
    }
    if (sql.includes('INSERT INTO jobs')) {
      if (values?.[0] === 'nightly_rollup') chainedRollup = true;
      return { rows: [{ id: 'rollup-job-1', job_type: values?.[0] }], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  });

  const handler = createScorePostsHandler({
    pool,
    logger: silentLogger,
    slack: {
      async postMessage(msg) {
        slackMessages.push({ channel: msg.channel, text: msg.text });
      },
    },
    channels: { stats: 'C_STATS', brain: 'C_BRAIN' },
    now: () => new Date('2026-12-06T18:00:00Z'),
  });

  const result = (await handler(makeJobContext('score_posts'))) as Record<string, unknown>;
  assert.equal(result.silentMutesDetected, 1);
  assert.equal(result.popsTriggered, 1);
  assert.equal(chainedRollup, true);

  const row72Saves = insertedScores.find(
    (s) => s.horizon === '72h' && s.formula === 'v1_saves_share',
  );
  assert.ok(row72Saves);
  assert.equal(row72Saves.apiSnap, apiSnap72);
  assert.equal(row72Saves.ocrSnap, ocrSnap72);
  assert.equal(row72Saves.isPop, true);
  assert.ok(slackMessages.some((m) => m.text.includes('Possible silent mute')));
  assert.ok(slackMessages.some((m) => m.text.includes('Pop Trigger (72h)')));
});

// ---------------------------------------------------------------------------
// 3. Proof Law (all 6 conditions + Holm-Bonferroni + soft-rule patch/revert)
// ---------------------------------------------------------------------------

function makePassingProofInput(): ExperimentProofInput {
  const posts: ExperimentPostSample[] = [];
  // 2 distinct ISO weeks (2026-W47 and 2026-W48), 4 posts per variant per week = 8 per variant
  const w1Dates = ['2026-11-16T12:00:00Z', '2026-11-17T12:00:00Z', '2026-11-18T12:00:00Z', '2026-11-19T12:00:00Z'];
  const w2Dates = ['2026-11-23T12:00:00Z', '2026-11-24T12:00:00Z', '2026-11-25T12:00:00Z', '2026-11-26T12:00:00Z'];

  const controlVals = [0.020, 0.022, 0.025, 0.028, 0.021, 0.024, 0.026, 0.029];
  const treatVals = [0.045, 0.048, 0.052, 0.055, 0.046, 0.050, 0.054, 0.058];

  [...w1Dates, ...w2Dates].forEach((d, idx) => {
    posts.push({
      postId: `c-${idx}`,
      variantId: 'control',
      publishedAt: d,
      efficiencySavesShare: controlVals[idx]!,
      efficiencySharesOnly: controlVals[idx]! * 0.5,
    });
    posts.push({
      postId: `t-${idx}`,
      variantId: 'treatA',
      publishedAt: d,
      efficiencySavesShare: treatVals[idx]!,
      efficiencySharesOnly: treatVals[idx]! * 0.5,
    });
  });

  return {
    experimentId: 'exp-1',
    controlVariantId: 'control',
    variantIds: ['control', 'treatA'],
    posts,
    tasteByVariant: {
      control: { acceptRate: 0.80, meanRGrade: 0.40 },
      treatA: { acceptRate: 0.75, meanRGrade: 0.35 },
    },
  };
}

test('mannWhitneyUOneSided and holmBonferroni produce exact and monotonic results', () => {
  const exact = mannWhitneyUOneSided([10, 11, 12, 13, 14, 15, 16, 17], [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.equal(exact.method, 'exact');
  assert.equal(exact.u, 64);
  assert.ok(Math.abs(exact.pValue - 1 / 12870) < 1e-7);

  // Ties fall back to tie-corrected normal approximation
  const tied = mannWhitneyUOneSided([5, 5, 6, 6, 7, 7, 8, 8], [1, 1, 2, 2, 3, 3, 4, 4]);
  assert.equal(tied.method, 'normal_approx');
  assert.ok(tied.pValue < 0.001);

  // Identical arrays -> p = 1.0
  const identical = mannWhitneyUOneSided([1, 1, 1, 1], [1, 1, 1, 1]);
  assert.equal(identical.pValue, 1.0);

  // Holm-Bonferroni adjustment
  const adj = holmBonferroni([0.04, 0.01, 0.06]);
  // Sorted: 0.01 (*3 = 0.03), 0.04 (*2 = 0.08), 0.06 (*1 = 0.06 -> monotonic max 0.08)
  assert.deepEqual(adj, [0.08, 0.03, 0.08]);
});

test('Proof Law passes when all 6 conditions hold and fails individually on each condition 1..6', () => {
  // All 6 pass
  const basePass = evaluateExperimentProof(makePassingProofInput());
  assert.equal(basePass.passed, true);
  assert.equal(basePass.winnerVariantId, 'treatA');
  assert.equal(basePass.formulaUsed, 'v1_saves_share');
  for (const cond of Object.values(basePass.conditions)) {
    assert.equal(cond.passed, true);
  }

  // Condition 1 fail: < 8 posts in treatment
  const failC1Input = makePassingProofInput();
  failC1Input.posts = failC1Input.posts.filter((p) => p.postId !== 't-7');
  const failC1 = evaluateExperimentProof(failC1Input);
  assert.equal(failC1.passed, false);
  assert.equal(failC1.conditions.c1_sampleSize.passed, false);

  // Condition 2 fail: all 8 posts crammed into 1 ISO week
  const failC2Input = makePassingProofInput();
  failC2Input.posts = failC2Input.posts.map((p) => ({
    ...p,
    publishedAt: '2026-11-18T12:00:00Z',
  }));
  const failC2 = evaluateExperimentProof(failC2Input);
  assert.equal(failC2.passed, false);
  assert.equal(failC2.conditions.c1_sampleSize.passed, true);
  assert.equal(failC2.conditions.c2_isoWeeks.passed, false);

  // Condition 3 fail: median lift < 1.25x (even if every treatment > every control slightly)
  const failC3Input = makePassingProofInput();
  failC3Input.posts = failC3Input.posts.map((p) =>
    p.variantId === 'treatA'
      ? { ...p, efficiencySavesShare: (p.efficiencySavesShare ?? 0) * 0.56 } // ~1.12x lift
      : p,
  );
  const failC3 = evaluateExperimentProof(failC3Input);
  assert.equal(failC3.passed, false);
  assert.equal(failC3.conditions.c1_sampleSize.passed, true);
  assert.equal(failC3.conditions.c2_isoWeeks.passed, true);
  assert.equal(failC3.conditions.c3_effectLift.passed, false);

  // Condition 4 fail: treatment crushes week 1 but loses week 2
  const failC4Input = makePassingProofInput();
  failC4Input.posts = failC4Input.posts.map((p) => {
    const idx = Number(p.postId.split('-')[1]);
    if (p.variantId === 'treatA' && idx >= 4) {
      return { ...p, efficiencySavesShare: 0.015 }; // loses week 2
    }
    if (p.variantId === 'treatA' && idx < 4) {
      return { ...p, efficiencySavesShare: 0.12 }; // huge week 1 so overall median >= 1.25x
    }
    return p;
  });
  const failC4 = evaluateExperimentProof(failC4Input);
  assert.equal(failC4.passed, false);
  assert.equal(failC4.conditions.c4_weeklyConsistency.passed, false);

  // Condition 5a fail: survivorship / accept rate drops > 15pp below control
  const failC5aInput = makePassingProofInput();
  failC5aInput.tasteByVariant = {
    control: { acceptRate: 0.80, meanRGrade: 0.40 },
    treatA: { acceptRate: 0.60, meanRGrade: 0.40 }, // 20pp drop > 15pp
  };
  const failC5a = evaluateExperimentProof(failC5aInput);
  assert.equal(failC5a.passed, false);
  assert.equal(failC5a.conditions.c5_survivorshipTaste.passed, false);

  // Condition 5b fail: mean r_grade drops > 0.25 below control
  const failC5bInput = makePassingProofInput();
  failC5bInput.tasteByVariant = {
    control: { acceptRate: 0.80, meanRGrade: 0.40 },
    treatA: { acceptRate: 0.78, meanRGrade: 0.10 }, // 0.30 drop > 0.25
  };
  const failC5b = evaluateExperimentProof(failC5bInput);
  assert.equal(failC5b.passed, false);
  assert.equal(failC5b.conditions.c5_survivorshipTaste.passed, false);

  // Condition 6 fail via Holm-Bonferroni multi-arm adjustment:
  // A borderline treatment arm has raw p ~ 0.041 (< 0.10 unadjusted),
  // but with 3 treatment arms Holm-Bonferroni multiplies smallest p by 3 -> ~0.124 >= 0.10!
  const multiArmInput = makePassingProofInput();
  const cVals = [0.010, 0.012, 0.020, 0.022, 0.011, 0.013, 0.026, 0.060];
  const t1Vals = [0.014, 0.025, 0.030, 0.032, 0.015, 0.028, 0.034, 0.036]; // beats median >= 1.25x in both weeks, raw p ~ 0.041
  const t2Vals = [0.010, 0.011, 0.012, 0.013, 0.010, 0.011, 0.012, 0.013];
  const t3Vals = [0.009, 0.010, 0.011, 0.012, 0.009, 0.010, 0.011, 0.012];
  const dates = [
    '2026-11-16T12:00:00Z', '2026-11-17T12:00:00Z', '2026-11-18T12:00:00Z', '2026-11-19T12:00:00Z',
    '2026-11-23T12:00:00Z', '2026-11-24T12:00:00Z', '2026-11-25T12:00:00Z', '2026-11-26T12:00:00Z',
  ];
  multiArmInput.variantIds = ['control', 'treat1', 'treat2', 'treat3'];
  multiArmInput.tasteByVariant = {
    control: { acceptRate: 0.8, meanRGrade: 0.4 },
    treat1: { acceptRate: 0.8, meanRGrade: 0.4 },
    treat2: { acceptRate: 0.8, meanRGrade: 0.4 },
    treat3: { acceptRate: 0.8, meanRGrade: 0.4 },
  };
  multiArmInput.posts = dates.flatMap((d, idx) => [
    { postId: `mc-${idx}`, variantId: 'control', publishedAt: d, efficiencySavesShare: cVals[idx]! },
    { postId: `mt1-${idx}`, variantId: 'treat1', publishedAt: d, efficiencySavesShare: t1Vals[idx]! },
    { postId: `mt2-${idx}`, variantId: 'treat2', publishedAt: d, efficiencySavesShare: t2Vals[idx]! },
    { postId: `mt3-${idx}`, variantId: 'treat3', publishedAt: d, efficiencySavesShare: t3Vals[idx]! },
  ]);
  const multiRes = evaluateExperimentProof(multiArmInput);
  const arm1 = multiRes.armResults.find((a) => a.variantId === 'treat1')!;
  assert.ok(arm1.rawPValue !== null && arm1.rawPValue < 0.10, `expected rawP < 0.10, got ${arm1.rawPValue}`);
  assert.ok(arm1.adjustedPValue !== null && arm1.adjustedPValue >= 0.10, `expected Holm-Bonferroni adjP >= 0.10, got ${arm1.adjustedPValue}`);
  assert.equal(arm1.conditions.c6_mannWhitneyHolm.passed, false);
  assert.equal(multiRes.passed, false);
});

test('validateSoftRulePatch refuses hard rules & hard ceilings; applySoftRulePatch & revertSoftRulePatch preserve previous_payload', async () => {
  const hardRule: RuleRowLike = {
    code: 'hard.pitch_shift_ceiling',
    kind: 'hard',
    payload: { max_semitones: 3 },
  };
  assert.equal(validateSoftRulePatch(hardRule, { max_semitones: 4 }).valid, false);

  const softPitch: RuleRowLike = {
    code: 'soft.pitch_shift_semitones',
    kind: 'soft',
    payload: { max: 2, owned_max: 1 },
  };
  assert.equal(validateSoftRulePatch(softPitch, { max: 4 }).valid, false); // exceeds pitch_shift_ceiling=3
  assert.equal(validateSoftRulePatch(softPitch, { max: 3 }).valid, true);

  const softStretch: RuleRowLike = {
    code: 'soft.max_stretch_pct',
    kind: 'soft',
    payload: { max_stretch_pct: 12 },
  };
  assert.equal(validateSoftRulePatch(softStretch, { max_stretch_pct: 16 }).valid, false); // exceeds stretch_ceiling=15
  assert.equal(validateSoftRulePatch(softStretch, { max_stretch_pct: 14 }).valid, true);

  // Stateful DB stub verifying previous_payload round-trip
  const ruleState: RuleRowLike = {
    id: 'rule-1',
    code: 'soft.max_stretch_pct',
    kind: 'soft',
    payload: { max_stretch_pct: 12 },
    previous_payload: null,
  };
  const pool = createStubDbPool((sql, values) => {
    if (sql.includes('SELECT id, code, kind, payload, previous_payload')) {
      return { rows: [{ ...ruleState }] };
    }
    if (sql.includes('SET previous_payload     = payload')) {
      ruleState.previous_payload = { ...ruleState.payload };
      ruleState.payload = JSON.parse(values?.[1] as string);
      return {
        rows: [{ previous_payload: ruleState.previous_payload, payload: ruleState.payload }],
        rowCount: 1,
      };
    }
    if (sql.includes('SET payload              = previous_payload')) {
      ruleState.payload = { ...(ruleState.previous_payload ?? {}) };
      ruleState.previous_payload = null;
      return { rows: [{ payload: ruleState.payload }], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  });

  const applied = await applySoftRulePatch(
    pool,
    'soft.max_stretch_pct',
    { max_stretch_pct: 14 },
    'lesson-1',
  );
  assert.deepEqual(applied.previousPayload, { max_stretch_pct: 12 });
  assert.deepEqual(applied.newPayload, { max_stretch_pct: 14 });

  const reverted = await revertSoftRulePatch(pool, 'soft.max_stretch_pct', 'lesson-1');
  assert.equal(reverted.reverted, true);
  assert.deepEqual(reverted.restoredPayload, { max_stretch_pct: 12 });
  assert.deepEqual(ruleState.payload, { max_stretch_pct: 12 });
});

// ---------------------------------------------------------------------------
// 4. Nightly Rollup (confidence_applied_at watermark) & Monthly Hygiene
// ---------------------------------------------------------------------------

test('nightly_rollup uses confidence_applied_at watermark to prevent double-counting and detects >= 6/8 contradictions', async () => {
  const apps = [
    {
      application_id: 'app-1',
      lesson_id: 'lesson-1',
      outcome_success: true,
      confidence_applied_at: null as string | null,
    },
  ];
  let lessonConfidence = 0.5;
  let lessonStatus = 'probation';
  let contradictionInserted = false;
  let challengeExpInserted = false;
  let workItemInserted = false;
  let empiricalCardInserted = false;

  const pool = createStubDbPool((sql, values) => {
    if (sql.includes('FROM lesson_applications la') && sql.includes('confidence_applied_at IS NULL')) {
      return {
        rows: apps
          .filter((a) => a.confidence_applied_at === null)
          .map((a) => ({
            ...a,
            confidence: lessonConfidence,
            supporting_post_count: 0,
          })),
      };
    }
    if (sql.includes('UPDATE lesson_applications') && sql.includes('SET confidence_applied_at')) {
      const target = apps.find((a) => a.application_id === values?.[0] && a.confidence_applied_at === null);
      if (!target) return { rows: [], rowCount: 0 };
      target.confidence_applied_at = values?.[1] as string;
      return { rows: [{ id: target.application_id }], rowCount: 1 };
    }
    if (sql.includes('UPDATE lessons') && sql.includes('supporting_post_count + 1')) {
      lessonConfidence = Number(values?.[1]);
      return { rows: [], rowCount: 1 };
    }
    if (sql.includes("WHERE status IN ('probation', 'proven')")) {
      return {
        rows: [{ id: 'lesson-2', statement: 'Test lesson', status: 'proven', scope_genre_id: null }],
      };
    }
    if (sql.includes('SELECT outcome_success') && sql.includes('LIMIT 8')) {
      // 6 failures out of 8 -> triggers contradiction
      return {
        rows: [false, false, false, false, false, false, true, true].map((ok) => ({
          outcome_success: ok,
        })),
      };
    }
    if (sql.includes('INSERT INTO learning_contradictions')) {
      contradictionInserted = true;
      return { rows: [], rowCount: 1 };
    }
    if (sql.includes("SET status     = 'challenged'")) {
      lessonStatus = 'challenged';
      return { rows: [], rowCount: 1 };
    }
    if (sql.includes('INSERT INTO experiments')) {
      challengeExpInserted = true;
      return { rows: [{ id: 'exp-challenge-1' }], rowCount: 1 };
    }
    if (sql.includes('INSERT INTO work_items')) {
      workItemInserted = true;
      return { rows: [], rowCount: 1 };
    }
    if (sql.includes('HAVING COUNT(*) >= 50')) {
      return {
        rows: [
          {
            genre_id: 'genre-bh',
            sample_size: 55,
            bpm_p05: 124,
            bpm_p50: 126,
            bpm_p95: 128,
            top_keys: ['5A', '6A'],
          },
        ],
      };
    }
    if (sql.includes('INSERT INTO genre_cards')) {
      empiricalCardInserted = true;
      return { rows: [], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  });

  const handler = createNightlyRollupHandler({
    pool,
    logger: silentLogger,
    now: () => new Date('2026-12-02T09:00:00Z'), // Wednesday (skips Sunday proof eval)
  });

  const firstRun = (await handler(makeJobContext('nightly_rollup'))) as Record<string, unknown>;
  assert.equal(firstRun.confidenceApplicationsProcessed, 1);
  assert.equal(lessonConfidence, 0.55); // 0.5 + 0.1 * (1 - 0.5)
  assert.equal(contradictionInserted, true);
  assert.equal(lessonStatus, 'challenged');
  assert.equal(challengeExpInserted, true);
  assert.equal(workItemInserted, true);
  assert.equal(empiricalCardInserted, true);
  assert.equal(computeEmpiricalGenreConfidence(50), 0.9); // min(0.9, 0.35 + 0.55)

  // Second immediate run MUST NOT double-count app-1 because confidence_applied_at is stamped
  const secondRun = (await handler(makeJobContext('nightly_rollup'))) as Record<string, unknown>;
  assert.equal(secondRun.confidenceApplicationsProcessed, 0);
  assert.equal(lessonConfidence, 0.55);
});

test('monthly_hygiene decays unconfirmed lessons > 30d, applies transitions, and deletes orphan embeddings', async () => {
  // Pure decision checks
  assert.deepEqual(
    evaluateMonthlyLessonDecay({
      status: 'proven',
      confidence: 0.52,
      unconfirmedOver30Days: true,
      probationDaysElapsed: 60,
    }),
    { decayedConfidence: 0.468, nextStatus: 'challenged', reason: 'proven_below_0_50' },
  );
  assert.deepEqual(
    evaluateMonthlyLessonDecay({
      status: 'probation',
      confidence: 0.21,
      unconfirmedOver30Days: true,
      probationDaysElapsed: 45,
    }),
    { decayedConfidence: 0.189, nextStatus: 'retired', reason: 'probation_below_0_20' },
  );
  assert.deepEqual(
    evaluateMonthlyLessonDecay({
      status: 'probation',
      confidence: 0.65,
      unconfirmedOver30Days: false,
      probationDaysElapsed: 95,
    }),
    { decayedConfidence: 0.65, nextStatus: 'retired', reason: 'probation_over_90d' },
  );

  let orphanDeleteCalled = false;
  const pool = createStubDbPool((sql, values) => {
    if (sql.includes("WHERE status IN ('probation', 'proven')")) {
      return {
        rows: [
          {
            id: 'l-proven',
            statement: 'Old proven lesson',
            status: 'proven',
            confidence: 0.52,
            scope_genre_id: null,
            last_confirmed_at: '2026-10-01T00:00:00Z',
            approved_at: '2026-08-01T00:00:00Z',
            created_at: '2026-08-01T00:00:00Z',
          },
          {
            id: 'l-prob-old',
            statement: 'Expired probation lesson',
            status: 'probation',
            confidence: 0.55,
            scope_genre_id: null,
            last_confirmed_at: '2026-11-25T00:00:00Z',
            approved_at: '2026-08-01T00:00:00Z',
            created_at: '2026-08-01T00:00:00Z',
          },
        ],
      };
    }
    if (sql.includes('FOR UPDATE') && sql.includes('FROM lessons')) {
      const id = String(values?.[0]);
      return { rows: [{ id, statement: 'Fixture', status: id === 'l-proven' ? 'proven' : 'probation',
        confidence: id === 'l-proven' ? 0.52 : 0.55, scope_genre_id: null,
        last_confirmed_at: id === 'l-proven' ? '2026-10-01T00:00:00Z' : '2026-11-25T00:00:00Z',
        approved_at: '2026-08-01T00:00:00Z', created_at: '2026-08-01T00:00:00Z', last_decay_period: null }] };
    }
    if (sql.includes('DELETE FROM embedding_registry')) {
      orphanDeleteCalled = true;
      return { rows: [{ id: 'emb-orphan-1' }, { id: 'emb-orphan-2' }], rowCount: 2 };
    }
    if (sql.includes('INSERT INTO experiments')) {
      return { rows: [{ id: 'exp-ch-2' }], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  });

  const handler = createMonthlyHygieneHandler({
    pool,
    logger: silentLogger,
    now: () => new Date('2026-12-01T10:00:00Z'),
  });
  const res = (await handler(makeJobContext('monthly_hygiene'))) as Record<string, unknown>;
  assert.equal(res.lessonsDecayed, 1);
  assert.equal(res.lessonsChallenged, 1);
  assert.equal(res.lessonsRetired, 1);
  assert.equal(res.orphanedEmbeddingsDeleted, 2);
  assert.equal(orphanDeleteCalled, true);
});

// ---------------------------------------------------------------------------
// 5. Weekly Lesson Synthesis (strict validation + fail-soft Sunday Scoreboard)
// ---------------------------------------------------------------------------

test('parseAndValidateLessonProposals rejects missing evidence_refs, hard rules, and > 5 proposals', async () => {
  const realFeedbackId = 'aaaaaaaa-1111-4111-8111-111111111111';
  const fakePostId = 'bbbbbbbb-2222-4222-8222-222222222222';

  const pool = createStubDbPool((sql, values) => {
    if (sql.includes('FROM feedback_events WHERE id = $1')) {
      return { rows: values?.[0] === realFeedbackId ? [{ id: realFeedbackId }] : [] };
    }
    if (sql.includes('FROM posts WHERE id = $1')) {
      return { rows: [] };
    }
    if (sql.includes('FROM rules') && sql.includes('WHERE code = $1')) {
      if (values?.[0] === 'hard.pitch_shift_ceiling') {
        return { rows: [{ code: 'hard.pitch_shift_ceiling', kind: 'hard', payload: { max_semitones: 3 } }] };
      }
      if (values?.[0] === 'soft.max_stretch_pct') {
        return { rows: [{ code: 'soft.max_stretch_pct', kind: 'soft', payload: { max_stretch_pct: 12 } }] };
      }
    }
    return { rows: [] };
  });

  const raw = JSON.stringify({
    proposals: [
      {
        statement: 'Valid soft-rule lesson backed by real curator feedback.',
        scope: 'genre',
        evidence_refs: [{ ref_type: 'feedback', ref_id: realFeedbackId }],
        rule_code: 'soft.max_stretch_pct',
        rule_patch: { max_stretch_pct: 13 },
      },
      {
        statement: 'Hallucinated evidence ref lesson should be rejected.',
        scope: 'genre',
        evidence_refs: [{ ref_type: 'post', ref_id: fakePostId }],
      },
      {
        statement: 'Hard-rule patch attempt must be rejected.',
        scope: 'genre',
        evidence_refs: [{ ref_type: 'feedback', ref_id: realFeedbackId }],
        rule_code: 'hard.pitch_shift_ceiling',
        rule_patch: { max_semitones: 4 },
      },
    ],
  });

  const validated = await parseAndValidateLessonProposals(pool, raw, { allowPostEvidence: true });
  assert.equal(validated.validProposals.length, 1);
  assert.equal(validated.rejectedProposals.length, 2);

  // > 5 proposals throws schema error
  const sixProposals = JSON.stringify({
    proposals: Array.from({ length: 6 }, (_, i) => ({
      statement: `Proposal number ${i + 1} with enough length`,
      evidence_refs: [{ ref_type: 'feedback', ref_id: realFeedbackId }],
    })),
  });
  await assert.rejects(() => parseAndValidateLessonProposals(pool, sixProposals));
});

test('createLessonSynthesisHandler fails soft on LLM error and still posts Sunday Scoreboard with exploration warning', async () => {
  assert.ok(evaluateExplorationShareWarning(0.05, 40)?.includes('outside target 10–25%'));
  assert.ok(evaluateExplorationShareWarning(0.30, 40)?.includes('outside target 10–25%'));
  assert.equal(evaluateExplorationShareWarning(0.175, 40), null);

  const posted: Array<{ channel: string; text: string }> = [];
  const pool = createStubDbPool((sql) => {
    if (sql.includes('FROM planning_sessions') && sql.includes('LIMIT 40')) {
      return { rows: [{ total: 40, explored: 2 }] }; // 5% -> triggers warning!
    }
    if (sql.includes('FROM official_sounds')) {
      return { rows: [{ live_count: 2 }] }; // < 3 -> triggers buffer warning!
    }
    if (sql.includes('FROM cost_daily')) {
      return { rows: [{ week_usd: 18.5, month_usd: 92.25 }] };
    }
    if (sql.includes('INSERT INTO ops_incidents')) {
      return { rows: [{ id: 'inc-llm-1' }], rowCount: 1 };
    }
    return { rows: [] };
  });

  const failingLlm: OpsLlmClient = {
    async complete() {
      throw new Error('Gateway 503 upstream timeout');
    },
  };

  const handler = createLessonSynthesisHandler({
    pool,
    llmClient: failingLlm,
    logger: silentLogger,
    slack: {
      async postMessage(msg) {
        posted.push({ channel: msg.channel, text: msg.text });
      },
    },
    brainChannel: 'C_BRAIN',
    lessonModel: 'anthropic/claude-sonnet-4-5',
    now: () => new Date('2026-12-06T23:00:00Z'),
  });

  const res = (await handler(makeJobContext('lesson_synthesis'))) as Record<string, unknown>;
  assert.equal(res.llmFailed, true);
  assert.equal(res.proposalsInserted, 0);
  assert.equal(posted.length, 1);
  assert.equal(posted[0]!.channel, 'C_BRAIN');
  assert.ok(posted[0]!.text.includes('WFDJ Sunday Scoreboard'));
  assert.ok(posted[0]!.text.includes('outside target 10–25%'));
  assert.ok(posted[0]!.text.includes('Live Official Sound buffer is 2'));
});

// ---------------------------------------------------------------------------
// 6. Training-Pure Dataset Exports (single-v & curator/collaborator purity)
// ---------------------------------------------------------------------------

test('normalizeSemverTag fixes double-v bug and rejects invalid semver', () => {
  assert.deepEqual(normalizeSemverTag('v0.1.0'), {
    semver: '0.1.0',
    versionLabel: 'v0.1.0',
    r2Prefix: 'datasets/v0.1.0/',
  });
  assert.deepEqual(normalizeSemverTag('0.1.0'), {
    semver: '0.1.0',
    versionLabel: 'v0.1.0',
    r2Prefix: 'datasets/v0.1.0/',
  });
  assert.throws(() => normalizeSemverTag('vv0.1.0'));
  assert.throws(() => normalizeSemverTag('not-a-semver'));
});

test('runDatasetExport enforces strict curator/collaborator purity (never mixes crowd) and writes single-v SHA-256 manifest', async () => {
  assert.throws(() => assertTrainingPurity([{ actor_type: 'crowd' }]));

  const mediaStore = new MemoryMediaStore();
  const recordedExports: Array<Record<string, unknown>> = [];
  let tasteSnapshotInserted = false;

  const pool = createStubDbPool((sql, values) => {
    // Deliberately return a mix of curator, collaborator, AND crowd rows from stub DB
    // to prove defense-in-depth filtering strips crowd rows even beyond SQL WHERE clauses.
    if (sql.includes('AS brief_family')) {
      return {
        rows: [
          {
            generation_id: 'gen-1',
            brief_family: 'L1_bass_house',
            actor_type: 'curator',
            actor_id: 'U_BRYSON',
            overall: 5,
            decision: 'accept',
            master_club_uri: 'r2://wfdj-media/gen/1/club.wav',
            master_stream_uri: null,
            template_rpp: 'BassHouse_126.rpp',
            bpm: 126,
            camelot: '5A',
            commercial_track: 'research_only',
            created_at: '2026-12-01T12:00:00Z',
          },
          {
            generation_id: 'gen-2',
            brief_family: 'L1_bass_house',
            actor_type: 'collaborator',
            actor_id: 'U_GRAYSON',
            overall: 2,
            decision: 'reject',
            master_club_uri: 'r2://wfdj-media/gen/2/club.wav',
            master_stream_uri: null,
            template_rpp: 'BassHouse_126.rpp',
            bpm: 126,
            camelot: '5A',
            commercial_track: 'research_only',
            created_at: '2026-12-01T12:10:00Z',
          },
          {
            generation_id: 'gen-crowd',
            brief_family: 'L1_bass_house',
            actor_type: 'crowd',
            actor_id: 'tiktok_fan',
            overall: 1,
            decision: 'reject',
            master_club_uri: 'r2://wfdj-media/gen/c/club.wav',
            master_stream_uri: null,
            template_rpp: 'BassHouse_126.rpp',
            bpm: 126,
            camelot: '5A',
            commercial_track: 'research_only',
            created_at: '2026-12-01T12:20:00Z',
          },
        ],
      };
    }
    if (sql.includes('AS feedback_event_id')) {
      return {
        rows: [
          {
            feedback_event_id: 'fe-1',
            target_type: 'song',
            target_id: 'song-1',
            actor_type: 'curator',
            actor_id: 'U_BRYSON',
            hook_strength: 5,
            dancefloor_energy: 5,
            brand_fit: 5,
            release_ready: false,
            overall: 5,
            decision: 'accept',
            note: 'Huge bass drop',
            bpm: 126,
            camelot: '5A',
            commercial_track: 'research_only',
            audio_uri: 'r2://wfdj-media/masters/song-1.flac',
            created_at: '2026-12-01T12:00:00Z',
          },
          {
            feedback_event_id: 'fe-crowd',
            target_type: 'song',
            target_id: 'song-2',
            actor_type: 'crowd',
            actor_id: 'crowd_user',
            hook_strength: 1,
            dancefloor_energy: 1,
            brand_fit: 1,
            release_ready: false,
            overall: 1,
            decision: 'reject',
            note: 'Crowd noise',
            bpm: 140,
            camelot: '6A',
            commercial_track: 'research_only',
            audio_uri: 'r2://wfdj-media/masters/song-2.flac',
            created_at: '2026-12-01T12:05:00Z',
          },
        ],
      };
    }
    if (sql.includes('FROM library_assets la')) {
      return {
        rows: [
          {
            library_asset_id: 'la-1',
            kind: 'drop',
            storage_uri: 'r2://wfdj-media/slices/la-1.flac',
            inst_storage_uri: null,
            bpm: 140,
            camelot: '6A',
            bars: 8,
            commercial_track: 'research_only',
            actor_type: 'curator',
            actor_id: 'U_BRYSON',
            descriptor_text: 'Half-time riddim drop',
          },
          {
            library_asset_id: 'la-crowd',
            kind: 'drop',
            storage_uri: 'r2://wfdj-media/slices/la-crowd.flac',
            inst_storage_uri: null,
            bpm: 140,
            camelot: '6A',
            bars: 8,
            commercial_track: 'research_only',
            actor_type: 'crowd',
            actor_id: 'crowd_user',
            descriptor_text: 'Should be excluded',
          },
        ],
      };
    }
    if (sql.includes('FROM lessons l')) {
      return {
        rows: [
          {
            lesson_id: 'les-1',
            statement: '2-bar owned reveal outperforms 1-bar',
            scope: 'hook',
            status: 'proven',
            confidence: 0.8,
            supporting_post_count: 10,
            distinct_weeks_confirmed: 3,
            application_id: 'la-app-1',
            outcome_success: true,
            applied_at: '2026-12-01T12:00:00Z',
            outcome_linked_at: '2026-12-04T12:00:00Z',
          },
        ],
      };
    }
    if (sql.includes('INSERT INTO dataset_exports')) {
      recordedExports.push({
        version_label: values?.[0],
        drive_path: values?.[1],
        actor_filter: values?.[2],
        checksum: values?.[4],
      });
      return { rows: [{ id: 'export-1' }], rowCount: 1 };
    }
    if (sql.includes('INSERT INTO taste_snapshots')) {
      tasteSnapshotInserted = true;
      return { rows: [], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  });

  const res = await runDatasetExport(
    { pool, mediaStore, logger: silentLogger, privateBucket: 'wfdj-private' },
    'v0.1.0',
  );

  assert.equal(res.versionLabel, 'v0.1.0');
  assert.equal(res.r2BaseUri, 'r2://wfdj-private/datasets/v0.1.0/');
  assert.equal(res.manifestUri, 'r2://wfdj-private/datasets/v0.1.0/manifest.json');
  assert.equal(res.rowCounts.preferences, 1); // only gen-1 vs gen-2, crowd excluded!
  assert.equal(res.rowCounts.accept_reject, 1); // crowd excluded!
  assert.equal(res.rowCounts.audio_pairs, 1); // crowd excluded!
  assert.equal(res.rowCounts.lesson_outcomes, 1);
  assert.equal(tasteSnapshotInserted, true);
  assert.equal(recordedExports[0]?.drive_path, 'r2://wfdj-private/datasets/v0.1.0/');

  // Verify actual R2 object bytes match SHA-256 and contain zero 'crowd'
  const arBytes = await mediaStore.get('r2://wfdj-private/datasets/v0.1.0/accept_reject.jsonl');
  assert.equal(sha256Hex(arBytes), res.manifests.accept_reject.sha256);
  assert.ok(!arBytes.toString('utf8').includes('crowd'));

  const prefBytes = await mediaStore.get('r2://wfdj-private/datasets/v0.1.0/preferences.jsonl');
  assert.ok(!prefBytes.toString('utf8').includes('gen-crowd'));
});

// ---------------------------------------------------------------------------
// 7. Direct-Conn `backup_dump` & Dual-Key OAuth Token Rotation
// ---------------------------------------------------------------------------

test('buildPgDumpBackupPlan enforces direct URL, --format=custom --enable-row-security, age -r, and 35/12 pruning', async () => {
  // Pooled URLs must be rejected
  assert.throws(() =>
    assertDirectDatabaseUrl('postgresql://wfdj_app:pw@ep-cool-pooler.us-east-2.aws.neon.tech/wfdj'),
  );
  assert.throws(() =>
    assertDirectDatabaseUrl('postgresql://wfdj_app:pw@ep-cool.us-east-2.aws.neon.tech/wfdj?pgbouncer=true'),
  );

  const directUrl = 'postgresql://wfdj_app:pw@ep-cool.us-east-2.aws.neon.tech/wfdj?sslmode=require';
  const agePubKey = 'age1ql3z7hjy54pw3hyww5ayyfg7zqgvc7w3j2elw8zmrj2kg5sfn9aqmcac8p';

  const plan = buildPgDumpBackupPlan(
    {
      DATABASE_URL_APP_DIRECT: directUrl,
      BACKUP_AGE_PUBLIC_KEY: agePubKey,
      R2_BUCKET_PRIVATE: 'wfdj-private',
      WFDJ_STUB: false,
    },
    '2026-12-01',
  );

  assert.equal(plan.pgDumpBin, 'pg_dump');
  assert.ok(plan.pgDumpArgs.includes('--format=custom'));
  assert.ok(plan.pgDumpArgs.includes('--enable-row-security'));
  assert.ok(plan.pgDumpArgs.includes(directUrl));
  assert.equal(plan.ageBin, 'age');
  assert.deepEqual(plan.ageArgs, ['-r', agePubKey]);
  assert.equal(plan.r2DailyUri, 'r2://wfdj-private/backups/2026-12-01/wfdj-2026-12-01.dump.age');
  assert.equal(plan.r2MonthlyUri, 'r2://wfdj-private/backups/monthly/2026-12/wfdj-2026-12-01.dump.age');

  // Seed 38 daily backups and 14 monthly backups into MemoryMediaStore and run backup_dump handler
  const mediaStore = new MemoryMediaStore();
  for (let i = 1; i <= 37; i += 1) {
    const d = new Date(Date.UTC(2026, 9, 1 + i));
    const ds = d.toISOString().slice(0, 10);
    await mediaStore.put(`r2://wfdj-private/backups/${ds}/wfdj-${ds}.dump.age`, `old-${ds}`);
  }
  for (let m = 1; m <= 13; m += 1) {
    const year = m <= 12 ? 2025 : 2026;
    const month = String(((m - 1) % 12) + 1).padStart(2, '0');
    await mediaStore.put(
      `r2://wfdj-private/backups/monthly/${year}-${month}/wfdj-${year}-${month}-01.dump.age`,
      `monthly-${year}-${month}`,
    );
  }

  let capturedPlan: unknown = null;
  const handler = createBackupDumpHandler({
    pool: createStubDbPool(),
    mediaStore,
    cfg: {
      DATABASE_URL_APP_DIRECT: directUrl,
      BACKUP_AGE_PUBLIC_KEY: agePubKey,
      R2_BUCKET_PRIVATE: 'wfdj-private',
      WFDJ_STUB: false,
    },
    logger: silentLogger,
    execBackupPipeline: async (p) => {
      capturedPlan = p;
      return Buffer.from('AGE-ENCRYPTED-CUSTOM-DUMP-BYTES', 'utf8');
    },
    now: () => new Date('2026-12-01T08:00:00Z'),
  });

  const result = (await handler(makeJobContext('backup_dump'))) as Record<string, unknown>;
  assert.ok(capturedPlan);
  assert.equal(result.r2DailyUri, 'r2://wfdj-private/backups/2026-12-01/wfdj-2026-12-01.dump.age');
  assert.equal(result.r2MonthlyUri, 'r2://wfdj-private/backups/monthly/2026-12/wfdj-2026-12-01.dump.age');
  // 37 existing + 1 new = 38 daily -> 3 deleted (keep 35)
  assert.equal(result.deletedDailyCount, 3);
  // 13 existing + 1 new = 14 monthly -> 2 deleted (keep 12)
  assert.equal(result.deletedMonthlyCount, 2);

  const pruneAgain = await pruneOldBackups(mediaStore, 'wfdj-private');
  assert.equal(pruneAgain.keptDailyDates.length, 35);
  assert.equal(pruneAgain.keptMonthlyMonths.length, 12);
  assert.equal(pruneAgain.deletedDailyUris.length, 0);
  assert.equal(pruneAgain.deletedMonthlyUris.length, 0);
});

test('rotateOAuthTokensEncryption re-encrypts all oauth_tokens in one transaction and logs collab_events audit', async () => {
  const prevKey = randomBytes(32).toString('base64');
  const newKey = randomBytes(32).toString('base64');

  const table: Array<{
    provider: OAuthProvider;
    access_token_enc: Buffer;
    refresh_token_enc: Buffer | null;
  }> = [
    {
      provider: 'soundcloud',
      access_token_enc: encryptToken('sc_access_secret_123', 'soundcloud', prevKey),
      refresh_token_enc: encryptToken('sc_refresh_secret_456', 'soundcloud', prevKey),
    },
    {
      provider: 'tiktok',
      access_token_enc: encryptToken('tt_access_secret_789', 'tiktok', prevKey),
      refresh_token_enc: null,
    },
  ];

  const txLog: string[] = [];
  let auditEvent: Record<string, unknown> | null = null;

  const pool = createStubDbPool((sql, values) => {
    const trimmed = sql.trim();
    if (trimmed === 'BEGIN' || trimmed === 'COMMIT' || trimmed === 'ROLLBACK') {
      txLog.push(trimmed);
      return { rows: [], rowCount: 0 };
    }
    if (sql.includes('FROM oauth_tokens') && sql.includes('FOR UPDATE')) {
      return { rows: table.map((r) => ({ ...r })) };
    }
    if (sql.includes('UPDATE oauth_tokens')) {
      const target = table.find((r) => r.provider === values?.[0]);
      if (target) {
        target.access_token_enc = values?.[1] as Buffer;
        target.refresh_token_enc = (values?.[2] as Buffer | null) ?? null;
      }
      return { rows: [], rowCount: 1 };
    }
    if (sql.includes('INSERT INTO collab_events')) {
      auditEvent = {
        actor_type: values?.[0],
        actor_id: values?.[1],
        payload: JSON.parse(values?.[2] as string),
      };
      return { rows: [], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  });

  const result = await rotateOAuthTokensEncryption(pool, newKey, prevKey, silentLogger, {
    actorType: 'curator',
    actorId: 'U_BRYSON',
  });

  assert.deepEqual(txLog, ['BEGIN', 'COMMIT']);
  assert.equal(result.rotatedCount, 2);
  assert.deepEqual(result.providers, ['soundcloud', 'tiktok']);
  assert.deepEqual(auditEvent, {
    actor_type: 'curator',
    actor_id: 'U_BRYSON',
    payload: { rotated_count: 2, providers: ['soundcloud', 'tiktok'] },
  });

  // Every token must now decrypt cleanly with newKey ALONE and fail with prevKey ALONE
  const sc = table.find((r) => r.provider === 'soundcloud')!;
  const tt = table.find((r) => r.provider === 'tiktok')!;
  assert.equal(decryptToken(sc.access_token_enc, 'soundcloud', newKey), 'sc_access_secret_123');
  assert.equal(decryptToken(sc.refresh_token_enc!, 'soundcloud', newKey), 'sc_refresh_secret_456');
  assert.equal(decryptToken(tt.access_token_enc, 'tiktok', newKey), 'tt_access_secret_789');
  assert.equal(tt.refresh_token_enc, null);

  assert.throws(() => decryptToken(sc.access_token_enc, 'soundcloud', prevKey));
  assert.throws(() => decryptToken(tt.access_token_enc, 'tiktok', prevKey));
});
