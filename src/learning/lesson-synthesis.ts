/**
 * Weekly `lesson_synthesis` job handler & Sunday Scoreboard (WFDJ-PRD.md §1.6, §11.3, §11.5):
 * - Builds SQL evidence pack (per-variant medians, grade means, top/bottom posts, contradictions)
 * - Calls injected `OpsLlmClient` (Neon AI Gateway `LESSON_MODEL` with `ANTHROPIC_API_KEY` direct fallback)
 *   outside any Postgres transaction
 * - Strictly validates JSON proposals (<= 5, all `evidence_refs` exist in DB, any `rule_code`/`rule_patch`
 *   passes `validateSoftRulePatch`)
 * - Inserts `candidate` lessons + `lesson_evidence` + `learning_events`, posts Approve/Reject cards to `#wfdj-brain`
 * - Always builds and posts the Sunday Scoreboard (§1.6 metrics, trailing-40 exploration share with 10-25% warning,
 *   spend, sound buffer), failing soft on LLM errors
 */

import { z } from 'zod';
import {
  recordIncident,
  type Logger,
  type Queryable,
  type WorkerConfig,
} from '../shared/index.js';
import type { JobContext, JobHandler } from '../worker/registry.js';
import { validateSoftRulePatch, type RuleRowLike } from './proof-law.js';
import type { SlackPoster } from './score-posts.js';

// ---------------------------------------------------------------------------
// Ops LLM Client (Neon AI Gateway + Anthropic direct fallback + stub)
// ---------------------------------------------------------------------------

export interface OpsLlmRequest {
  systemPrompt: string;
  userPrompt: string;
  model: string;
  maxTokens?: number;
}

export interface OpsLlmResponse {
  text: string;
  model: string;
  provider: 'neon_gateway' | 'anthropic_direct' | 'stub';
  inputTokens?: number;
  outputTokens?: number;
}

export interface OpsLlmClient {
  complete(req: OpsLlmRequest): Promise<OpsLlmResponse>;
}

export type OpsLlmConfig = Pick<
  WorkerConfig,
  | 'NEON_AI_GATEWAY_CHAT_BASE_URL'
  | 'NEON_AI_GATEWAY_TOKEN'
  | 'LESSON_MODEL'
  | 'ANTHROPIC_API_KEY'
  | 'WFDJ_STUB'
>;

export interface CreateOpsLlmClientOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  logger?: Logger;
}

function stripProviderPrefix(model: string): string {
  const idx = model.indexOf('/');
  return idx >= 0 ? model.slice(idx + 1) : model;
}

