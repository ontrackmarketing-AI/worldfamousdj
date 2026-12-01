/**
 * Experiment randomization, reward math, and multi-platform decision outcomes
 * (WFDJ-PRD.md §11.3, §11.4, migration 0016).
 */

import {
  sha256Uint32Fraction,
  type AcceptReject,
  type ActorType,
  type OutcomeType,
  type Queryable,
} from '../shared/index.js';

/**
 * Sentinel UUID used in `decision_outcomes_uq`:
 * `UNIQUE (decision_log_id, outcome_type, COALESCE(post_id, '00000000-0000-0000-0000-000000000000'::uuid))`.
 */
export const NIL_UUID = '00000000-0000-0000-0000-000000000000';

export const DEFAULT_EXPLORE_RATE = 0.175;

const CURATOR_WEIGHT = 1.0;
const COLLABORATOR_WEIGHT = 0.5;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Deterministic hash-based exploration gate per WFDJ-PRD.md §11.3:
 * `u = uint32(sha256(planning_session_id)[0:4]) / 2^32`; explore iff `u < exploreRate`.
 */
export function shouldExplore(
  planningSessionId: string,
  exploreRate = DEFAULT_EXPLORE_RATE,
): boolean {
  if (!planningSessionId) {
    throw new Error('planningSessionId must be a non-empty string');
  }
  if (!Number.isFinite(exploreRate) || exploreRate < 0 || exploreRate > 1) {
    throw new Error(`exploreRate must be in [0, 1], got ${exploreRate}`);
  }
  if (exploreRate === 0) return false;
  if (exploreRate === 1) return true;
  return sha256Uint32Fraction(planningSessionId, 0) < exploreRate;
}

export interface VariantWithCount {
  id: string;
  code?: string;
  assignmentCount: number;
  plan_patch?: Record<string, unknown>;
}

/**
 * Picks the experiment variant with the fewest assignments so far; ties are
 * broken deterministically using bytes 4..8 of `sha256(planningSessionId)` (§11.3).
 */
export function pickBalancedVariant<T extends VariantWithCount>(
  planningSessionId: string,
  variantsWithCounts: readonly T[],
): T {
  if (!planningSessionId) {
    throw new Error('planningSessionId must be a non-empty string');
  }
  if (variantsWithCounts.length === 0) {
    throw new Error('pickBalancedVariant requires at least one variant');
  }

  let minCount = Infinity;
  for (const v of variantsWithCounts) {
    if (v.assignmentCount < minCount) {
      minCount = v.assignmentCount;
    }
  }

  const tied = variantsWithCounts
    .filter((v) => v.assignmentCount === minCount)
    .sort((a, b) => a.id.localeCompare(b.id));

  if (tied.length === 1) {
    return tied[0]!;
  }

  const tieFrac = sha256Uint32Fraction(planningSessionId, 4);
  const idx = Math.min(tied.length - 1, Math.floor(tieFrac * tied.length));
  return tied[idx]!;
}

export interface GradeInput {
  actorType: ActorType;
  actorId: string;
  overall: number;
  decision?: AcceptReject | null;
  createdAt?: Date | string;
}

export interface GradeRewardResult {
  rGrade: number;
  success: boolean;
  totalWeight: number;
  actorCount: number;
}

