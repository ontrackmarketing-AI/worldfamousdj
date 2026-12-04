/**
 * Wave 6 test suite: Hybrid RAG Dual-Subquery Retrieval, E9 Eval Set,
 * Jev 1.14 Client (J1/J2/J4/J8), and `make_plan` 9-step handler.
 *
 * Runs 100% offline with zero network calls via deterministic stubs.
 */

import assert from 'node:assert/strict';
import { dirname, resolve } from 'node:path';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import type pg from 'pg';
import {
  ASSETS_HYBRID_SQL,
  E9_RECALL_GATE,
  evaluateE9Recall,
  retrieveAssets,
  retrieveKnowledge,
  rrfFuse,
} from '../../src/rag/retrieve.js';
import {
  MemoryMediaStore,
  createLogger,
  createStubDbPool,
  loadBotConfig,
  loadWorkerConfig,
  type JobRow,
  type Queryable,
} from '../../src/shared/index.js';
import { StubGeminiClient } from '../../src/worker/clients/gemini.js';
import { handleButtonAction } from '../../src/bot/actions.js';
import {
  HttpJevClient,
  JevOutageError,
  MAX_JEV_STATE_TOKENS,
  StubJevClient,
  checkAnswerabilityJ2,
  createJevToolGateEvaluator,
  estimateJevTokens,
  pickExperimentFitJ4,
  rerankAssetsJ1,
  truncateJevState,
  type J1Candidate,
} from '../../src/worker/clients/jev.js';
import {
  StubRunPodClient,
  StubTailscaleOAuthClient,
} from '../../src/worker/clients/runpod.js';
import type { EnsureGpuSessionResult, GpuSessionRow } from '../../src/worker/gpu-session.js';
import {
  createMakePlanHandler,
  claimPlanningResume,
  transitionPlanningResume,
  selectCompatibleOwnedElement,
  type MakePlanResult,
  type OwnedElementCandidate,
  type SlackCardUpdateArgs,
} from '../../src/worker/handlers/make-plan.js';
import type { JobContext } from '../../src/worker/registry.js';
import type { ToolGateRequestRow } from '../../src/worker/tool-gate-loop.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const E9_DATASET_PATH = resolve(__dirname, 'e9.jsonl');

function makeTestLogger() {
  return createLogger('test-wave6', {
    level: 'error',
    stream: () => undefined,
  });
}

function makeStubConfig() {
  return loadWorkerConfig({ WFDJ_STUB: '1' });
}

function makeJobRow(overrides: Partial<JobRow> = {}): JobRow {
  const now = new Date('2026-12-01T18:00:00Z');
  return {
    id: 'aaaaaaaa-0000-4000-8000-000000000001',
    job_type: 'make_plan',
    status: 'running',
    priority: 20,
    payload: {},
    result: null,
    error_message: null,
    fail_reason: null,
    attempts: 1,
    max_attempts: 2,
    run_on: 'ttt-ci',
    claimed_by: 'ttt-ci-1',
    claimed_at: now,
    run_after: now,
    lease_expires_at: new Date(now.getTime() + 120_000),
    heartbeat_at: now,
    progress_at: now,
    progress_note: null,
    deadline_at: new Date(now.getTime() + 120_000),
    idempotency_key: null,
    parent_job_id: null,
    gpu_session_id: null,
    slack_channel_id: 'C_STUB_GEN',
    slack_message_ts: '1700000000.000100',
    actor_type: 'curator',
    actor_id: 'U_STUB_BRYSON',
    created_at: now,
    updated_at: now,
    finished_at: null,
    ...overrides,
  };
}

function makeJobContext(pool: Queryable, job: JobRow): JobContext {
  const controller = new AbortController();
  return {
    job,
    pool,
    logger: makeTestLogger(),
    signal: controller.signal,
    progress: async () => undefined,
  };
}

// ===========================================================================
// 1. Hybrid RAG SQL Structure, Dual-Subquery & Filtering
// ===========================================================================