export function createOpsLlmClient(
  cfg: OpsLlmConfig,
  opts: CreateOpsLlmClientOptions = {},
): OpsLlmClient {
  if (cfg.WFDJ_STUB) {
    return {
      async complete(req: OpsLlmRequest): Promise<OpsLlmResponse> {
        return {
          text: JSON.stringify({ proposals: [] }),
          model: req.model,
          provider: 'stub',
          inputTokens: 0,
          outputTokens: 0,
        };
      },
    };
  }

  const fetchImpl = opts.fetchImpl ?? globalThis.fetch;
  const timeoutMs = opts.timeoutMs ?? 45_000;

  return {
    async complete(req: OpsLlmRequest): Promise<OpsLlmResponse> {
      const gatewayUrl = `${cfg.NEON_AI_GATEWAY_CHAT_BASE_URL.replace(/\/+$/, '')}/chat/completions`;
      let gatewayError: Error | null = null;

      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
          const resp = await fetchImpl(gatewayUrl, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              authorization: `Bearer ${cfg.NEON_AI_GATEWAY_TOKEN}`,
            },
            body: JSON.stringify({
              model: req.model,
              max_tokens: req.maxTokens ?? 2500,
              temperature: 0.2,
              messages: [
                { role: 'system', content: req.systemPrompt },
                { role: 'user', content: req.userPrompt },
              ],
            }),
            signal: controller.signal,
          });
          if (!resp.ok) {
            const errText = await resp.text().catch(() => '');
            throw new Error(`Neon AI Gateway HTTP ${resp.status}: ${errText.slice(0, 300)}`);
          }
          const data = (await resp.json()) as {
            choices?: Array<{ message?: { content?: string } }>;
            usage?: { prompt_tokens?: number; completion_tokens?: number };
          };
          const text = data.choices?.[0]?.message?.content;
          if (typeof text !== 'string' || !text.trim()) {
            throw new Error('Neon AI Gateway returned empty content');
          }
          return {
            text,
            model: req.model,
            provider: 'neon_gateway',
            inputTokens: data.usage?.prompt_tokens,
            outputTokens: data.usage?.completion_tokens,
          };
        } finally {
          clearTimeout(timer);
        }
      } catch (err) {
        gatewayError = err instanceof Error ? err : new Error(String(err));
        opts.logger?.warn('ops_llm_gateway_failed_trying_fallback', { err: gatewayError });
      }

      if (!cfg.ANTHROPIC_API_KEY) {
        throw gatewayError ?? new Error('Neon AI Gateway failed and ANTHROPIC_API_KEY is not set');
      }

      const anthropicModel = stripProviderPrefix(req.model);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const resp = await fetchImpl('https://api.anthropic.com/v1/messages', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-api-key': cfg.ANTHROPIC_API_KEY,
            'anthropic-version': '2023-06-01',
          },
          body: JSON.stringify({
            model: anthropicModel,
            max_tokens: req.maxTokens ?? 2500,
            system: req.systemPrompt,
            messages: [{ role: 'user', content: req.userPrompt }],
          }),
          signal: controller.signal,
        });
        if (!resp.ok) {
          const errText = await resp.text().catch(() => '');
          throw new Error(`Anthropic direct fallback HTTP ${resp.status}: ${errText.slice(0, 300)}`);
        }
        const data = (await resp.json()) as {
          content?: Array<{ type?: string; text?: string }>;
          usage?: { input_tokens?: number; output_tokens?: number };
        };
        const text = (data.content ?? [])
          .filter((c) => c.type === 'text' && typeof c.text === 'string')
          .map((c) => c.text!)
          .join('\n')
          .trim();
        if (!text) {
          throw new Error('Anthropic direct fallback returned empty content');
        }
        return {
          text,
          model: anthropicModel,
          provider: 'anthropic_direct',
          inputTokens: data.usage?.input_tokens,
          outputTokens: data.usage?.output_tokens,
        };
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

// ---------------------------------------------------------------------------
// Strict Proposal Schema & Validation
// ---------------------------------------------------------------------------

export const EVIDENCE_REF_TYPES = [
  'post',
  'feedback',
  'decision_outcome',
  'song',
  'generation',
  'contradiction',
] as const;

export type EvidenceRefType = (typeof EVIDENCE_REF_TYPES)[number];

const evidenceRefSchema = z.object({
  ref_type: z.enum(EVIDENCE_REF_TYPES),
  ref_id: z.string().uuid(),
  is_counter: z.boolean().optional().default(false),
  notes: z.string().max(400).optional(),
});

const suggestedExperimentSchema = z.object({
  title: z.string().trim().min(5).max(160),
  hypothesis: z.string().trim().min(10).max(500),
  plan_patch: z.record(z.string(), z.unknown()),
});

export const lessonProposalSchema = z.object({
  statement: z.string().trim().min(10).max(500),
  scope: z.string().trim().min(1).max(64).optional().default('genre'),
  scope_genre: z.string().trim().min(1).max(64).nullable().optional(),
  evidence_refs: z.array(evidenceRefSchema).min(1).max(20),
  suggested_experiment: suggestedExperimentSchema.nullable().optional(),
  rule_code: z.string().trim().min(1).max(100).nullable().optional(),
  rule_patch: z.record(z.string(), z.unknown()).nullable().optional(),
});

export const lessonSynthesisResponseSchema = z.object({
  proposals: z.array(lessonProposalSchema).max(5),
});

export type LessonProposal = z.infer<typeof lessonProposalSchema>;

const REF_TYPE_TO_TABLE: Readonly<Record<EvidenceRefType, string>> = {
  post: 'posts',
  feedback: 'feedback_events',
  decision_outcome: 'decision_outcomes',
  song: 'songs',
  generation: 'generations',
  contradiction: 'learning_contradictions',
};

function stripJsonCodeFences(raw: string): string {
  const trimmed = raw.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  return fenced ? fenced[1]!.trim() : trimmed;
}

export interface ValidatedProposalsResult {
  validProposals: LessonProposal[];
  rejectedProposals: Array<{ index: number; reasons: string[] }>;
}