function toTimestampMs(val: Date | string | undefined, fallbackIndex: number): number {
  if (val instanceof Date) return val.getTime();
  if (typeof val === 'string') {
    const parsed = Date.parse(val);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallbackIndex;
}

/**
 * Computes human grade reward per WFDJ-PRD.md §11.4:
 * `r_grade = Σ w·(overall - 3)/2 / Σ w` over the latest grade per human actor
 * (`w = 1.0` curator, `0.5` collaborator; non-human / `crowd` rows ignored).
 * `success` is curator decision == `'accept'` (or collaborator's if no curator grade).
 */
export function computeGradeReward(grades: readonly GradeInput[]): GradeRewardResult | null {
  const latestByActor = new Map<string, { grade: GradeInput; ts: number; idx: number }>();

  grades.forEach((grade, idx) => {
    if (grade.actorType !== 'curator' && grade.actorType !== 'collaborator') {
      return;
    }
    if (!Number.isFinite(grade.overall)) {
      return;
    }
    const key = `${grade.actorType}:${grade.actorId}`;
    const ts = toTimestampMs(grade.createdAt, idx);
    const existing = latestByActor.get(key);
    if (!existing || ts > existing.ts || (ts === existing.ts && idx >= existing.idx)) {
      latestByActor.set(key, { grade, ts, idx });
    }
  });

  if (latestByActor.size === 0) {
    return null;
  }

  let weightedSum = 0;
  let totalWeight = 0;
  let latestCurator: { grade: GradeInput; ts: number; idx: number } | null = null;
  let latestCollab: { grade: GradeInput; ts: number; idx: number } | null = null;

  for (const entry of latestByActor.values()) {
    const { grade } = entry;
    const w = grade.actorType === 'curator' ? CURATOR_WEIGHT : COLLABORATOR_WEIGHT;
    const normalized = clamp((grade.overall - 3) / 2, -1, 1);
    weightedSum += w * normalized;
    totalWeight += w;

    if (grade.actorType === 'curator') {
      if (!latestCurator || entry.ts >= latestCurator.ts) {
        latestCurator = entry;
      }
    } else if (!latestCollab || entry.ts >= latestCollab.ts) {
      latestCollab = entry;
    }
  }

  const rGrade = clamp(weightedSum / totalWeight, -1, 1);

  let success: boolean;
  if (latestCurator?.grade.decision) {
    success = latestCurator.grade.decision === 'accept';
  } else if (latestCollab?.grade.decision) {
    success = latestCollab.grade.decision === 'accept';
  } else {
    success = rGrade > 0;
  }

  return {
    rGrade: Number(rGrade.toFixed(6)),
    success,
    totalWeight,
    actorCount: latestByActor.size,
  };
}

export interface PostRewardResult {
  rPost: number;
  vsBaselineRatio: number | null;
  success: boolean;
}

/**
 * Zero-safe post performance reward per WFDJ-PRD.md §11.2 & §11.4:
 * - `E === 0` (or `<= 0`) -> `r_post = -1.0`
 * - `baselineMedian <= 0` (or null/non-finite) -> `r_post = 0.0` (`vsBaselineRatio = null`)
 * - else `clamp(Math.log2(E / baselineMedian), -2, 2) / 2` in `[-1, 1]`,
 *   `success = vsBaselineRatio >= 1.0`.
 */
export function computePostReward(
  efficiency: number,
  baselineMedian: number | null | undefined,
): PostRewardResult {
  const validBaseline =
    baselineMedian !== null &&
    baselineMedian !== undefined &&
    Number.isFinite(baselineMedian) &&
    baselineMedian > 0;

  if (!Number.isFinite(efficiency) || efficiency <= 0) {
    return {
      rPost: -1.0,
      vsBaselineRatio: validBaseline ? 0 : null,
      success: false,
    };
  }

  if (!validBaseline) {
    return {
      rPost: 0.0,
      vsBaselineRatio: null,
      success: false,
    };
  }

  const ratio = efficiency / baselineMedian;
  const rPost = clamp(Math.log2(ratio), -2, 2) / 2;
  return {
    rPost: Number(rPost.toFixed(6)),
    vsBaselineRatio: Number(ratio.toFixed(6)),
    success: ratio >= 1.0,
  };
}

/**
 * Combined reward per WFDJ-PRD.md §11.4:
 * `R = 0.4 * r_grade + 0.6 * r_post_72h` when a 72 h post score exists, else `r_grade`.
 */
export function computeCombinedReward(
  rGrade: number,
  rPost72h?: number | null,
): number {
  if (rPost72h !== undefined && rPost72h !== null && Number.isFinite(rPost72h)) {
    return Number(clamp(0.4 * rGrade + 0.6 * rPost72h, -1, 1).toFixed(6));
  }
  return Number(clamp(rGrade, -1, 1).toFixed(6));
}

export interface UpsertDecisionOutcomeParams {
  decisionLogId: string;
  outcomeType: OutcomeType;
  postId?: string | null;
  success: boolean;
  score: number;
  notes?: string | null;
  payload?: Record<string, unknown>;
}

export interface DecisionOutcomeRow {
  id: string;
  decision_log_id: string;
  outcome_type: OutcomeType;
  post_id: string | null;
  success: boolean | null;
  score: string | number | null;
  notes: string | null;
  payload: Record<string, unknown>;
  created_at: Date;
}

const UPSERT_DECISION_OUTCOME_SQL = `
INSERT INTO decision_outcomes (
  decision_log_id, outcome_type, post_id, success, score, notes, payload
)
VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
ON CONFLICT (
  decision_log_id,
  outcome_type,
  COALESCE(post_id, '00000000-0000-0000-0000-000000000000'::uuid)
)
DO UPDATE SET
  success = EXCLUDED.success,
  score   = EXCLUDED.score,
  notes   = COALESCE(EXCLUDED.notes, decision_outcomes.notes),
  payload = decision_outcomes.payload || EXCLUDED.payload
RETURNING *`;

/**
 * Upserts a `decision_outcomes` row against the multi-platform unique index
 * `(decision_log_id, outcome_type, COALESCE(post_id, '00000000-0000-0000-0000-000000000000'::uuid))`
 * so TikTok, Instagram Reels, and YouTube Shorts posts for the same plan never collide.
 */
export async function upsertDecisionOutcome(
  client: Queryable,
  params: UpsertDecisionOutcomeParams,
): Promise<DecisionOutcomeRow> {
  const res = await client.query<DecisionOutcomeRow>(UPSERT_DECISION_OUTCOME_SQL, [
    params.decisionLogId,
    params.outcomeType,
    params.postId ?? null,
    params.success,
    Number(clamp(params.score, -1, 1).toFixed(4)),
    params.notes ?? null,
    JSON.stringify(params.payload ?? {}),
  ]);
  const row = res.rows[0];
  if (!row) {
    throw new Error(
      `upsertDecisionOutcome returned no row for decision_log_id=${params.decisionLogId}`,
    );
  }
  return row;
}

/**
 * Links combined reward (`R > 0`) onto `lesson_applications` for a planning session / generation
 * so `nightly_rollup` can apply confidence updates exactly once via `confidence_applied_at`.
 */
export async function linkLessonApplicationOutcomes(
  client: Queryable,
  params: {
    planningSessionId?: string | null;
    generationId?: string | null;
    combinedReward: number;
    now?: Date;
  },
): Promise<number> {
  if (!params.planningSessionId && !params.generationId) {
    return 0;
  }
  const outcomeSuccess = params.combinedReward > 0;
  const linkedAt = (params.now ?? new Date()).toISOString();

  const res = await client.query(
    `UPDATE lesson_applications
        SET outcome_success   = $1,
            outcome_linked_at = $2
      WHERE confidence_applied_at IS NULL
        AND (
          ($3::uuid IS NOT NULL AND planning_session_id = $3::uuid)
          OR ($4::uuid IS NOT NULL AND generation_id = $4::uuid)
        )`,
    [outcomeSuccess, linkedAt, params.planningSessionId ?? null, params.generationId ?? null],
  );
  return res.rowCount ?? 0;
}