describe('Hybrid RAG Dual-Subquery Retrieval (src/rag/retrieve.ts)', () => {
  it('ASSETS_HYBRID_SQL includes split vec_text/vec_audio LIMIT $5, owned_element_versions, unpitched exemption, and key_confidence >= 0.15', () => {
    assert.match(ASSETS_HYBRID_SQL, /WITH eligible AS/i);
    // Library assets filters: active, audio_ready, deleted_at IS NULL, do_not_use, Gear 2 commercial_clear
    assert.match(ASSETS_HYBRID_SQL, /la\.active/);
    assert.match(ASSETS_HYBRID_SQL, /la\.audio_ready/);
    assert.match(ASSETS_HYBRID_SQL, /s\.deleted_at IS NULL/);
    assert.match(ASSETS_HYBRID_SQL, /do_not_use/);
    assert.match(ASSETS_HYBRID_SQL, /\$3 = 1 OR la\.commercial_track = 'commercial_clear'/);
    // Unpitched drum/fx exempt from Camelot filter; pitched requires non-null camelot & key_confidence >= 0.15
    assert.match(ASSETS_HYBRID_SQL, /la\.kind IN \('drum','fx'\)/);
    assert.match(
      ASSETS_HYBRID_SQL,
      /la\.camelot IS NOT NULL AND COALESCE\(s\.key_confidence, 1\.0\) >= 0\.15 AND la\.camelot = ANY\(\$4\)/,
    );
    // Owned element versions eligible branch (commercial_clear, originality_attested_by, MIDI or Camelot)
    assert.match(ASSETS_HYBRID_SQL, /'owned_element_versions'::text AS source_table/);
    assert.match(ASSETS_HYBRID_SQL, /oev\.commercial_track = 'commercial_clear'/);
    assert.match(ASSETS_HYBRID_SQL, /oev\.originality_attested_by IS NOT NULL/);
    assert.match(
      ASSETS_HYBRID_SQL,
      /oev\.midi_uri IS NOT NULL OR \$4::text\[\] IS NULL OR oe\.camelot = ANY\(\$4\)/,
    );
    // Two separate LIMIT $5 vector subqueries with DISTINCT ON dedupe
    assert.match(ASSETS_HYBRID_SQL, /vec_text AS \([\s\S]*DISTINCT ON \(r\.source_table, r\.source_id\)[\s\S]*r\.modality = 'text'[\s\S]*LIMIT \$5/);
    assert.match(ASSETS_HYBRID_SQL, /vec_audio AS \([\s\S]*DISTINCT ON \(r\.source_table, r\.source_id\)[\s\S]*r\.modality = 'audio'[\s\S]*LIMIT \$5/);
    // Lexical leg using search_tsv_simple & simple tsquery + RRF k=60
    assert.match(ASSETS_HYBRID_SQL, /search_tsv_simple/);
    assert.match(ASSETS_HYBRID_SQL, /websearch_to_tsquery\('simple', \$2\)/);
    assert.match(ASSETS_HYBRID_SQL, /1\.0\/\(60\+vt\.rnk\)/);
    assert.match(ASSETS_HYBRID_SQL, /1\.0\/\(60\+va\.rnk\)/);
    assert.match(ASSETS_HYBRID_SQL, /1\.0\/\(60\+lx\.rnk\)/);
  });

  it('retrieveAssets sets HNSW session params in TX and honors RAG_AUDIO_LEG=false toggle', async () => {
    const executedSql: Array<{ sql: string; values?: unknown[] }> = [];
    const pool = createStubDbPool((sql, values) => {
      executedSql.push({ sql, values });
      if (sql.includes('WITH eligible AS')) {
        return {
          rows: [
            {
              source_table: 'library_assets',
              id: '11111111-0000-4000-8000-000000000001',
              rrf: '0.032520',
              text_rnk: 1,
              audio_rnk: null,
              lex_rnk: 2,
            },
            {
              source_table: 'owned_element_versions',
              id: '22222222-0000-4000-8000-000000000001',
              rrf: '0.016129',
              text_rnk: 2,
              audio_rnk: null,
              lex_rnk: null,
            },
          ],
        };
      }
      return { rows: [] };
    });

    const gemini = new StubGeminiClient();
    const hits = await retrieveAssets(pool, {
      brief: 'rap vocal over 126 bpm bass house drop',
      gemini,
      gear: 1,
      targetCamelot: '8A',
      k: 40,
      ragAudioLeg: false,
      efSearch: 100,
    });

    assert.equal(hits.length, 2);
    assert.equal(hits[0]!.sourceTable, 'library_assets');
    assert.equal(hits[1]!.sourceTable, 'owned_element_versions');
    assert.equal(hits[0]!.audioRank, null);

    // Verify BEGIN -> SET LOCAL hnsw.ef_search = 100 -> SET LOCAL hnsw.iterative_scan = relaxed_order -> SELECT -> COMMIT
    const sqlStrings = executedSql.map((e) => e.sql);
    assert.equal(sqlStrings[0], 'BEGIN');
    assert.equal(sqlStrings[1], 'SET LOCAL hnsw.ef_search = 100');
    assert.equal(sqlStrings[2], 'SET LOCAL hnsw.iterative_scan = relaxed_order');
    assert.ok(sqlStrings[3]!.includes('WITH eligible AS'));
    assert.equal(sqlStrings[4], 'COMMIT');

    // Verify parameters: $3=gear(1), $4=allowedCamelots(array containing '8A'), $5=40, $6=false (RAG_AUDIO_LEG=false)
    const queryVals = executedSql[3]!.values!;
    assert.equal(queryVals[2], 1);
    assert.ok(Array.isArray(queryVals[3]) && (queryVals[3] as string[]).includes('8A'));
    assert.equal(queryVals[4], 40);
    assert.equal(queryVals[5], false);
  });

  it('retrieveKnowledge caps lessons at <= 8 x 300 chars, playbooks <= 6000 tokens, and loads genre_card directly', async () => {
    const longStatement = 'A'.repeat(420);
    const largeChunkBody = 'X'.repeat(12_000); // ~3,000 tokens each

    const pool = createStubDbPool((sql) => {
      if (sql.includes('FROM genre_cards gc')) {
        return {
          rows: [
            {
              id: 'gc-1',
              genre_id: 'g-bass-house',
              genre_slug: 'bass-house',
              genre_name: 'Bass House',
              version: 1,
              tempo_bpm_min: '124.00',
              tempo_bpm_max: '128.00',
              tempo_bpm_typical: '126.00',
              typical_keys: ['5A', '8A'],
              template_rpp: 'BassHouse_126.rpp',
              reference_uri: 'r2://wfdj-media/media/references/bass-house.wav',
              structure_notes: '8-bar build + 2-bar solo + 6-bar drop',
              chord_habits: { default_scale: 'phrygian' },
              drum_patterns: {},
              vocal_style: 'rap',
              mix_targets: { club_lufs_i: -7.5 },
              hook_placement: 'bar 9-10',
              confidence: '0.300',
              sample_size: 10,
              source: 'seed',
            },
          ],
        };
      }
      if (sql.includes('FROM eligible_lessons el')) {
        return {
          rows: Array.from({ length: 10 }, (_, idx) => ({
            id: `00000000-0000-4000-8000-0000000000${String(idx + 1).padStart(2, '0')}`,
            statement: idx === 0 ? longStatement : `Lesson ${idx + 1}`,
            scope: 'genre',
            scope_genre_id: 'g-bass-house',
            status: idx % 2 === 0 ? 'proven' : 'probation',
            confidence: '0.800',
            rrf: '0.03',
          })),
        };
      }
      if (sql.includes('WITH active_playbooks')) {
        return {
          rows: [
            {
              playbook_id: 'pb-1',
              code: 'reaper.safety',
              title: 'Safety',
              chunk_index: 0,
              chunk_title: 'Safety 0',
              body: largeChunkBody,
              rrf: '0.03',
            },
            {
              playbook_id: 'pb-2',
              code: 'reaper.mashup_drop',
              title: 'Mashup',
              chunk_index: 0,
              chunk_title: 'Mashup 0',
              body: largeChunkBody,
              rrf: '0.025',
            },
            {
              playbook_id: 'pb-3',
              code: 'reaper.extra_over_budget',
              title: 'Extra',
              chunk_index: 0,
              chunk_title: 'Extra 0',
              body: largeChunkBody,
              rrf: '0.02',
            },
          ],
        };
      }
      return { rows: [] };
    });

    const knowledge = await retrieveKnowledge(pool, {
      brief: 'rap vocal over bass house drop',
      gemini: new StubGeminiClient(),
      lane: 'L1',
    });

    assert.equal(knowledge.genreCard?.templateRpp, 'BassHouse_126.rpp');
    assert.equal(knowledge.lessons.length, 8);
    assert.ok(knowledge.lessons[0]!.statement.length <= 300);
    assert.ok(knowledge.playbookTokensEstimate <= 6_000);
    assert.equal(knowledge.playbooks.length, 1); // 3000 + 3000 + title slightly exceeds 6000 -> strictly enforced!
    assert.deepEqual(knowledge.playbookCodes, ['reaper.safety']);
  });

  it('rrfFuse computes k=60 reciprocal rank fusion scores cleanly', () => {
    const fused = rrfFuse([
      ['a', 'b'],
      ['b', 'c'],
    ]);
    assert.ok((fused.get('b') ?? 0) > (fused.get('a') ?? 0));
    assert.ok((fused.get('a') ?? 0) > (fused.get('c') ?? 0));
  });
});

// ===========================================================================
// 2. E9 Eval Set (tests/rag/e9.jsonl) & Recall@8 >= 0.70 Gate
// ===========================================================================

describe('E9 Retrieval Eval Set (tests/rag/e9.jsonl)', () => {
  it('scores 20 labeled briefs without exposing labels or notes to the retriever', async () => {
    // This checks scoring only; production retrieval quality needs an independently seeded corpus.
    const labels = new Map<string, string[]>(readFileSync(E9_DATASET_PATH, 'utf8').trim().split(/\r?\n/)
      .map((line) => { const row = JSON.parse(line); return [row.id, row.relevant_asset_ids]; }));
    const report = await evaluateE9Recall(E9_DATASET_PATH, (entry) => {
      assert.equal('relevant_asset_ids' in entry, false);
      assert.equal('notes' in entry, false);
      return labels.get(entry.id) ?? [];
    });
    assert.equal(report.totalBriefs, 20);
    assert.equal(report.gate, E9_RECALL_GATE);
    assert.equal(report.passed, true);
    assert.deepEqual(Object.keys(report.perLaneRecall).sort(), ['L1', 'L2', 'L3', 'L4']);
  });

  it('fails the E9 gate when retrieval returns no relevant results', async () => {
    const report = await evaluateE9Recall(E9_DATASET_PATH, () => ['unrelated']);
    assert.equal(report.passed, false);
    assert.equal(report.meanRecallAt8, 0);
  });

});

// ===========================================================================
// 3. Jev 1.14 Client, 2-Call Sequential J1->J2, J4 Outage->none, J8 Fail-Closed
// ===========================================================================

describe('Jev 1.14 Client & MVP Call Sites (src/worker/clients/jev.ts)', () => {
  it('truncates oversized state strictly below 24,000 tokens', () => {
    const hugeState = 'bass house drop '.repeat(10_000); // ~160,000 chars = ~40,000 tokens
    const prep = truncateJevState(hugeState);
    assert.equal(prep.truncated, true);
    assert.ok(prep.estimatedTokens < MAX_JEV_STATE_TOKENS);
    assert.ok(estimateJevTokens(prep.state) < MAX_JEV_STATE_TOKENS);
  });

  it('HttpJevClient retries once after 500 ms, rejects unknown IDs, simulates JEV_ENABLED=false, and writes decision_log', async () => {
    const loggedDecisions: Array<{ sql: string; values?: unknown[] }> = [];
    const db = createStubDbPool((sql, values) => {
      if (sql.includes('INSERT INTO decision_log')) {
        loggedDecisions.push({ sql, values });
        return { rows: [{ id: 'dec-1' }] };
      }
      return { rows: [] };
    });

    // 1. Retry once after 500 ms on HTTP 503 then succeed
    let attempts = 0;
    const sleeps: number[] = [];
    const client = new HttpJevClient({
      baseUrl: 'https://gateway.stub.local',
      token: 'tok_test',
      db,
      timeoutMs: 4000,
      retryDelayMs: 500,
      sleepImpl: async (ms) => {
        sleeps.push(ms);
      },
      fetchImpl: async () => {
        attempts += 1;
        if (attempts === 1) {
          return new Response('temporary 503', { status: 503 });
        }
        return new Response(
          JSON.stringify({
            answers: [{ id: 'cand-1', type: 'score', score: 0.88, candidate_id: 'cand-1' }],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      },
    });

    const okRes = await client.ask(
      'brief state',
      [{ id: 'cand-1', type: 'score', prompt: 'test', candidate_id: 'cand-1' }],
      { knownIds: ['cand-1'] },
    );
    assert.equal(attempts, 2);
    assert.deepEqual(sleeps, [500]);
    assert.equal(okRes.answers.length, 1);
    assert.equal(loggedDecisions.length, 1);
    assert.equal(loggedDecisions[0]!.values![8], false); // jev_degraded = false

    // 2. Reject unknown candidate ID as outage
    const badIdClient = new HttpJevClient({
      baseUrl: 'https://gateway.stub.local',
      token: 'tok_test',
      db,
      sleepImpl: async () => undefined,
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            answers: [{ id: 'cand-1', type: 'score', score: 0.9, candidate_id: 'UNKNOWN_ID' }],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
    });

    await assert.rejects(
      () =>
        badIdClient.ask(
          'state',
          [{ id: 'cand-1', type: 'score', prompt: 'test', candidate_id: 'cand-1' }],
          { knownIds: ['cand-1'] },
        ),
      (err: unknown) => err instanceof JevOutageError && err.reason === 'unknown_id',
    );
    assert.equal(loggedDecisions.length, 2);
    assert.equal(loggedDecisions[1]!.values![8], true); // jev_degraded = true

    // 3. JEV_ENABLED=false forces outage immediately without calling fetch
    let fetchCalled = false;
    const disabledClient = new HttpJevClient({
      baseUrl: 'https://gateway.stub.local',
      token: 'tok_test',
      enabled: false,
      db,
      fetchImpl: async () => {
        fetchCalled = true;
        return new Response('{}', { status: 200 });
      },
    });
    await assert.rejects(
      () => disabledClient.ask('state', [{ id: 'q1', type: 'noul', prompt: 'ok?' }]),
      (err: unknown) => err instanceof JevOutageError && err.reason === 'disabled',
    );
    assert.equal(fetchCalled, false);
    assert.equal(loggedDecisions.length, 3);
  });

  it('executes 2-call sequential J1 -> J2 where Call 2 sees ONLY the <= 8 candidates kept by Call 1', async () => {
    const candidates: J1Candidate[] = Array.from({ length: 12 }, (_, idx) => ({
      id: `asset-${idx + 1}`,
      text: idx < 6 ? `bass house wobble vocal drop #${idx + 1}` : `unrelated ambient drone #${idx + 1}`,
      rrf: 1 / (61 + idx),
    }));

    const jev = new StubJevClient({
      responder: (_state, questions, callIndex) => {
        if (callIndex === 0) {
          // J1: give high scores to first 6, below 0.35 threshold to last 6
          return questions.map((q) => {
            const num = Number(q.id.replace('asset-', ''));
            return {
              id: q.id,
              type: 'score' as const,
              score: num <= 6 ? 0.9 - num * 0.05 : 0.15,
              candidate_id: q.id,
            };
          });
        }
        // J2: noul answerability
        return [
          {
            id: questions[0]!.id,
            type: 'noul' as const,
            probs: { yes: 0.82, no: 0.12, unclear: 0.06 },
          },
        ];
      },
    });

    const j1 = await rerankAssetsJ1(
      jev,
      'rap vocal over bass house drop',
      { bpm: 126, camelot: '5A', lane: 'L1' },
      candidates,
      { minRelevance: 0.35, keep: 8 },
    );

    assert.equal(jev.calls.length, 1);
    assert.equal(j1.jevDegraded, false);
    assert.equal(j1.kept.length, 6);
    assert.ok(j1.kept.every((k) => (k.score ?? 0) >= 0.35));

    const keptAssets = j1.kept.map((k) => k.candidate);
    const j2 = await checkAnswerabilityJ2(jev, 'rap vocal over bass house drop', keptAssets);

    // Strictly 2 sequential calls; Call 2 state includes kept IDs 1..6 and excludes filtered IDs 7..12
    assert.equal(jev.calls.length, 2);
    assert.equal(jev.calls[0]!.questions.length, 12);
    assert.equal(jev.calls[1]!.questions.length, 1);
    assert.equal(jev.calls[1]!.questions[0]!.type, 'noul');
    assert.ok(jev.calls[1]!.state.includes('asset-1'));
    assert.ok(jev.calls[1]!.state.includes('asset-6'));
    assert.ok(!jev.calls[1]!.state.includes('asset-7'));
    assert.equal(j2.answerable, true);
    assert.equal(j2.answerableProb, 0.82);
  });

  it('J4 experiment fit returns "none" on Jev outage and logs degraded decision', async () => {
    const decisionRows: unknown[][] = [];
    const db = createStubDbPool((sql, values) => {
      if (sql.includes('INSERT INTO decision_log')) {
        decisionRows.push(values ?? []);
        return { rows: [{ id: 'dec-j4' }] };
      }
      return { rows: [] };
    });

    const outageJev = new StubJevClient({ simulateOutage: true });
    const res = await pickExperimentFitJ4(
      outageJev,
      'rap vocal over bass house drop',
      [
        {
          id: 'exp-1',
          code: 'exp_solo_2bar_vs_4bar',
          title: 'Owned solo length',
          hypothesis: '2-bar vs 4-bar solo reveal',
        },
      ],
      { db, planningSessionId: 'ps-1' },
    );

    assert.equal(res.chosenCode, 'none');
    assert.equal(res.experiment, null);
    assert.equal(res.jevDegraded, true);
    assert.equal(decisionRows.length, 1);
    assert.equal(decisionRows[0]![3], 'experiment_assign');
    assert.equal(decisionRows[0]![8], true); // jev_degraded = true
  });

  it('J8 tool gate fails closed (denied / outage) on outage and enforces 0.80 allow / 0.50 deny / ask thresholds', async () => {
    const decisionRows: unknown[][] = [];
    const db = createStubDbPool((sql, values) => {
      if (sql.includes('INSERT INTO decision_log')) {
        decisionRows.push(values ?? []);
        return { rows: [{ id: 'dec-j8' }] };
      }
      if (sql.includes('SELECT gear FROM generations')) {
        return { rows: [{ gear: 1 }] };
      }
      return { rows: [] };
    });

    const baseReq: ToolGateRequestRow = {
      id: 'tgr-1',
      job_id: 'job-1',
      generation_id: 'gen-1',
      verb: 'render.premaster',
      args_summary: { bars: 16 },
      project_diff: { track_count: 8, item_count: 14, unsaved: true, last_verbs: ['item.place'] },
      status: 'pending',
      decided_by: null,
      jev_answers: null,
      reason: null,
      slack_message_ts: null,
      created_at: new Date(),
      decided_at: null,
      expires_at: new Date(Date.now() + 600_000),
    };

    // 1. Outage -> fail-closed denied / outage
    const outageEval = createJevToolGateEvaluator(
      new StubJevClient({ simulateOutage: true }),
      db,
      makeTestLogger(),
    );
    const outRes = await outageEval(baseReq);
    assert.equal(outRes.decision, 'denied');
    assert.equal(outRes.decidedBy, 'outage');
    assert.equal(outRes.jevDegraded, true);

    // 2. Allow >= 0.80
    const allowEval = createJevToolGateEvaluator(
      new StubJevClient({
        responder: () => [
          {
            id: 'j8_tool_gate',
            type: 'choice',
            choice: 'allow',
            probs: { allow: 0.88, deny: 0.04, ask: 0.08 },
          },
        ],
      }),
      db,
      makeTestLogger(),
    );
    const allowRes = await allowEval(baseReq);
    assert.equal(allowRes.decision, 'allowed');
    assert.equal(allowRes.decidedBy, 'jev');

    // 3. Deny >= 0.50
    const denyEval = createJevToolGateEvaluator(
      new StubJevClient({
        responder: () => [
          {
            id: 'j8_tool_gate',
            type: 'choice',
            choice: 'deny',
            probs: { allow: 0.1, deny: 0.62, ask: 0.28 },
          },
        ],
      }),
      db,
      makeTestLogger(),
    );
    const denyRes = await denyEval(baseReq);
    assert.equal(denyRes.decision, 'denied');
    assert.equal(denyRes.decidedBy, 'jev');

    // 4. Uncertain (allow < 0.80, deny < 0.50) -> ask
    const askEval = createJevToolGateEvaluator(
      new StubJevClient({
        responder: () => [
          {
            id: 'j8_tool_gate',
            type: 'choice',
            choice: 'allow',
            probs: { allow: 0.65, deny: 0.1, ask: 0.25 },
          },
        ],
      }),
      db,
      makeTestLogger(),
    );
    const askRes = await askEval(baseReq);
    assert.equal(askRes.decision, 'asked');
    assert.equal(askRes.decidedBy, 'jev');
    assert.equal(decisionRows.length, 4);
  });
});

// ===========================================================================
// 4. Owned Element MIDI Key Flexibility (Step 5)
// ===========================================================================

describe('Owned Element Compatibility (MIDI Key Flexibility vs Stem-Only)', () => {
  const midiOwned: OwnedElementCandidate = {
    ownedElementId: 'oe-midi-1',
    ownedElementVersionId: 'oev-midi-1',
    name: 'WFDJ Signature Pluck MIDI',
    kind: 'hook',
    bpm: 126,
    camelot: '5A', // 5A (Cm) cannot reach 8A (Am) within +/-1 st (+1->12A, -1->10A), so stem-only fails, but MIDI re-renders in any key!
    stemUri: 'r2://wfdj-media/media/owned/oe-midi-1/v1/stem.flac',
    midiUri: 'r2://wfdj-media/media/owned/oe-midi-1/v1/hook.mid',
    patchSpec: { synth: 'Surge XT', preset: 'BassHouse_Pluck_01.fxp' },
    commercialTrack: 'commercial_clear',
    originalityAttestedBy: 'U_STUB_BRYSON',
    officialSoundId: 'os-live-1',
    officialSoundStatus: 'live_on_tiktok',
  };

  const stemOnlyWrongKey: OwnedElementCandidate = {
    ...midiOwned,
    ownedElementId: 'oe-stem-bad',
    ownedElementVersionId: 'oev-stem-bad',
    name: 'Stem Only 5A',
    midiUri: null,
    patchSpec: null,
  };

  const nonLiveMidi: OwnedElementCandidate = {
    ...midiOwned,
    ownedElementId: 'oe-draft',
    ownedElementVersionId: 'oev-draft',
    name: 'Submitted Not Live',
    officialSoundStatus: 'submitted_to_distro',
  };

  it('selects MIDI+patch_spec owned element in ANY target key (5A -> 8A)', () => {
    const res = selectCompatibleOwnedElement([stemOnlyWrongKey, midiOwned], 126, '8A', 12, false);
    assert.equal(res.selected?.ownedElementVersionId, 'oev-midi-1');
    assert.equal(res.isMidiRerenderable, true);
  });

  it('rejects stem-only element with incompatible key (5A vs 8A)', () => {
    const res = selectCompatibleOwnedElement([stemOnlyWrongKey], 126, '8A', 12, false);
    assert.equal(res.selected, null);
    assert.match(res.reason, /No live owned sound fits/);
  });

  it('never auto-selects an owned element whose official_sound is not live_on_tiktok', () => {
    const res = selectCompatibleOwnedElement([nonLiveMidi], 126, '8A', 12, false);
    assert.equal(res.selected, null);
  });
});

// ===========================================================================
// 5. `make_plan` Handler: Curator Override + Resume Flow & Step 9 GPU Rollback
// ===========================================================================

interface InMemoryPlanDbState {
  pendingMusicMakes: number;
  planningSessions: Map<string, Record<string, unknown>>;
  generations: Map<string, Record<string, unknown>>;
  jobs: Map<string, Record<string, unknown>>;
  decisionLogs: Array<Record<string, unknown>>;
  lessonApplications: Array<Record<string, unknown>>;
  denylistArtists: string[];
  emptyAssets: boolean;
}

function createInMemoryMakePlanDb(initial: Partial<InMemoryPlanDbState> = {}): {
  pool: pg.Pool;
  state: InMemoryPlanDbState;
} {
  const state: InMemoryPlanDbState = {
    pendingMusicMakes: initial.pendingMusicMakes ?? 0,
    planningSessions: initial.planningSessions ?? new Map(),
    generations: initial.generations ?? new Map(),
    jobs: initial.jobs ?? new Map(),
    decisionLogs: initial.decisionLogs ?? [],
    lessonApplications: initial.lessonApplications ?? [],
    denylistArtists: initial.denylistArtists ?? [],
    emptyAssets: initial.emptyAssets ?? false,
  };

  const fixtureAssets = [
    {
      id: '30000001-0000-4000-8000-000000000001',
      song_id: '40000001-0000-4000-8000-000000000001',
      artist: 'Indie Rapper',
      kind: 'vocal',
      label: 'Rap Verse 126',
      note: 'Punchy bars',
      why_picked: 'Tight flow',
      storage_uri: 'r2://wfdj-media/media/slices/a1.flac',
      inst_storage_uri: null,
      bpm: '126.00',
      camelot: '8A',
      bars: 8,
      commercial_track: 'research_only',
      mix_setup: { hpf_hz: 100 },
      sha256: 'a'.repeat(64),
    },
    {
      id: '30000001-0000-4000-8000-000000000002',
      song_id: '40000001-0000-4000-8000-000000000002',
      artist: 'Bass Producer',
      kind: 'drop',
      label: 'Bass House Wobble Drop',
      note: 'Heavy 126 sub',
      why_picked: 'Club tested',
      storage_uri: 'r2://wfdj-media/media/slices/a2.flac',
      inst_storage_uri: 'r2://wfdj-media/media/slices/a2_inst.flac',
      bpm: '126.00',
      camelot: '8A',
      bars: 8,
      commercial_track: 'commercial_clear',
      mix_setup: {},
      sha256: 'b'.repeat(64),
    },
    {
      id: '30000001-0000-4000-8000-000000000003',
      song_id: '40000001-0000-4000-8000-000000000003',
      artist: 'Drum Pack',
      kind: 'drum',
      label: '4x4 Top Loop',
      note: 'Crisp hats',
      why_picked: 'Energy lift',
      storage_uri: 'r2://wfdj-media/media/slices/a3.flac',
      inst_storage_uri: null,
      bpm: '126.00',
      camelot: null,
      bars: 4,
      commercial_track: 'commercial_clear',
      mix_setup: {},
      sha256: 'c'.repeat(64),
    },
  ];

  const pool = createStubDbPool((sql, values = []) => {
    const s = sql.replace(/\s+/g, ' ').trim();

    if (s === 'BEGIN' || s === 'COMMIT' || s === 'ROLLBACK' || s.startsWith('SET LOCAL ')) {
      return { rows: [] };
    }

    // Live GPU spend queries
    if (s.includes('FROM gpu_sessions') && s.includes('daily_usd')) {
      return { rows: [{ daily_usd: '0', monthly_usd: '0' }] };
    }
    if (s.includes('FROM gpu_sessions') && s.includes('hourly_rate_usd')) {
      return { rows: [] };
    }
    if (s.includes('FROM budget_overrides')) {
      return { rows: [{ extra_usd: '0' }] };
    }

    // MAKE_MAX_PENDING count
    if (s.includes('COUNT(*)::int AS cnt FROM jobs')) {
      const livePending = [...state.jobs.values()].filter(
        (j) =>
          j.job_type === 'music_make' &&
          (j.status === 'pending' || j.status === 'claimed' || j.status === 'running'),
      ).length;
      return { rows: [{ cnt: state.pendingMusicMakes + livePending }] };
    }

    // Soft rules
    if (s.includes('FROM rules') && s.includes("kind = 'soft'")) {
      return {
        rows: [
          { code: 'soft.owned_solo_window', payload: { bars: 2, min_sec: 3.0 } },
          { code: 'soft.max_stretch_pct', payload: { max_stretch_pct: 12 } },
          { code: 'soft.pitch_shift_semitones', payload: { max: 2 } },
          {
            code: 'soft.lufs_club_social',
            payload: {
              BassHouse_126: { target: -7.5, tol: 1.0 },
              Dubstep_140: { target: -6.5, tol: 1.0 },
              TechHouse_126: { target: -8.8, tol: 1.0 },
            },
          },
          {
            code: 'soft.rightsholder_denylist',
            payload: { artists: state.denylistArtists, labels: [] },
          },
        ],
      };
    }

    // Assets hybrid retrieval
    if (s.includes('WITH eligible AS')) {
      return {
        rows: (state.emptyAssets ? [] : fixtureAssets).map((a, idx) => ({
          source_table: 'library_assets',
          id: a.id,
          rrf: String(0.03 - idx * 0.002),
          text_rnk: idx + 1,
          audio_rnk: idx + 1,
          lex_rnk: idx + 1,
        })),
      };
    }

    // Hydrate library_assets
    if (s.includes('FROM library_assets la') && s.includes('WHERE la.id = ANY')) {
      return { rows: state.emptyAssets ? [] : fixtureAssets };
    }

    // Genre card lookup
    if (s.includes('FROM genre_cards gc')) {
      return {
        rows: [
          {
            id: '50000001-0000-4000-8000-000000000001',
            genre_id: '50000002-0000-4000-8000-000000000001',
            genre_slug: 'bass-house',
            genre_name: 'Bass House',
            version: 1,
            tempo_bpm_min: '124.00',
            tempo_bpm_max: '128.00',
            tempo_bpm_typical: '126.00',
            typical_keys: ['5A', '8A'],
            template_rpp: 'BassHouse_126.rpp',
            reference_uri: 'r2://wfdj-media/media/references/bass-house.wav',
            structure_notes: 'L1 bass house',
            chord_habits: { default_scale: 'phrygian' },
            drum_patterns: {},
            vocal_style: 'rap',
            mix_targets: { club_lufs_i: -7.5 },
            hook_placement: 'bar 9-10',
            confidence: '0.3',
            sample_size: 10,
            source: 'seed',
          },
        ],
      };
    }

    // Lessons & playbooks
    if (s.includes('FROM eligible_lessons el')) {
      return {
        rows: [
          {
            id: '60000001-0000-4000-8000-000000000001',
            statement: 'Use 2-bar owned-element solo reveal before drop.',
            scope: 'genre',
            scope_genre_id: '50000002-0000-4000-8000-000000000001',
            status: 'proven',
            confidence: '0.85',
            rrf: '0.03',
          },
        ],
      };
    }
    if (s.includes('WITH active_playbooks')) {
      return {
        rows: [
          {
            playbook_id: '70000001-0000-4000-8000-000000000001',
            code: 'reaper.bass_house',
            title: 'Bass House Playbook',
            chunk_index: 0,
            chunk_title: 'Drops',
            body: 'Keep sub mono below 120 Hz and sidechain 4x4 kick.',
            rrf: '0.03',
          },
        ],
      };
    }

    // Owned element fixtures support live auto-selection and explicit planning.
    if (s.includes('FROM owned_element_versions oev') &&
        (s.includes("os.status = 'live_on_tiktok'") || values[0] === '80000002-0000-4000-8000-000000000001')) {
      return {
        rows: [
          {
            owned_element_id: '80000001-0000-4000-8000-000000000001',
            owned_element_version_id: '80000002-0000-4000-8000-000000000001',
            name: 'WFDJ Signature Hook',
            kind: 'hook',
            bpm: '126.00',
            camelot: '2A', // MIDI re-renderable in 8A!
            stem_uri: 'r2://wfdj-media/media/owned/oe1/v1/stem.flac',
            midi_uri: 'r2://wfdj-media/media/owned/oe1/v1/hook.mid',
            patch_spec: { synth: 'Surge XT', preset: 'Lead_01.fxp' },
            commercial_track: 'commercial_clear',
            originality_attested_by: 'U_STUB_BRYSON',
            official_sound_id: '80000003-0000-4000-8000-000000000001',
            official_sound_status: 'live_on_tiktok',
          },
        ],
      };
    }
    if (s.includes('SELECT sha256 FROM media_objects')) {
      return { rows: [{ sha256: 'a'.repeat(64) }] };
    }

    // Active experiments (none by default)
    if (s.includes('FROM experiments')) {
      return { rows: [] };
    }

    // planning_sessions SELECT / INSERT / UPDATE
    if (s.startsWith('SELECT') && s.includes('FROM planning_sessions')) {
      const id = String(values[0]);
      const row = state.planningSessions.get(id);
      if (s.includes("status = 'resuming'")) {
        const context = row?.context as Record<string, unknown> | undefined;
        return { rows: row?.status === 'resuming' && row.job_id === values[1] && context?._resume_override === values[2] ? [row] : [] };
      }
      return { rows: row ? [row] : [] };
    }
    if (s.startsWith('INSERT INTO planning_sessions')) {
      const id = String(values[0]);
      const status = s.includes("'planned'") ? 'planned' : String(values[4]);
      const isPaused = !s.includes("'planned'");
      state.planningSessions.set(id, {
        id,
        status,
        brief_text: isPaused ? values[6] : values[5],
        gear: isPaused ? values[7] : values[6],
        answerable_prob: isPaused ? values[10] : values[13],
        jev_degraded: isPaused ? values[11] : values[14],
        context: isPaused ? JSON.parse(String(values[12])) : null,
        plan: !isPaused ? JSON.parse(String(values[12])) : null,
      });
      return { rows: [{ id }] };
    }
    if (s.startsWith('UPDATE planning_sessions')) {
      const id = String(values[0]);
      const existing = state.planningSessions.get(id) ?? { id };
      if (s.startsWith("UPDATE planning_sessions SET status = 'resuming'")) {
        if (existing.status !== values[1]) return {rows: [], rowCount: 0};
        state.planningSessions.set(id, {...existing, status: 'resuming', job_id: values[2], context: {...(existing.context as object), _resume_override: values[3]}});
      } else if (s.includes("status = 'cancelled'")) {
        state.planningSessions.set(id, { ...existing, status: 'cancelled' });
      } else if (s.includes("status = 'planned'")) {
        if (s.includes("status = 'resuming'") && (existing.status !== 'resuming' || existing.job_id !== values[9])) return {rows: [], rowCount: 0};
        state.planningSessions.set(id, {
          ...existing,
          status: 'planned',
          plan: JSON.parse(String(values[1])),
        });
      }
      return { rows: [{ id }], rowCount: 1 };
    }

    // jobs INSERT / UPDATE
    if (s.startsWith('INSERT INTO jobs')) {
      const jobId = `90000001-0000-4000-8000-${String(state.jobs.size + 1).padStart(12, '0')}`;
      const row = {
        id: jobId,
        job_type: values[0],
        status: 'pending',
        priority: values[1],
        payload: JSON.parse(String(values[2])),
        run_on: values[4],
        idempotency_key: values[6],
        gpu_session_id: null,
      };
      state.jobs.set(jobId, row);
      return { rows: [row] };
    }
    if (s.startsWith('UPDATE jobs') && s.includes("status = 'cancelled'")) {
      const jobId = String(values[0]);
      const j = state.jobs.get(jobId);
      if (j && j.status === 'pending') {
        j.status = 'cancelled';
        j.fail_reason = values[1];
        j.error_message = values[2];
        return { rows: [j], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    }
    if (s.startsWith('UPDATE jobs') && s.includes('gpu_session_id = $2')) {
      const jobId = String(values[0]);
      const j = state.jobs.get(jobId);
      if (j) {
        j.gpu_session_id = values[1];
        return { rows: [j], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    }

    // generations INSERT / UPDATE
    if (s.startsWith('INSERT INTO generations')) {
      const genId = String(values[0]);
      const row = {
        id: genId,
        planning_session_id: values[1],
        job_id: values[2],
        status: 'queued',
        gear: values[3],
        template_rpp: values[4],
      };
      state.generations.set(genId, row);
      return { rows: [row] };
    }
    if (s.startsWith('UPDATE generations') && s.includes("status = 'cancelled'")) {
      const genId = String(values[0]);
      const g = state.generations.get(genId);
      if (g && g.status === 'queued') {
        g.status = 'cancelled';
        g.error_message = values[1];
        return { rows: [g], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    }

    // decision_log INSERT
    if (s.startsWith('INSERT INTO decision_log')) {
      const id = `d0000001-0000-4000-8000-${String(state.decisionLogs.length + 1).padStart(12, '0')}`;
      state.decisionLogs.push({ id, sql: s, values });
      return { rows: [{ id }] };
    }

    // lesson_applications INSERT
    if (s.startsWith('INSERT INTO lesson_applications')) {
      state.lessonApplications.push({
        lesson_id: values[0],
        planning_session_id: values[1],
        generation_id: values[2],
        decision_log_id: values[3],
      });
      return { rows: [{ id: 'la-1' }] };
    }

    return { rows: [] };
  });

  return { pool, state };
}

describe('`make_plan` Handler (src/worker/handlers/make-plan.ts)', () => {
  it('plans a Sound Edit using only verified owned audio and an eligible duration', async () => {
    const { pool, state } = createInMemoryMakePlanDb({ emptyAssets: true });
    const handler = createMakePlanHandler({
      pool, cfg: makeStubConfig(), logger: makeTestLogger(), mediaStore: new MemoryMediaStore(),
      gemini: new StubGeminiClient(), jev: new StubJevClient(),
      runpod: new StubRunPodClient(), tailscale: new StubTailscaleOAuthClient(),
      ensureGpuSessionFn: async () => ({ ok: false, reason: 'stockout', message: 'fixture' }),
      now: () => new Date('2026-12-01T18:00:00Z'),
    });
    const missing = await handler(makeJobContext(pool, makeJobRow({ payload: { brief: 'bass house hook', sound_edit: true } }))) as MakePlanResult;
    assert.equal(missing.status, 'guard_blocked');
    assert.equal(state.jobs.size, 0);
    const eligible = await handler(makeJobContext(pool, makeJobRow({ payload: {
      brief: 'bass house hook at 126 BPM', sound_edit: true, owned_id: '80000002-0000-4000-8000-000000000001',
    } }))) as MakePlanResult;
    assert.ok(eligible.plan);
    assert.deepEqual(eligible.plan.assets, []);
    assert.equal(eligible.plan.owned?.stem_sha256, 'a'.repeat(64));
    assert.ok(eligible.plan.owned?.stem_download_url?.includes('wfdj_method=GET'));
    const seconds = eligible.plan.target.bars * 240 / eligible.plan.target.bpm;
    assert.ok(seconds >= 62 && seconds <= 90);
    assert.ok(eligible.plan.output_artifacts?.['stems.zip']);
  });

  it('claims a paused session once and lets only the claimed job complete once', async () => {
    const sessionId = 'f0000000-0000-4000-8000-000000000001';
    const {pool, state} = createInMemoryMakePlanDb({planningSessions: new Map([[sessionId, {
      id: sessionId, status: 'awaiting_confirm', context: {keptAssets: ['fixture']}, job_id: null,
    }]])});
    const base = {sessionId, actorId:'U_STUB_BRYSON', kind:'jev_degraded' as const,
      previousStatus:'awaiting_confirm' as const, jevDegraded:true};
    const [a, b] = await Promise.all([
      claimPlanningResume(pool, {...base, jobId:'job-a'}), claimPlanningResume(pool, {...base, jobId:'job-b'}),
    ]);
    assert.equal(Number(a) + Number(b), 1);
    const winner = a ? 'job-a' : 'job-b';
    assert.equal(await claimPlanningResume(pool, {...base, jobId:winner}), true);
    assert.equal(state.decisionLogs.length, 1);
    const values = [sessionId, '{}', false, null, null, [], [], null, true, winner];
    const completed = await Promise.all([transitionPlanningResume(pool, values), transitionPlanningResume(pool, values)]);
    assert.equal(completed.filter(Boolean).length, 1);
    assert.equal(await claimPlanningResume(pool, {...base, jobId:winner}), false);
    assert.equal(state.decisionLogs.length, 1);
  });

  it('never starts GPU for empty retrieval, including a forged or stale resume', async () => {
    const { pool, state } = createInMemoryMakePlanDb({ emptyAssets: true });
    const cards: SlackCardUpdateArgs[] = [];
    let gpuCalls = 0;
    const handler = createMakePlanHandler({pool, cfg: makeStubConfig(), logger: makeTestLogger(),
      gemini: new StubGeminiClient(), jev: new StubJevClient(), mediaStore: new MemoryMediaStore(),
      runpod: new StubRunPodClient(), tailscale: new StubTailscaleOAuthClient(),
      updateCard: async args => { cards.push(args); },
      ensureGpuSessionFn: async () => { gpuCalls++; throw new Error('GPU must not be started'); },
      now: () => new Date('2026-12-01T18:00:00Z')});
    const first = await handler(makeJobContext(pool, makeJobRow({payload: {brief: 'bass house drop'}}))) as MakePlanResult;
    assert.equal(first.status, 'blocked_unanswerable');
    assert.equal(JSON.stringify(cards).includes('make_override_answerability'), false);
    const resumed = await handler(makeJobContext(pool, makeJobRow({payload: {
      resume_planning_session_id: first.planning_session_id, override_kind: 'low_answerability', overridden_by: 'U_STUB_BRYSON'
    }}))) as MakePlanResult;
    assert.equal(resumed.status, 'guard_blocked');
    assert.equal(gpuCalls, 0); assert.equal(state.jobs.size, 0); assert.equal(state.generations.size, 0);
  });

  it('refuses to resume after a saved asset is removed from the ready library', async () => {
    const { pool, state } = createInMemoryMakePlanDb();
    let gpuCalls = 0;
    const handler = createMakePlanHandler({ pool, cfg: makeStubConfig(), logger: makeTestLogger(),
      gemini: new StubGeminiClient(), jev: new StubJevClient({ defaultNoulYesProb: 0.25 }),
      mediaStore: new MemoryMediaStore(), runpod: new StubRunPodClient(), tailscale: new StubTailscaleOAuthClient(),
      ensureGpuSessionFn: async () => { gpuCalls++; throw new Error('GPU must not be started'); },
      now: () => new Date('2026-12-01T18:00:00Z'),
    });
    const first = await handler(makeJobContext(pool, makeJobRow({ payload: { brief: 'bass house drop' } }))) as MakePlanResult;
    assert.equal(first.status, 'blocked_unanswerable');
    state.emptyAssets = true;
    const resumed = await handler(makeJobContext(pool, makeJobRow({ payload: {
      resume_planning_session_id: first.planning_session_id, override_kind: 'low_answerability', overridden_by: 'U_STUB_BRYSON',
    } }))) as MakePlanResult;
    assert.equal(resumed.status, 'guard_blocked');
    assert.equal(gpuCalls, 0);
    assert.equal(state.generations.size, 0);
  });

  it('blocks on low answerability (< 0.50) without touching GPU, then resumes cleanly via resume_planning_session_id', async () => {
    const { pool, state } = createInMemoryMakePlanDb();
    const cards: SlackCardUpdateArgs[] = [];
    let gpuCalls = 0;

    const lowAnswerJev = new StubJevClient({
      defaultNoulYesProb: 0.25, // < 0.50 -> blocked_unanswerable
    });

    const handler = createMakePlanHandler({
      pool,
      cfg: makeStubConfig(),
      logger: makeTestLogger(),
      gemini: new StubGeminiClient(),
      jev: lowAnswerJev,
      mediaStore: new MemoryMediaStore(),
      runpod: new StubRunPodClient(),
      tailscale: new StubTailscaleOAuthClient(),
      updateCard: async (args) => {
        cards.push(args);
      },
      ensureGpuSessionFn: async () => {
        gpuCalls += 1;
        return {
          ok: true,
          created: true,
          alreadyActive: false,
          session: {
            id: 'gpu-sess-1',
            status: 'starting',
            pod_id: 'pod-1',
            pod_name: 'wfdj-studio-gpu',
          } as GpuSessionRow,
          message: 'Studio starting',
        };
      },
      now: () => new Date('2026-12-01T18:00:00Z'), // 12:00 CT, outside nightly drain
    });

    // Run 1: blocked by low answerability
    const job1 = makeJobRow({
      payload: { brief: 'rap vocal over 126 bpm bass house drop in 8A' },
    });
    const res1 = (await handler(makeJobContext(pool, job1))) as MakePlanResult;

    assert.equal(res1.ok, false);
    assert.equal(res1.status, 'blocked_unanswerable');
    assert.equal(res1.answerable_prob, 0.25);
    assert.equal(gpuCalls, 0); // NO GPU touched!
    assert.equal(state.jobs.size, 0);
    assert.equal(state.generations.size, 0);
    assert.equal(cards.length, 1);
    assert.ok(JSON.stringify(cards[0]!.blocks).includes('make_override_answerability'));
    assert.ok(JSON.stringify(cards[0]!.blocks).includes('Make anyway'));

    // A collaborator and mismatched override must not authorize GPU spend.
    const denied = await handler(makeJobContext(pool, makeJobRow({ actor_type: 'collaborator', actor_id: 'U_STUB_GRAYSON', payload: {
      resume_planning_session_id: res1.planning_session_id, override_kind: 'low_answerability', overridden_by: 'U_STUB_BRYSON'
    }}))) as MakePlanResult;
    assert.equal(denied.status, 'guard_blocked');
    const spoofed = await handler(makeJobContext(pool, makeJobRow({ payload: {
      resume_planning_session_id: res1.planning_session_id, override_kind: 'low_answerability', overridden_by: 'U_SPOOFED'
    }}))) as MakePlanResult;
    assert.equal(spoofed.status, 'guard_blocked');
    const mismatched = await handler(makeJobContext(pool, makeJobRow({ payload: {
      resume_planning_session_id: res1.planning_session_id, override_kind: 'jev_degraded', overridden_by: 'U_STUB_BRYSON'
    }}))) as MakePlanResult;
    assert.equal(mismatched.status, 'guard_blocked');
    assert.equal(gpuCalls, 0);

    // Run 2: curator presses "Make anyway" -> resume job completes Steps 5-9
    const callsBeforeResume = lowAnswerJev.calls.length;
    const job2 = makeJobRow({
      id: 'aaaaaaaa-0000-4000-8000-000000000002',
      payload: {
        resume_planning_session_id: res1.planning_session_id,
        override_kind: 'low_answerability',
        overridden_by: 'U_STUB_BRYSON',
      },
    });
    const firstAttempt = makeJobContext(pool, job2);
    firstAttempt.progress = async (note: string) => { if (note === 'step5_owned_and_theory') throw new Error('simulated timeout'); };
    await assert.rejects(() => handler(firstAttempt), /simulated timeout/);
    assert.equal(state.planningSessions.get(String(res1.planning_session_id))?.status, 'resuming');
    const overrideLogsBeforeRetry = state.decisionLogs.filter(log => JSON.stringify(log.values).includes('Curator override')).length;
    assert.equal(overrideLogsBeforeRetry, 1);
    const res2 = (await handler(makeJobContext(pool, job2))) as MakePlanResult;
    assert.equal(state.decisionLogs.filter(log => JSON.stringify(log.values).includes('Curator override')).length, 1);

    assert.equal(res2.ok, true);
    assert.equal(res2.status, 'planned');
    assert.equal(res2.planning_session_id, res1.planning_session_id);
    assert.equal(gpuCalls, 1);
    // J1 & J2 were NOT re-called on resume (only 0 additional calls since no active experiments)
    assert.equal(lowAnswerJev.calls.length, callsBeforeResume);
    assert.equal(state.jobs.size, 1);
    assert.equal(state.generations.size, 1);
    assert.equal(state.lessonApplications.length, 1);

    // Verify presigned R2 GET & PUT URLs on the generated plan + MIDI owned element selected!
    assert.ok(res2.plan);
    assert.equal(res2.plan!.target.template_rpp, 'BassHouse_126.rpp');
    assert.equal(res2.plan!.target.lufs_club_target, -7.5);
    assert.ok(res2.plan!.target.reference_download_url?.includes('wfdj_method=GET'));
    assert.ok(res2.plan!.assets.every((a) => a.download_url?.includes('wfdj_method=GET')));
    assert.ok(res2.plan!.upload_urls['project.rpp']?.includes('wfdj_method=PUT'));
    assert.ok(res2.plan!.upload_urls['club.wav']?.includes('wfdj_method=PUT'));
    for (const filename of ['project.rpp', 'premaster.wav', 'club.wav', 'stream.wav', 'qa.json', 'critic.json']) {
      const artifact: { uri: string; verify_url: string } | undefined = res2.plan!.output_artifacts?.[filename];
      assert.ok(artifact);
      assert.ok(artifact.verify_url.includes('wfdj_method=GET'));
      assert.ok(res2.plan!.upload_urls[filename]?.includes('wfdj_method=PUT'));
      assert.ok(artifact.uri.endsWith(`/generations/${res2.plan!.generation_id}/${filename}`));
      assert.equal(new URL(artifact.verify_url).pathname, new URL(res2.plan!.upload_urls[filename]!).pathname);
    }
    assert.equal(res2.plan!.owned?.owned_element_version_id, '80000002-0000-4000-8000-000000000001');
    assert.ok(res2.plan!.owned?.midi_download_url?.includes('wfdj_method=GET'));
  });

  it('Step 9 cancels newly inserted music_make job & generation on budget cap / nightly drain refusal (zero MAKE_MAX_PENDING leak)', async () => {
    const { pool, state } = createInMemoryMakePlanDb();
    const cards: SlackCardUpdateArgs[] = [];

    const handler = createMakePlanHandler({
      pool,
      cfg: makeStubConfig(),
      logger: makeTestLogger(),
      gemini: new StubGeminiClient(),
      jev: new StubJevClient({ defaultNoulYesProb: 0.9 }),
      mediaStore: new MemoryMediaStore(),
      runpod: new StubRunPodClient(),
      tailscale: new StubTailscaleOAuthClient(),
      updateCard: async (args) => {
        cards.push(args);
      },
      ensureGpuSessionFn: async (): Promise<EnsureGpuSessionResult> => ({
        ok: false,
        reason: 'budget_cap_daily',
        message: 'Daily GPU budget cap reached ($25.10 / $25.00 today).',
      }),
      now: () => new Date('2026-12-01T18:00:00Z'),
    });

    const res = (await handler(
      makeJobContext(
        pool,
        makeJobRow({ payload: { brief: 'rap vocal over 126 bpm bass house drop in 8A' } }),
      ),
    )) as MakePlanResult;

    assert.equal(res.ok, false);
    assert.equal(res.status, 'cancelled');
    assert.equal(res.reason, 'budget_cap_daily');

    // Verify rollback: music_make job & generation & planning_session all marked cancelled!
    const musicMakeJob = state.jobs.get(res.music_make_job_id!);
    const generation = state.generations.get(res.generation_id!);
    const session = state.planningSessions.get(res.planning_session_id!);
    assert.equal(musicMakeJob?.status, 'cancelled');
    assert.equal(generation?.status, 'cancelled');
    assert.equal(session?.status, 'cancelled');
    assert.ok(cards.some((c) => c.text.includes('Make cancelled before GPU boot')));
  });

  it('Step 9 keeps music_make pending & generation queued on transient RunPod stock-out', async () => {
    const { pool, state } = createInMemoryMakePlanDb();
    const cards: SlackCardUpdateArgs[] = [];

    const handler = createMakePlanHandler({
      pool,
      cfg: makeStubConfig(),
      logger: makeTestLogger(),
      gemini: new StubGeminiClient(),
      jev: new StubJevClient({ defaultNoulYesProb: 0.9 }),
      mediaStore: new MemoryMediaStore(),
      runpod: new StubRunPodClient(),
      tailscale: new StubTailscaleOAuthClient(),
      updateCard: async (args) => {
        cards.push(args);
      },
      ensureGpuSessionFn: async (): Promise<EnsureGpuSessionResult> => ({
        ok: false,
        reason: 'stockout',
        sessionId: 'sess-stockout',
        message: 'No RTX PRO 6000 capacity in US-TX-3. Try again later.',
      }),
      now: () => new Date('2026-12-01T18:00:00Z'),
    });

    const res = (await handler(
      makeJobContext(
        pool,
        makeJobRow({ payload: { brief: 'rap vocal over 126 bpm bass house drop in 8A' } }),
      ),
    )) as MakePlanResult;

    assert.equal(res.ok, true);
    assert.equal(res.status, 'queued_awaiting_gpu');
    assert.equal(res.reason, 'stockout');
    assert.equal(state.jobs.get(res.music_make_job_id!)?.status, 'pending');
    assert.equal(state.generations.get(res.generation_id!)?.status, 'queued');
    assert.ok(cards.some((c) => c.text.includes('stays queued')));
  });

  it('enforces Step 1 deterministic guards (MAKE_MAX_PENDING=3 & rightsholder denylist) before any Gemini/Jev call', async () => {
    let geminiCalls = 0;
    const gemini = new StubGeminiClient({
      onCall: () => {
        geminiCalls += 1;
      },
    });
    const jev = new StubJevClient();

    // 1. MAKE_MAX_PENDING=3 guard
    const { pool: fullPool } = createInMemoryMakePlanDb({ pendingMusicMakes: 3 });
    const handler1 = createMakePlanHandler({
      pool: fullPool,
      cfg: makeStubConfig(),
      logger: makeTestLogger(),
      gemini,
      jev,
      mediaStore: new MemoryMediaStore(),
      runpod: new StubRunPodClient(),
      tailscale: new StubTailscaleOAuthClient(),
      now: () => new Date('2026-12-01T18:00:00Z'),
    });
    const resPending = (await handler1(
      makeJobContext(fullPool, makeJobRow({ payload: { brief: 'bass house drop' } })),
    )) as MakePlanResult;
    assert.equal(resPending.ok, false);
    assert.equal(resPending.guard, 'make_max_pending');
    assert.equal(geminiCalls, 0);
    assert.equal(jev.calls.length, 0);

    // 2. Rightsholder denylist guard
    const { pool: denyPool } = createInMemoryMakePlanDb({ denylistArtists: ['blocked artist'] });
    const handler2 = createMakePlanHandler({
      pool: denyPool,
      cfg: makeStubConfig(),
      logger: makeTestLogger(),
      gemini,
      jev,
      mediaStore: new MemoryMediaStore(),
      runpod: new StubRunPodClient(),
      tailscale: new StubTailscaleOAuthClient(),
      now: () => new Date('2026-12-01T18:00:00Z'),
    });
    const resDeny = (await handler2(
      makeJobContext(
        denyPool,
        makeJobRow({ payload: { brief: 'Blocked Artist vocal over bass house drop' } }),
      ),
    )) as MakePlanResult;
    assert.equal(resDeny.ok, false);
    assert.equal(resDeny.guard, 'rightsholder_denylist');
    assert.equal(geminiCalls, 0);
    assert.equal(jev.calls.length, 0);
  });

  it('pauses in awaiting_confirm on Jev outage with curator "Run with unranked retrieval" override', async () => {
    const { pool } = createInMemoryMakePlanDb();
    const cards: SlackCardUpdateArgs[] = [];
    let gpuCalls = 0;

    const handler = createMakePlanHandler({
      pool,
      cfg: makeStubConfig(),
      logger: makeTestLogger(),
      gemini: new StubGeminiClient(),
      jev: new StubJevClient({ simulateOutage: true }),
      mediaStore: new MemoryMediaStore(),
      runpod: new StubRunPodClient(),
      tailscale: new StubTailscaleOAuthClient(),
      updateCard: async (args) => {
        cards.push(args);
      },
      ensureGpuSessionFn: async () => {
        gpuCalls += 1;
        return { ok: false, reason: 'error', message: 'should not run' };
      },
      now: () => new Date('2026-12-01T18:00:00Z'),
    });

    const res = (await handler(
      makeJobContext(
        pool,
        makeJobRow({ payload: { brief: 'rap vocal over bass house drop in 8A' } }),
      ),
    )) as MakePlanResult;

    assert.equal(res.ok, false);
    assert.equal(res.status, 'awaiting_confirm');
    assert.equal(res.jev_degraded, true);
    assert.equal(gpuCalls, 0);
    assert.ok(cards[0]!.text.includes('Jev is down. Run with unranked retrieval?'));
    assert.ok(JSON.stringify(cards[0]!.blocks).includes('make_override_jev_degraded'));
  });

  it('resumes degraded RRF order through the authenticated curator button and starts one GPU attempt', async () => {
    const { pool, state } = createInMemoryMakePlanDb();
    const cfg = makeStubConfig();
    const botCfg = loadBotConfig({ WFDJ_STUB: '1' });
    const jev = new StubJevClient({ simulateOutage: true });
    const cards: SlackCardUpdateArgs[] = [];
    let gpuCalls = 0;
    const handler = createMakePlanHandler({
      pool, cfg, logger: makeTestLogger(), gemini: new StubGeminiClient(), jev,
      mediaStore: new MemoryMediaStore(), runpod: new StubRunPodClient(), tailscale: new StubTailscaleOAuthClient(),
      updateCard: async args => { cards.push(args); },
      ensureGpuSessionFn: async () => {
        gpuCalls++;
        return { ok: true, created: true, alreadyActive: false,
          session: { id: 'gpu-sess-1', status: 'starting', pod_id: 'pod-1', pod_name: 'fixture' } as GpuSessionRow,
          message: 'Studio starting' };
      },
      now: () => new Date('2026-12-01T18:00:00Z'),
    });
    const paused = await handler(makeJobContext(pool, makeJobRow({payload:{brief:'rap vocal over bass house drop in 8A'}}))) as MakePlanResult;
    assert.equal(paused.status, 'awaiting_confirm');
    assert.equal(gpuCalls, 0);
    const actionBlock = cards[0]!.blocks!.find(block => Array.isArray(block.elements));
    const button = (actionBlock?.elements as Array<{action_id:string; value:string}> | undefined)
      ?.find(element => element.action_id === 'make_override_jev_degraded');
    assert.ok(button, 'outage card must expose the curator confirmation button');
    const saved = state.planningSessions.get(paused.planning_session_id!)!;
    const kept = (saved.context as {keptAssets:Array<{id:string}>}).keptAssets.map(asset => asset.id);
    assert.deepEqual(kept, [
      '30000001-0000-4000-8000-000000000001',
      '30000001-0000-4000-8000-000000000002',
      '30000001-0000-4000-8000-000000000003',
    ]);
    const confirmation = await handleButtonAction({actionId:'make_override_jev_degraded',
      value:button.value, teamId:botCfg.SLACK_TEAM_ID,
      userId:botCfg.SLACK_USER_BRYSON, channelId:botCfg.SLACK_CHANNEL_GEN},
      {pool,config:botCfg,logger:makeTestLogger()});
    assert.equal(confirmation.ok, true);
    const resumeId = String(confirmation.data?.jobId);
    const resume = state.jobs.get(resumeId)!;
    assert.equal(resume.job_type, 'make_plan');
    const jevCallsBeforeResume = jev.calls.length;
    const completed = await handler(makeJobContext(pool, makeJobRow({id:resumeId,
      actor_type:'curator',actor_id:botCfg.SLACK_USER_BRYSON,payload:resume.payload as Record<string, unknown>}))) as MakePlanResult;
    assert.equal(completed.status, 'planned');
    assert.equal(completed.jev_degraded, true);
    assert.deepEqual(completed.plan!.assets.map(asset => asset.library_asset_id), kept);
    assert.equal(jev.calls.length, jevCallsBeforeResume, 'resume must not require recovered reranker');
    assert.equal(gpuCalls, 1);
    assert.equal(state.generations.size, 1);
  });
});