/**
 * Parses and strictly validates LLM proposal JSON against:
 * 1. Zod schema (`<= 5` proposals, non-empty `evidence_refs`).
 * 2. Cold-start floor (`baselineN < 15` blocks post-data proposals per §11.2).
 * 3. Existence check in Neon for every `evidence_refs` row.
 * 4. `validateSoftRulePatch` for any `rule_code`/`rule_patch` (rejects hard rules and ceiling violations).
 */
export async function parseAndValidateLessonProposals(
  pool: Queryable,
  rawJsonText: string,
  opts: { allowPostEvidence?: boolean } = {},
): Promise<ValidatedProposalsResult> {
  const allowPostEvidence = opts.allowPostEvidence ?? true;
  const cleaned = stripJsonCodeFences(rawJsonText);
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(cleaned);
  } catch (err) {
    throw new Error(
      `Lesson synthesis LLM returned invalid JSON: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  // Accept either `{ proposals: [...] }` or bare `[...]`
  const normalized = Array.isArray(parsedJson) ? { proposals: parsedJson } : parsedJson;
  const schemaResult = lessonSynthesisResponseSchema.safeParse(normalized);
  if (!schemaResult.success) {
    const detail = schemaResult.error.issues
      .map((i) => `${i.path.join('.') || 'root'}: ${i.message}`)
      .join('; ');
    throw new Error(`Lesson proposals failed schema validation: ${detail}`);
  }

  const validProposals: LessonProposal[] = [];
  const rejectedProposals: Array<{ index: number; reasons: string[] }> = [];

  for (let i = 0; i < schemaResult.data.proposals.length; i += 1) {
    const proposal = schemaResult.data.proposals[i]!;
    const reasons: string[] = [];

    if (!allowPostEvidence && proposal.evidence_refs.some((r) => r.ref_type === 'post')) {
      reasons.push('Cold-start floor (< 15 baseline posts): post-data evidence not allowed yet');
    }

    // Verify every evidence_ref exists in DB
    for (const ref of proposal.evidence_refs) {
      const table = REF_TYPE_TO_TABLE[ref.ref_type];
      const existsRes = await pool.query<{ id: string }>(
        `SELECT id FROM ${table} WHERE id = $1 LIMIT 1`,
        [ref.ref_id],
      );
      if (existsRes.rows.length === 0) {
        reasons.push(`Evidence ref ${ref.ref_type}:${ref.ref_id} does not exist in ${table}`);
      }
    }

    // Validate optional soft-rule patch
    const hasRuleCode = Boolean(proposal.rule_code);
    const hasRulePatch = Boolean(proposal.rule_patch);
    if (hasRuleCode !== hasRulePatch) {
      reasons.push('rule_code and rule_patch must either both be provided or both be omitted');
    } else if (proposal.rule_code && proposal.rule_patch) {
      const ruleRes = await pool.query<RuleRowLike>(
        `SELECT id, code, kind, payload, previous_payload
           FROM rules
          WHERE code = $1
            AND active = true
            AND deleted_at IS NULL
          LIMIT 1`,
        [proposal.rule_code],
      );
      const ruleRow = ruleRes.rows[0];
      if (!ruleRow) {
        reasons.push(`Rule '${proposal.rule_code}' does not exist or is inactive`);
      } else {
        const patchCheck = validateSoftRulePatch(ruleRow, proposal.rule_patch);
        if (!patchCheck.valid) {
          reasons.push(...patchCheck.errors);
        }
      }
    }

    if (reasons.length > 0) {
      rejectedProposals.push({ index: i, reasons });
    } else {
      validProposals.push(proposal);
    }
  }

  return { validProposals, rejectedProposals };
}

// ---------------------------------------------------------------------------
// Evidence Pack & Sunday Scoreboard (§1.6, §11.3, §11.5)
// ---------------------------------------------------------------------------

export interface WeeklyEvidencePack {
  generatedAt: string;
  baselineN: number;
  allowPostEvidence: boolean;
  variantMedians: Array<Record<string, unknown>>;
  gradeMeansByGenre: Array<Record<string, unknown>>;
  topPosts: Array<Record<string, unknown>>;
  bottomPosts: Array<Record<string, unknown>>;
  openContradictions: Array<Record<string, unknown>>;
}

export async function buildWeeklyEvidencePack(
  pool: Queryable,
  now: Date,
): Promise<WeeklyEvidencePack> {
  const [baselineRes, variantRes, gradeRes, topRes, bottomRes, contraRes] = await Promise.all([
    pool.query<{ max_baseline_n: number | string | null }>(
      `SELECT COALESCE(MAX(baseline_n), 0)::int AS max_baseline_n
         FROM post_scores
        WHERE horizon = '72h'`,
    ),
    pool.query<Record<string, unknown>>(
      `SELECT e.code AS experiment_code, ev.code AS variant_code,
              COUNT(ps.id)::int AS n,
              percentile_cont(0.5) WITHIN GROUP (ORDER BY ps.efficiency_score) AS median_e
         FROM experiments e
         JOIN experiment_variants ev ON ev.experiment_id = e.id
         JOIN planning_sessions psess ON psess.variant_id = ev.id
         JOIN generations g ON g.planning_session_id = psess.id
         JOIN posts p ON p.generation_id = g.id
         JOIN post_scores ps ON ps.post_id = p.id AND ps.horizon = '72h'
        WHERE e.status = 'active'
          AND e.deleted_at IS NULL
        GROUP BY e.code, ev.code`,
    ),
    pool.query<Record<string, unknown>>(
      `SELECT COALESCE(gn.slug, 'unscoped') AS genre_slug,
              COUNT(fe.id)::int AS grade_count,
              ROUND(AVG(fe.overall)::numeric, 2) AS avg_overall
         FROM feedback_events fe
         LEFT JOIN songs s ON s.id = fe.song_id
         LEFT JOIN genres gn ON gn.id = s.primary_genre_id
        WHERE fe.actor_type IN ('curator', 'collaborator')
          AND fe.created_at >= $1::timestamptz - interval '14 days'
        GROUP BY COALESCE(gn.slug, 'unscoped')`,
      [now.toISOString()],
    ),
    pool.query<Record<string, unknown>>(
      `SELECT p.id AS post_id, p.platform, ps.formula_version, ps.efficiency_score,
              ps.vs_baseline_ratio, p.caption
         FROM post_scores ps
         JOIN posts p ON p.id = ps.post_id
        WHERE ps.horizon = '72h'
          AND p.published_at >= $1::timestamptz - interval '14 days'
          AND p.status = 'posted'
        ORDER BY ps.vs_baseline_ratio DESC NULLS LAST
        LIMIT 5`,
      [now.toISOString()],
    ),
    pool.query<Record<string, unknown>>(
      `SELECT p.id AS post_id, p.platform, ps.formula_version, ps.efficiency_score,
              ps.vs_baseline_ratio, p.caption
         FROM post_scores ps
         JOIN posts p ON p.id = ps.post_id
        WHERE ps.horizon = '72h'
          AND p.published_at >= $1::timestamptz - interval '14 days'
          AND p.status = 'posted'
        ORDER BY ps.vs_baseline_ratio ASC NULLS LAST
        LIMIT 5`,
      [now.toISOString()],
    ),
    pool.query<Record<string, unknown>>(
      `SELECT lc.id AS contradiction_id, lc.lesson_id, l.statement, lc.counter_summary
         FROM learning_contradictions lc
         JOIN lessons l ON l.id = lc.lesson_id
        WHERE lc.status = 'open'
        ORDER BY lc.created_at DESC
        LIMIT 10`,
    ),
  ]);

  const baselineN = Number(baselineRes.rows[0]?.max_baseline_n ?? 0);
  return {
    generatedAt: now.toISOString(),
    baselineN,
    allowPostEvidence: baselineN >= 15,
    variantMedians: variantRes.rows,
    gradeMeansByGenre: gradeRes.rows,
    topPosts: topRes.rows,
    bottomPosts: bottomRes.rows,
    openContradictions: contraRes.rows,
  };
}

export interface SundayScoreboardData {
  weekEndingIso: string;
  paidTicketsPerShow: number | null;
  fanVideosOwnedSounds: number;
  avgSaveSharePerView7d: number | null;
  breakoutRate2_5x: number | null;
  breakoutRate5x: number | null;
  spotifyMonthlyListeners: number | null;
  avgAiGradeCuratorCollab: number | null;
  trailing40MakesCount: number;
  trailing40ExplorationShare: number | null;
  explorationShareWarning: string | null;
  weeklySpendUsd: number;
  monthlySpendUsd: number;
  liveSoundBufferCount: number;
  soundBufferWarning: string | null;
}

export function evaluateExplorationShareWarning(
  explorationShare: number | null,
  sampleSize: number,
): string | null {
  if (explorationShare === null || sampleSize < 10) return null;
  if (explorationShare < 0.1 || explorationShare > 0.25) {
    return `Trailing-${sampleSize} exploration share is ${(explorationShare * 100).toFixed(1)}% (outside target 10–25% band).`;
  }
  return null;
}

export async function buildSundayScoreboard(
  pool: Queryable,
  now: Date,
  opts: { soundBufferMin?: number } = {},
): Promise<SundayScoreboardData> {
  const soundBufferMin = opts.soundBufferMin ?? 3;

  const [
    goalsRes,
    fanVideosRes,
    postPerfRes,
    aiGradeRes,
    exploreRes,
    spendRes,
    soundBufRes,
  ] = await Promise.all([
    pool.query<{ progress: Record<string, unknown> }>(
      `SELECT progress
         FROM goals
        WHERE status = 'active'
          AND deleted_at IS NULL
        ORDER BY updated_at DESC
        LIMIT 5`,
    ),
    pool.query<{ total_fan_videos: number | string | null }>(
      `SELECT COALESCE(SUM(latest.fan_videos), 0)::bigint AS total_fan_videos
         FROM (
           SELECT DISTINCT ON (official_sound_id) official_sound_id, fan_videos
             FROM post_stat_snapshots
            WHERE scope = 'sound'
              AND official_sound_id IS NOT NULL
              AND fan_videos IS NOT NULL
            ORDER BY official_sound_id, captured_at DESC
         ) latest`,
    ),
    pool.query<{
      avg_eff: number | string | null;
      scored_n: number | string;
      pop_25_n: number | string;
      pop_50_n: number | string;
    }>(
      `SELECT AVG(ps.efficiency_score) AS avg_eff,
              COUNT(*)::int AS scored_n,
              COUNT(*) FILTER (WHERE ps.vs_baseline_ratio >= 2.5)::int AS pop_25_n,
              COUNT(*) FILTER (WHERE ps.vs_baseline_ratio >= 5.0)::int AS pop_50_n
         FROM post_scores ps
         JOIN posts p ON p.id = ps.post_id
        WHERE ps.horizon = '72h'
          AND p.published_at >= $1::timestamptz - interval '7 days'
          AND p.deleted_at IS NULL`,
      [now.toISOString()],
    ),
    pool.query<{ avg_overall: number | string | null }>(
      `SELECT AVG(overall) AS avg_overall
         FROM feedback_events
        WHERE target_type = 'generation'
          AND actor_type IN ('curator', 'collaborator')
          AND created_at >= $1::timestamptz - interval '7 days'`,
      [now.toISOString()],
    ),
    pool.query<{ total: number | string; explored: number | string }>(
      `SELECT COUNT(*)::int AS total,
              COUNT(*) FILTER (WHERE is_exploration = true)::int AS explored
         FROM (
           SELECT is_exploration
             FROM planning_sessions
            WHERE status IN ('planned', 'closed')
            ORDER BY created_at DESC
            LIMIT 40
         ) recent40`,
    ),
    pool.query<{ week_usd: number | string | null; month_usd: number | string | null }>(
      `SELECT COALESCE(SUM(estimated_usd) FILTER (WHERE day >= ($1::date - 6)), 0) AS week_usd,
              COALESCE(SUM(estimated_usd) FILTER (WHERE date_trunc('month', day) = date_trunc('month', $1::date)), 0) AS month_usd
         FROM cost_daily`,
      [now.toISOString().slice(0, 10)],
    ),
    pool.query<{ live_count: number | string }>(
      `SELECT COUNT(*)::int AS live_count
         FROM official_sounds
        WHERE status = 'live_on_tiktok'
          AND deleted_at IS NULL`,
    ),
  ]);

  let paidTicketsPerShow: number | null = null;
  let spotifyMonthlyListeners: number | null = null;
  for (const row of goalsRes.rows) {
    const p = row.progress ?? {};
    if (paidTicketsPerShow === null && typeof p.paid_tickets_per_show === 'number') {
      paidTicketsPerShow = p.paid_tickets_per_show;
    }
    if (spotifyMonthlyListeners === null && typeof p.spotify_monthly_listeners === 'number') {
      spotifyMonthlyListeners = p.spotify_monthly_listeners;
    }
  }

  const perf = postPerfRes.rows[0];
  const scoredN = Number(perf?.scored_n ?? 0);
  const avgSaveSharePerView7d =
    perf?.avg_eff !== null && perf?.avg_eff !== undefined
      ? Number(Number(perf.avg_eff).toFixed(5))
      : null;
  const breakoutRate2_5x =
    scoredN > 0 ? Number((Number(perf?.pop_25_n ?? 0) / scoredN).toFixed(4)) : null;
  const breakoutRate5x =
    scoredN > 0 ? Number((Number(perf?.pop_50_n ?? 0) / scoredN).toFixed(4)) : null;

  const avgAiRaw = aiGradeRes.rows[0]?.avg_overall;
  const avgAiGradeCuratorCollab =
    avgAiRaw !== null && avgAiRaw !== undefined ? Number(Number(avgAiRaw).toFixed(2)) : null;

  const expRow = exploreRes.rows[0];
  const trailing40MakesCount = Number(expRow?.total ?? 0);
  const trailing40ExplorationShare =
    trailing40MakesCount > 0
      ? Number((Number(expRow?.explored ?? 0) / trailing40MakesCount).toFixed(4))
      : null;
  const explorationShareWarning = evaluateExplorationShareWarning(
    trailing40ExplorationShare,
    trailing40MakesCount,
  );

  const liveSoundBufferCount = Number(soundBufRes.rows[0]?.live_count ?? 0);
  const soundBufferWarning =
    liveSoundBufferCount < soundBufferMin
      ? `Live Official Sound buffer is ${liveSoundBufferCount} (< ${soundBufferMin} minimum; G2-4).`
      : null;

  return {
    weekEndingIso: now.toISOString().slice(0, 10),
    paidTicketsPerShow,
    fanVideosOwnedSounds: Number(fanVideosRes.rows[0]?.total_fan_videos ?? 0),
    avgSaveSharePerView7d,
    breakoutRate2_5x,
    breakoutRate5x,
    spotifyMonthlyListeners,
    avgAiGradeCuratorCollab,
    trailing40MakesCount,
    trailing40ExplorationShare,
    explorationShareWarning,
    weeklySpendUsd: Number(Number(spendRes.rows[0]?.week_usd ?? 0).toFixed(2)),
    monthlySpendUsd: Number(Number(spendRes.rows[0]?.month_usd ?? 0).toFixed(2)),
    liveSoundBufferCount,
    soundBufferWarning,
  };
}

export function formatSundayScoreboardText(
  board: SundayScoreboardData,
  opts: { proposalsInserted: number; llmFailed?: boolean; llmError?: string } = {
    proposalsInserted: 0,
  },
): string {
  const lines = [
    `*WFDJ Sunday Scoreboard — Week Ending ${board.weekEndingIso}*`,
    `• Paid tickets/show: ${board.paidTicketsPerShow ?? 'n/a (manual)'}`,
    `• Owned-sound fan videos: ${board.fanVideosOwnedSounds}`,
    `• 7d avg efficiency (saves+shares/view): ${board.avgSaveSharePerView7d ?? 'n/a'}`,
    `• Breakout rate (2.5× / 5×): ${board.breakoutRate2_5x !== null ? `${(board.breakoutRate2_5x * 100).toFixed(1)}%` : 'n/a'} / ${board.breakoutRate5x !== null ? `${(board.breakoutRate5x * 100).toFixed(1)}%` : 'n/a'}`,
    `• Spotify monthly listeners: ${board.spotifyMonthlyListeners ?? 'n/a (manual)'}`,
    `• Curator/collaborator AI rating (7d): ${board.avgAiGradeCuratorCollab !== null ? `${board.avgAiGradeCuratorCollab}/5` : 'n/a'}`,
    `• Trailing-${board.trailing40MakesCount} exploration share: ${board.trailing40ExplorationShare !== null ? `${(board.trailing40ExplorationShare * 100).toFixed(1)}%` : 'n/a'}`,
    `• Spend (7d / MTD): $${board.weeklySpendUsd.toFixed(2)} / $${board.monthlySpendUsd.toFixed(2)}`,
    `• Live Official Sound buffer: ${board.liveSoundBufferCount}`,
    `• New candidate lessons proposed: ${opts.proposalsInserted}`,
  ];
  if (board.explorationShareWarning) {
    lines.push(`:warning: ${board.explorationShareWarning}`);
  }
  if (board.soundBufferWarning) {
    lines.push(`:warning: ${board.soundBufferWarning}`);
  }
  if (opts.llmFailed) {
    lines.push(
      `:warning: Weekly LLM lesson synthesis unavailable (${opts.llmError ?? 'error'}); posted scoreboard without new proposals.`,
    );
  }
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// `lesson_synthesis` worker job handler
// ---------------------------------------------------------------------------

export interface LessonSynthesisDeps {
  pool: Queryable;
  llmClient: OpsLlmClient;
  logger: Logger;
  slack?: SlackPoster;
  brainChannel: string;
  lessonModel: string;
  soundBufferMin?: number;
  now?: () => Date;
}

const SYNTHESIS_SYSTEM_PROMPT = `You are the WFDJ weekly learning analyst.
Analyze the provided SQL evidence pack and propose AT MOST 5 testable, scoped music-production or posting lessons.
Return STRICT JSON matching:
{"proposals":[{"statement":"...","scope":"genre|transition|hook|posting|global","scope_genre":"slug-or-null","evidence_refs":[{"ref_type":"post|feedback|decision_outcome|song|generation|contradiction","ref_id":"uuid","is_counter":false,"notes":"..."}],"suggested_experiment":{"title":"...","hypothesis":"...","plan_patch":{}},"rule_code":null,"rule_patch":null}]}
Rules:
- Every ref_id MUST come verbatim from the evidence pack. Never invent UUIDs.
- NEVER propose patching any hard.* rule. Only soft.* rules within hard ceilings (pitch_shift <= 3, stretch <= 15).
- If evidence is insufficient, return {"proposals":[]}.`;

/**
 * Creates the Sunday 18:00 CT `lesson_synthesis` batch job handler (WFDJ-PRD.md §11.5).
 * Never holds a Postgres transaction open across the external LLM HTTP call, and fails
 * soft by posting the Sunday Scoreboard even if the LLM fails.
 */
export function createLessonSynthesisHandler(deps: LessonSynthesisDeps): JobHandler {
  return async (ctx: JobContext): Promise<Record<string, unknown>> => {
    const now = (deps.now ?? (() => new Date()))();

    await ctx.progress('building_evidence_pack_and_scoreboard');
    const [evidencePack, scoreboard] = await Promise.all([
      buildWeeklyEvidencePack(deps.pool, now),
      buildSundayScoreboard(deps.pool, now, { soundBufferMin: deps.soundBufferMin }),
    ]);

    let llmFailed = false;
    let llmError: string | undefined;
    let validProposals: LessonProposal[] = [];
    let rejectedCount = 0;
    let llmProvider: string | null = null;

    // External LLM call happens completely outside any Postgres transaction
    await ctx.progress('calling_ops_llm_for_lesson_synthesis');
    try {
      const llmResp = await deps.llmClient.complete({
        systemPrompt: SYNTHESIS_SYSTEM_PROMPT,
        userPrompt: JSON.stringify(evidencePack),
        model: deps.lessonModel,
      });
      llmProvider = llmResp.provider;

      const validated = await parseAndValidateLessonProposals(deps.pool, llmResp.text, {
        allowPostEvidence: evidencePack.allowPostEvidence,
      });
      validProposals = validated.validProposals;
      rejectedCount = validated.rejectedProposals.length;

      if (rejectedCount > 0) {
        deps.logger.warn('lesson_synthesis_proposals_rejected', {
          rejectedProposals: validated.rejectedProposals,
        });
      }
    } catch (err) {
      llmFailed = true;
      llmError = err instanceof Error ? err.message : String(err);
      deps.logger.error('lesson_synthesis_llm_failed_soft', { err });
      await recordIncident(deps.pool, {
        severity: 'warn',
        source: 'lesson_synthesis',
        dedupeKey: `lesson_synthesis:${scoreboard.weekEndingIso}`,
        message: `Weekly lesson synthesis LLM failed; scoreboard posted without proposals: ${llmError.slice(0, 300)}`,
        payload: { week_ending: scoreboard.weekEndingIso },
      });
    }

    // Insert validated candidate lessons + evidence + Approve/Reject cards
    await ctx.progress('inserting_candidate_lessons');
    const insertedLessonIds: string[] = [];

    for (const proposal of validProposals) {
      let scopeGenreId: string | null = null;
      if (proposal.scope_genre) {
        const gRes = await deps.pool.query<{ id: string }>(
          `SELECT id FROM genres WHERE slug = $1 AND deleted_at IS NULL LIMIT 1`,
          [proposal.scope_genre],
        );
        scopeGenreId = gRes.rows[0]?.id ?? null;
      }

      const lessonRes = await deps.pool.query<{ id: string }>(
        `INSERT INTO lessons (
           statement, scope, scope_genre_id, status, confidence,
           rule_code, rule_patch, proposed_by, metadata
         )
         VALUES ($1, $2, $3, 'candidate', 0.300, $4, $5::jsonb, 'lesson_synthesis', $6::jsonb)
         RETURNING id`,
        [
          proposal.statement,
          proposal.scope,
          scopeGenreId,
          proposal.rule_code ?? null,
          proposal.rule_patch ? JSON.stringify(proposal.rule_patch) : null,
          JSON.stringify({
            suggested_experiment: proposal.suggested_experiment ?? null,
            llm_provider: llmProvider,
            week_ending: scoreboard.weekEndingIso,
          }),
        ],
      );

      const lessonId = lessonRes.rows[0]?.id;
      if (!lessonId) continue;
      insertedLessonIds.push(lessonId);

      for (const ref of proposal.evidence_refs) {
        await deps.pool.query(
          `INSERT INTO lesson_evidence (lesson_id, evidence_type, ref_type, ref_id, is_counter, notes)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [
            lessonId,
            ref.is_counter ? 'counter' : ref.ref_type,
            ref.ref_type,
            ref.ref_id,
            ref.is_counter ?? false,
            ref.notes ?? null,
          ],
        );
      }

      await deps.pool.query(
        `INSERT INTO learning_events (kind, lesson_id, summary, actor_type, actor_id, payload)
         VALUES ('lesson_proposed', $1, $2, 'system', 'wfdj-worker', $3::jsonb)`,
        [
          lessonId,
          `Candidate lesson proposed: ${proposal.statement.slice(0, 160)}`,
          JSON.stringify({
            evidence_count: proposal.evidence_refs.length,
            rule_code: proposal.rule_code ?? null,
          }),
        ],
      );

      if (deps.slack) {
        await deps.slack.postMessage({
          channel: deps.brainChannel,
          text: `:bulb: Candidate Lesson \`${lessonId}\`: ${proposal.statement}`,
          blocks: [
            {
              type: 'section',
              text: {
                type: 'mrkdwn',
                text:
                  `*:bulb: Candidate Lesson* (\`${lessonId}\`)\n` +
                  `${proposal.statement}\n` +
                  `Scope: \`${proposal.scope}\`${proposal.scope_genre ? ` (${proposal.scope_genre})` : ''} • Evidence refs: ${proposal.evidence_refs.length}` +
                  (proposal.rule_code ? `\nSoft rule patch (applied only if proven): \`${proposal.rule_code}\`` : ''),
              },
            },
            {
              type: 'actions',
              elements: [
                {
                  type: 'button',
                  style: 'primary',
                  text: { type: 'plain_text', text: 'Approve (Probation)' },
                  action_id: 'lesson_approve',
                  value: lessonId,
                },
                {
                  type: 'button',
                  style: 'danger',
                  text: { type: 'plain_text', text: 'Reject' },
                  action_id: 'lesson_reject',
                  value: lessonId,
                },
              ],
            },
          ],
        });
      }
    }

    // Always post the Sunday Scoreboard (even on LLM failure)
    await ctx.progress('posting_sunday_scoreboard');
    const scoreboardText = formatSundayScoreboardText(scoreboard, {
      proposalsInserted: insertedLessonIds.length,
      llmFailed,
      llmError,
    });
    if (deps.slack) {
      await deps.slack.postMessage({
        channel: deps.brainChannel,
        text: scoreboardText,
      });
    }

    deps.logger.info('lesson_synthesis_completed', {
      proposalsInserted: insertedLessonIds.length,
      rejectedCount,
      llmFailed,
      llmProvider,
      explorationShare: scoreboard.trailing40ExplorationShare,
      liveSoundBufferCount: scoreboard.liveSoundBufferCount,
    });

    return {
      proposalsInserted: insertedLessonIds.length,
      insertedLessonIds,
      rejectedCount,
      llmFailed,
      llmProvider,
      scoreboard,
    };
  };
}
