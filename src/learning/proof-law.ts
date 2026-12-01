/**
 * 6-Condition Proof Law, exact/tie-corrected one-sided Mann–Whitney U test,
 * Holm–Bonferroni multiple-arm adjustment, and reversible soft-rule patching
 * (WFDJ-PRD.md §11.5, migration 0016 & 0018).
 */

import { z } from 'zod';
import type { Queryable, RuleKind } from '../shared/index.js';

// ---------------------------------------------------------------------------
// Statistical primitives: erf, normal CDF, Mann-Whitney U, Holm-Bonferroni
// ---------------------------------------------------------------------------

/**
 * Abramowitz & Stegun 7.1.26 approximation of `erf(x)` (max error < 1.5e-7).
 */
function erf(x: number): number {
  const sign = x < 0 ? -1 : 1;
  const ax = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * ax);
  const poly =
    t *
    (0.254829592 +
      t *
        (-0.284496736 +
          t * (1.421413741 + t * (-1.453152027 + t * 1.061405429))));
  return sign * (1 - poly * Math.exp(-ax * ax));
}

function normalUpperTail(z: number): number {
  return 0.5 * (1 - erf(z / Math.SQRT2));
}

function computeBinomial(n: number, k: number): number {
  const kk = Math.min(k, n - k);
  let res = 1;
  for (let i = 1; i <= kk; i += 1) {
    res = (res * (n - kk + i)) / i;
  }
  return res;
}

/**
 * Exact discrete Mann-Whitney U upper-tail probability `P(U >= uObs)` under no ties
 * via dynamic programming over `c(i, j, u)` (fast for `n1, n2 <= 20`).
 */
function exactMannWhitneyUpperTail(n1: number, n2: number, uObs: number): number {
  const maxU = n1 * n2;
  const target = Math.ceil(uObs - 1e-12);
  if (target <= 0) return 1.0;
  if (target > maxU) return 0.0;

  // dp[j][u] = number of sequences of i items from group 1 and j from group 2 with U = u
  let prev: Float64Array[] = Array.from({ length: n2 + 1 }, () => new Float64Array(maxU + 1));
  for (let j = 0; j <= n2; j += 1) {
    prev[j]![0] = 1;
  }

  for (let i = 1; i <= n1; i += 1) {
    const curr: Float64Array[] = Array.from({ length: n2 + 1 }, () => new Float64Array(maxU + 1));
    curr[0]![0] = 1;
    for (let j = 1; j <= n2; j += 1) {
      const limit = i * j;
      const curRow = curr[j]!;
      const leftRow = curr[j - 1]!;
      const upRow = prev[j]!;
      for (let u = 0; u <= limit; u += 1) {
        let ways = leftRow[u]!;
        if (u >= j) {
          ways += upRow[u - j]!;
        }
        curRow[u] = ways;
      }
    }
    prev = curr;
  }

  const dist = prev[n2]!;
  let tailWays = 0;
  for (let u = target; u <= maxU; u += 1) {
    tailWays += dist[u]!;
  }
  const totalWays = computeBinomial(n1 + n2, n1);
  return Math.min(1, Math.max(0, tailWays / totalWays));
}

export interface MannWhitneyResult {
  u: number;
  z: number;
  pValue: number;
  method: 'exact' | 'normal_approx';
  n1: number;
  n2: number;
}

/**
 * One-sided Mann–Whitney U test (`H1: treatment > control`).
 * Uses exact DP distribution when there are no ties and `n1, n2 <= 20`,
 * otherwise uses the tie-corrected normal approximation with continuity correction.
 */
export function mannWhitneyUOneSided(
  treatment: readonly number[],
  control: readonly number[],
): MannWhitneyResult {
  const t = treatment.filter((v) => Number.isFinite(v));
  const c = control.filter((v) => Number.isFinite(v));
  const n1 = t.length;
  const n2 = c.length;
  if (n1 === 0 || n2 === 0) {
    throw new Error('mannWhitneyUOneSided requires non-empty treatment and control arrays');
  }

  const combined: Array<{ value: number; group: 1 | 2 }> = [];
  for (const v of t) combined.push({ value: v, group: 1 });
  for (const v of c) combined.push({ value: v, group: 2 });
  combined.sort((a, b) => a.value - b.value);

  const N = n1 + n2;
  let rankSum1 = 0;
  let tieCorrectionSum = 0;
  let hasTies = false;

  let i = 0;
  while (i < N) {
    let j = i + 1;
    while (j < N && combined[j]!.value === combined[i]!.value) {
      j += 1;
    }
    const count = j - i;
    if (count > 1) {
      hasTies = true;
      tieCorrectionSum += count * count * count - count;
    }
    const avgRank = (i + 1 + j) / 2;
    for (let k = i; k < j; k += 1) {
      if (combined[k]!.group === 1) {
        rankSum1 += avgRank;
      }
    }
    i = j;
  }

  const u = rankSum1 - (n1 * (n1 + 1)) / 2;
  const meanU = (n1 * n2) / 2;

  const varianceFactor = N > 1 ? N + 1 - tieCorrectionSum / (N * (N - 1)) : 0;
  const varianceU = ((n1 * n2) / 12) * Math.max(0, varianceFactor);
  const sigmaU = Math.sqrt(varianceU);

  if (sigmaU === 0) {
    return {
      u,
      z: 0,
      pValue: 1.0,
      method: hasTies ? 'normal_approx' : 'exact',
      n1,
      n2,
    };
  }

  // Continuity-corrected z for one-sided upper tail H1: treatment > control
  const z = (u - meanU - 0.5) / sigmaU;

  if (!hasTies && n1 <= 20 && n2 <= 20) {
    const pValue = exactMannWhitneyUpperTail(n1, n2, u);
    return {
      u,
      z: Number(z.toFixed(6)),
      pValue: Number(pValue.toFixed(8)),
      method: 'exact',
      n1,
      n2,
    };
  }

  const pValue = Math.min(1, Math.max(0, normalUpperTail(z)));
  return {
    u,
    z: Number(z.toFixed(6)),
    pValue: Number(pValue.toFixed(8)),
    method: 'normal_approx',
    n1,
    n2,
  };
}

/**
 * Holm–Bonferroni step-down family-wise error rate adjustment across `m` tests.
 * Preserves input ordering; each returned adjusted p-value lies in `[0, 1]`.
 */
export function holmBonferroni(pValues: readonly number[]): number[] {
  const m = pValues.length;
  if (m === 0) return [];

  const indexed = pValues.map((p, idx) => ({
    idx,
    p: Number.isFinite(p) ? Math.min(1, Math.max(0, p)) : 1,
  }));
  indexed.sort((a, b) => a.p - b.p);

  const adjusted = new Array<number>(m);
  let runningMax = 0;
  for (let k = 0; k < m; k += 1) {
    const rawAdj = (m - k) * indexed[k]!.p;
    runningMax = Math.min(1, Math.max(runningMax, rawAdj));
    adjusted[indexed[k]!.idx] = Number(runningMax.toFixed(8));
  }
  return adjusted;
}

// ---------------------------------------------------------------------------
// 6-Condition Proof Law (§11.5)
// ---------------------------------------------------------------------------

export type ProofFormulaVersion = 'v1_saves_share' | 'v1_shares_only';

export interface ExperimentPostSample {
  postId: string;
  variantId: string;
  publishedAt: Date | string;
  efficiencySavesShare?: number | null;
  efficiencySharesOnly?: number | null;
}

export interface VariantTasteSummary {
  /** Human accept rate in `[0, 1]` (e.g. `0.75` = 75%). */
  acceptRate: number;
  /** Mean `r_grade` in `[-1, 1]`. */
  meanRGrade: number;
  gradedCount?: number;
}

export interface ExperimentProofInput {
  experimentId?: string;
  controlVariantId: string;
  variantIds: readonly string[];
  posts: readonly ExperimentPostSample[];
  tasteByVariant: Readonly<Record<string, VariantTasteSummary | undefined>>;
  minNPerVariant?: number;
  minWeeks?: number;
  minPostsPerVariantPerWeek?: number;
  savesCoverageThreshold?: number;
  liftThreshold?: number;
  maxAcceptRateDropPp?: number;
  maxGradeDrop?: number;
  alpha?: number;
}

export interface ProofConditionOutcome {
  passed: boolean;
  detail: string;
}

export interface ProofArmEvaluation {
  variantId: string;
  n: number;
  medianEfficiency: number;
  controlMedianEfficiency: number;
  liftRatio: number | null;
  qualifyingWeeks: string[];
  weeksBeatingControl: string[];
  acceptRateDrop: number | null;
  gradeDrop: number | null;
  mannWhitney: MannWhitneyResult | null;
  rawPValue: number | null;
  adjustedPValue: number | null;
  conditions: {
    c1_sampleSize: ProofConditionOutcome;
    c2_isoWeeks: ProofConditionOutcome;
    c3_effectLift: ProofConditionOutcome;
    c4_weeklyConsistency: ProofConditionOutcome;
    c5_survivorshipTaste: ProofConditionOutcome;
    c6_mannWhitneyHolm: ProofConditionOutcome;
  };
  passedAll: boolean;
}

export interface ExperimentProofResult {
  passed: boolean;
  winnerVariantId: string | null;
  formulaUsed: ProofFormulaVersion;
  savesCoverage: number;
  conditionsReadyForEvaluation: boolean;
  conditions: {
    c1_sampleSize: ProofConditionOutcome;
    c2_isoWeeks: ProofConditionOutcome;
    c3_effectLift: ProofConditionOutcome;
    c4_weeklyConsistency: ProofConditionOutcome;
    c5_survivorshipTaste: ProofConditionOutcome;
    c6_mannWhitneyHolm: ProofConditionOutcome;
  };
  armResults: ProofArmEvaluation[];
}

function medianOf(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return sorted[mid]!;
  }
  return (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/**
 * Returns canonical UTC ISO-8601 week identifier `YYYY-Www` (e.g. `2026-W49`).
 */
export function getIsoWeekKey(input: Date | string): string {
  const raw = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(raw.getTime())) {
    throw new Error(`Invalid date for ISO week calculation: ${String(input)}`);
  }
  const d = new Date(Date.UTC(raw.getUTCFullYear(), raw.getUTCMonth(), raw.getUTCDate()));
  const dayNum = d.getUTCDay() || 7; // Monday=1 .. Sunday=7
  d.setUTCDate(d.getUTCDate() + 4 - dayNum); // Thursday of the ISO week
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((d.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

/**
 * Evaluates all 6 Proof Law conditions (WFDJ-PRD.md §11.5):
 * 1. Every variant has >= `minNPerVariant` (8) posts at 72 h under one consistent formula
 *    (`v1_saves_share` if >= 80% of experiment posts have saves, else `v1_shares_only`).
 * 2. Spans >= 2 distinct ISO weeks with >= 3 posts/variant in each of 2 weeks.
 * 3. Winner median E / control median E >= 1.25.
 * 4. Winner beats control in each of those 2 ISO weeks separately.
 * 5. Survivorship/taste non-regression: winner accept rate not > 15pp below control AND
 *    mean `r_grade` not > 0.25 below control.
 * 6. One-sided Mann–Whitney U test with Holm–Bonferroni adjusted `p < 0.10`.
 */
export function evaluateExperimentProof(input: ExperimentProofInput): ExperimentProofResult {
  const minN = input.minNPerVariant ?? 8;
  const minWeeks = input.minWeeks ?? 2;
  const minPerWeek = input.minPostsPerVariantPerWeek ?? 3;
  const savesCoverageThreshold = input.savesCoverageThreshold ?? 0.8;
  const liftThreshold = input.liftThreshold ?? 1.25;
  const maxAcceptDrop = input.maxAcceptRateDropPp ?? 0.15;
  const maxGradeDrop = input.maxGradeDrop ?? 0.25;
  const alpha = input.alpha ?? 0.1;

  const uniqueVariants = Array.from(new Set([input.controlVariantId, ...input.variantIds]));
  const treatmentVariants = uniqueVariants.filter((v) => v !== input.controlVariantId);

  // Determine single consistent formula across the experiment
  const totalPosts = input.posts.length;
  const postsWithSaves = input.posts.filter(
    (p) => p.efficiencySavesShare !== null && p.efficiencySavesShare !== undefined && Number.isFinite(p.efficiencySavesShare),
  ).length;
  const savesCoverage = totalPosts > 0 ? postsWithSaves / totalPosts : 0;
  const formulaUsed: ProofFormulaVersion =
    savesCoverage >= savesCoverageThreshold ? 'v1_saves_share' : 'v1_shares_only';

  // Bucket valid efficiency values and ISO weeks per variant under the chosen formula
  const valuesByVariant = new Map<string, number[]>();
  const weeklyValuesByVariant = new Map<string, Map<string, number[]>>();
  for (const vid of uniqueVariants) {
    valuesByVariant.set(vid, []);
    weeklyValuesByVariant.set(vid, new Map());
  }

  for (const post of input.posts) {
    if (!valuesByVariant.has(post.variantId)) continue;
    const val =
      formulaUsed === 'v1_saves_share'
        ? post.efficiencySavesShare
        : post.efficiencySharesOnly;
    if (val === null || val === undefined || !Number.isFinite(val)) continue;

    valuesByVariant.get(post.variantId)!.push(val);
    const week = getIsoWeekKey(post.publishedAt);
    const weekMap = weeklyValuesByVariant.get(post.variantId)!;
    const arr = weekMap.get(week) ?? [];
    arr.push(val);
    weekMap.set(week, arr);
  }

  // Condition 1 (experiment-wide): every variant has >= minN posts under consistent formula
  const variantCounts = uniqueVariants.map((vid) => ({
    vid,
    n: valuesByVariant.get(vid)!.length,
  }));
  const c1GlobalPassed =
    treatmentVariants.length > 0 && variantCounts.every((vc) => vc.n >= minN);
  const c1Global: ProofConditionOutcome = {
    passed: c1GlobalPassed,
    detail: c1GlobalPassed
      ? `All ${uniqueVariants.length} variants have >= ${minN} posts under ${formulaUsed}`
      : `Insufficient 72h posts under ${formulaUsed}: ${variantCounts.map((vc) => `${vc.vid}=${vc.n}`).join(', ')} (need >= ${minN})`,
  };

  // Condition 2 (experiment-wide): >= 2 distinct ISO weeks with >= 3 posts per variant in each
  const allWeeks = new Set<string>();
  for (const weekMap of weeklyValuesByVariant.values()) {
    for (const w of weekMap.keys()) allWeeks.add(w);
  }
  const globalQualifyingWeeks = Array.from(allWeeks)
    .filter((week) =>
      uniqueVariants.every(
        (vid) => (weeklyValuesByVariant.get(vid)!.get(week)?.length ?? 0) >= minPerWeek,
      ),
    )
    .sort();

  const c2GlobalPassed = globalQualifyingWeeks.length >= minWeeks;
  const c2Global: ProofConditionOutcome = {
    passed: c2GlobalPassed,
    detail: c2GlobalPassed
      ? `Spans ${globalQualifyingWeeks.length} qualifying ISO weeks (${globalQualifyingWeeks.join(', ')}) with >= ${minPerWeek}/variant/week`
      : `Only ${globalQualifyingWeeks.length} ISO week(s) have >= ${minPerWeek} posts for every variant (need >= ${minWeeks})`,
  };

  const controlValues = valuesByVariant.get(input.controlVariantId) ?? [];
  const controlMedian = medianOf(controlValues);
  const controlWeeks = weeklyValuesByVariant.get(input.controlVariantId)!;
  const controlTaste = input.tasteByVariant[input.controlVariantId];

  // Compute Mann-Whitney U raw p-values across ALL treatment arms so Holm-Bonferroni corrects for all arms
  const rawResults: Array<{
    variantId: string;
    mw: MannWhitneyResult | null;
    rawP: number;
  }> = treatmentVariants.map((vid) => {
    const tVals = valuesByVariant.get(vid) ?? [];
    if (tVals.length > 0 && controlValues.length > 0) {
      const mw = mannWhitneyUOneSided(tVals, controlValues);
      return { variantId: vid, mw, rawP: mw.pValue };
    }
    return { variantId: vid, mw: null, rawP: 1.0 };
  });

  const adjustedPValues = holmBonferroni(rawResults.map((r) => r.rawP));

  const armResults: ProofArmEvaluation[] = treatmentVariants.map((vid, armIdx) => {
    const tVals = valuesByVariant.get(vid) ?? [];
    const tMedian = medianOf(tVals);
    const tWeeks = weeklyValuesByVariant.get(vid)!;
    const tTaste = input.tasteByVariant[vid];

    // C1 for arm (requires global C1: every variant >= minN)
    const c1Arm: ProofConditionOutcome = {
      passed: c1GlobalPassed,
      detail: c1Global.detail,
    };

    // C2 for arm: global qualifying weeks (every variant >= 3 in >= 2 weeks)
    const armQualifyingWeeks = globalQualifyingWeeks.filter(
      (w) =>
        (tWeeks.get(w)?.length ?? 0) >= minPerWeek &&
        (controlWeeks.get(w)?.length ?? 0) >= minPerWeek,
    );
    const c2ArmPassed = c2GlobalPassed && armQualifyingWeeks.length >= minWeeks;
    const c2Arm: ProofConditionOutcome = {
      passed: c2ArmPassed,
      detail: c2ArmPassed
        ? `Qualifying ISO weeks: ${armQualifyingWeeks.join(', ')}`
        : c2Global.detail,
    };

    // C3: median E lift >= 1.25 (zero-safe)
    const liftRatio = controlMedian > 0 ? tMedian / controlMedian : null;
    const c3Passed = liftRatio !== null && liftRatio >= liftThreshold - 1e-12;
    const c3Arm: ProofConditionOutcome = {
      passed: c3Passed,
      detail:
        liftRatio === null
          ? 'Control median efficiency is 0; lift ratio undefined'
          : `Lift ratio ${liftRatio.toFixed(3)}x (${c3Passed ? '>=' : '<'} ${liftThreshold}x)`,
    };

    // C4: winner beats control in each of at least 2 qualifying ISO weeks separately
    const weeksBeatingControl = armQualifyingWeeks.filter((week) => {
      const wT = medianOf(tWeeks.get(week) ?? []);
      const wC = medianOf(controlWeeks.get(week) ?? []);
      return wT > wC;
    });
    const c4Passed =
      armQualifyingWeeks.length >= minWeeks && weeksBeatingControl.length >= minWeeks;
    const c4Arm: ProofConditionOutcome = {
      passed: c4Passed,
      detail: c4Passed
        ? `Beat control separately in ${weeksBeatingControl.length} qualifying weeks (${weeksBeatingControl.join(', ')})`
        : `Beat control in ${weeksBeatingControl.length}/${armQualifyingWeeks.length} qualifying weeks (need >= ${minWeeks})`,
    };

    // C5: survivorship / taste non-regression
    let acceptRateDrop: number | null = null;
    let gradeDrop: number | null = null;
    let c5Passed = false;
    let c5Detail: string;
    if (!controlTaste || !tTaste) {
      c5Detail = 'Missing human accept rate or r_grade summary for control or treatment';
    } else {
      acceptRateDrop = controlTaste.acceptRate - tTaste.acceptRate;
      gradeDrop = controlTaste.meanRGrade - tTaste.meanRGrade;
      const acceptOk = acceptRateDrop <= maxAcceptDrop + 1e-9;
      const gradeOk = gradeDrop <= maxGradeDrop + 1e-9;
      c5Passed = acceptOk && gradeOk;
      c5Detail = c5Passed
        ? `Taste non-regression OK (accept delta=${(-acceptRateDrop * 100).toFixed(1)}pp, r_grade delta=${(-gradeDrop).toFixed(3)})`
        : `Taste regression failed (accept drop=${(acceptRateDrop * 100).toFixed(1)}pp max=${(maxAcceptDrop * 100).toFixed(1)}pp; r_grade drop=${gradeDrop.toFixed(3)} max=${maxGradeDrop})`;
    }
    const c5Arm: ProofConditionOutcome = { passed: c5Passed, detail: c5Detail };

    // C6: one-sided Mann-Whitney U with Holm-Bonferroni adjusted p < 0.10
    const mw = rawResults[armIdx]!.mw;
    const rawP = mw ? mw.pValue : null;
    const adjP = mw ? adjustedPValues[armIdx]! : null;
    const c6Passed = adjP !== null && adjP < alpha;
    const c6Arm: ProofConditionOutcome = {
      passed: c6Passed,
      detail:
        adjP === null
          ? 'Mann-Whitney U test could not be computed'
          : `Holm-Bonferroni adjusted p=${adjP.toFixed(4)} (raw p=${rawP!.toFixed(4)}, alpha=${alpha})`,
    };

    const passedAll =
      c1Arm.passed &&
      c2Arm.passed &&
      c3Arm.passed &&
      c4Arm.passed &&
      c5Arm.passed &&
      c6Arm.passed;

    return {
      variantId: vid,
      n: tVals.length,
      medianEfficiency: Number(tMedian.toFixed(6)),
      controlMedianEfficiency: Number(controlMedian.toFixed(6)),
      liftRatio: liftRatio === null ? null : Number(liftRatio.toFixed(6)),
      qualifyingWeeks: armQualifyingWeeks,
      weeksBeatingControl,
      acceptRateDrop: acceptRateDrop === null ? null : Number(acceptRateDrop.toFixed(6)),
      gradeDrop: gradeDrop === null ? null : Number(gradeDrop.toFixed(6)),
      mannWhitney: mw,
      rawPValue: rawP,
      adjustedPValue: adjP,
      conditions: {
        c1_sampleSize: c1Arm,
        c2_isoWeeks: c2Arm,
        c3_effectLift: c3Arm,
        c4_weeklyConsistency: c4Arm,
        c5_survivorshipTaste: c5Arm,
        c6_mannWhitneyHolm: c6Arm,
      },
      passedAll,
    };
  });

  // Pick winning arm if one or more pass all 6 conditions
  const passingArms = armResults
    .filter((a) => a.passedAll)
    .sort((a, b) => {
      const liftDiff = (b.liftRatio ?? 0) - (a.liftRatio ?? 0);
      if (Math.abs(liftDiff) > 1e-9) return liftDiff;
      return (a.adjustedPValue ?? 1) - (b.adjustedPValue ?? 1);
    });

  const winner = passingArms[0] ?? null;

  // For summary conditions when no arm passes all 6, report the best arm's condition breakdown
  const bestArm =
    winner ??
    [...armResults].sort((a, b) => {
      const aPass = Object.values(a.conditions).filter((c) => c.passed).length;
      const bPass = Object.values(b.conditions).filter((c) => c.passed).length;
      if (bPass !== aPass) return bPass - aPass;
      return (b.liftRatio ?? -1) - (a.liftRatio ?? -1);
    })[0];

  const defaultFail = (label: string): ProofConditionOutcome => ({
    passed: false,
    detail: `No treatment arm available to evaluate ${label}`,
  });

  return {
    passed: winner !== null,
    winnerVariantId: winner ? winner.variantId : null,
    formulaUsed,
    savesCoverage: Number(savesCoverage.toFixed(4)),
    conditionsReadyForEvaluation: c1GlobalPassed && c2GlobalPassed,
    conditions: bestArm
      ? bestArm.conditions
      : {
          c1_sampleSize: c1Global,
          c2_isoWeeks: c2Global,
          c3_effectLift: defaultFail('effect lift'),
          c4_weeklyConsistency: defaultFail('weekly consistency'),
          c5_survivorshipTaste: defaultFail('survivorship/taste'),
          c6_mannWhitneyHolm: defaultFail('Mann-Whitney U'),
        },
    armResults,
  };
}

// ---------------------------------------------------------------------------
// Reversible soft-rule validation, patch application & revert (§11.5)
// ---------------------------------------------------------------------------

export const HARD_RULE_CEILINGS = {
  pitch_shift_ceiling: 3,
  owned_pitch_shift_ceiling: 1,
  stretch_ceiling: 15,
} as const;

export interface RuleRowLike {
  id?: string;
  code: string;
  kind: RuleKind;
  payload: Record<string, unknown>;
  previous_payload?: Record<string, unknown> | null;
}

const SOFT_RULE_SCHEMAS: Readonly<Record<string, z.ZodType<Record<string, unknown>>>> = {
  'soft.pitch_shift_semitones': z
    .object({
      max: z.number().int().min(0).max(HARD_RULE_CEILINGS.pitch_shift_ceiling),
      owned_max: z.number().int().min(0).max(HARD_RULE_CEILINGS.owned_pitch_shift_ceiling),
    })
    .strict(),
  'soft.energy_lift': z
    .object({
      allowed: z
        .array(z.number().int().min(0).max(HARD_RULE_CEILINGS.pitch_shift_ceiling))
        .min(1)
        .max(4),
    })
    .strict(),
  'soft.max_stretch_pct': z
    .object({
      max_stretch_pct: z
        .number()
        .positive()
        .max(HARD_RULE_CEILINGS.stretch_ceiling),
    })
    .strict(),
  'soft.owned_solo_window': z
    .object({
      bars: z.number().min(1).max(8),
      min_sec: z.number().min(2.0).max(15.0),
      silence_dbfs: z.number().min(-90).max(-30),
    })
    .strict(),
  'soft.lufs_club_social': z.record(
    z.string().min(1),
    z
      .object({
        target: z.number().min(-14.0).max(-4.0),
        tol: z.number().min(0.2).max(3.0),
      })
      .strict(),
  ),
  'soft.drop_detect': z
    .object({
      mix_db: z.number().min(1).max(20),
      bass_db: z.number().min(1).max(24),
      sub_db: z.number().min(1).max(30),
    })
    .strict(),
  'soft.pop_thresholds': z
    .object({
      min_baseline_n: z.number().int().min(5).max(100),
      min_views: z.number().int().min(100).max(1_000_000),
      efficiency_ratio: z.number().min(1.1).max(20),
      breakout_ratio: z.number().min(1.5).max(50),
      sound_videos_per_day: z.number().min(1).max(500),
      sound_velocity_mult: z.number().min(1.1).max(20),
      kill_or_pivot_posts: z.number().int().min(10).max(500),
      kill_or_pivot_repeat: z.number().int().min(5).max(200),
    })
    .strict(),
  'soft.rightsholder_denylist': z
    .object({
      artists: z.array(z.string().trim().min(1)).max(500),
      labels: z.array(z.string().trim().min(1)).max(500),
    })
    .strict(),
};

export interface SoftRuleValidationResult {
  valid: boolean;
  errors: string[];
  mergedPayload?: Record<string, unknown>;
}

/**
 * Validates that a lesson `rule_patch` targets ONLY a `soft` rule, conforms to its
 * Zod schema, and stays strictly within hard ceilings (`pitch_shift_ceiling = 3`,
 * `stretch_ceiling = 15`).
 */
export function validateSoftRulePatch(
  ruleRow: RuleRowLike,
  patch: unknown,
): SoftRuleValidationResult {
  const errors: string[] = [];

  if (ruleRow.kind === 'hard' || ruleRow.code.startsWith('hard.')) {
    return {
      valid: false,
      errors: [`Rule '${ruleRow.code}' is a hard rule and cannot be patched by lessons`],
    };
  }

  if (
    typeof patch !== 'object' ||
    patch === null ||
    Array.isArray(patch) ||
    Object.keys(patch).length === 0
  ) {
    return {
      valid: false,
      errors: ['rule_patch must be a non-empty plain JSON object'],
    };
  }

  const patchObj = patch as Record<string, unknown>;

  // Universal hard-ceiling guard across any key naming pitch or stretch
  for (const [k, v] of Object.entries(patchObj)) {
    const lower = k.toLowerCase();
    if (typeof v === 'number') {
      if (!Number.isFinite(v)) {
        errors.push(`Field '${k}' must be a finite number`);
        continue;
      }
      if (
        (lower.includes('pitch') || (ruleRow.code.includes('pitch') && lower === 'max')) &&
        Math.abs(v) > HARD_RULE_CEILINGS.pitch_shift_ceiling
      ) {
        errors.push(
          `Field '${k}'=${v} exceeds hard pitch_shift_ceiling (${HARD_RULE_CEILINGS.pitch_shift_ceiling} semitones)`,
        );
      }
      if (lower.includes('stretch') && v > HARD_RULE_CEILINGS.stretch_ceiling) {
        errors.push(
          `Field '${k}'=${v} exceeds hard stretch_ceiling (${HARD_RULE_CEILINGS.stretch_ceiling}%)`,
        );
      }
    }
  }

  const mergedPayload: Record<string, unknown> = {
    ...(ruleRow.payload ?? {}),
    ...patchObj,
  };

  const schema = SOFT_RULE_SCHEMAS[ruleRow.code];
  if (schema) {
    const parsed = schema.safeParse(mergedPayload);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        const path = issue.path.length > 0 ? issue.path.join('.') : 'root';
        errors.push(`${ruleRow.code}.${path}: ${issue.message}`);
      }
    }
  } else {
    // Generic soft.* bounds check: disallow non-finite numbers or null/undefined values
    for (const [k, v] of Object.entries(mergedPayload)) {
      if (typeof v === 'number' && !Number.isFinite(v)) {
        errors.push(`${ruleRow.code}.${k}: must be finite`);
      }
    }
  }

  if (errors.length > 0) {
    return { valid: false, errors };
  }

  return { valid: true, errors: [], mergedPayload };
}

/**
 * Validates and applies a soft-rule patch in Neon, saving the current `rules.payload`
 * into `rules.previous_payload` so a failed challenge experiment can revert cleanly.
 */
export async function applySoftRulePatch(
  client: Queryable,
  ruleCode: string,
  patch: Record<string, unknown>,
  lessonId: string,
): Promise<{ previousPayload: Record<string, unknown>; newPayload: Record<string, unknown> }> {
  const fetchRes = await client.query<RuleRowLike>(
    `SELECT id, code, kind, payload, previous_payload
       FROM rules
      WHERE code = $1
        AND active = true
        AND deleted_at IS NULL
      LIMIT 1`,
    [ruleCode],
  );
  const ruleRow = fetchRes.rows[0];
  if (!ruleRow) {
    throw new Error(`Rule '${ruleCode}' not found or inactive`);
  }

  const validation = validateSoftRulePatch(ruleRow, patch);
  if (!validation.valid || !validation.mergedPayload) {
    throw new Error(
      `Invalid soft-rule patch for '${ruleCode}': ${validation.errors.join('; ')}`,
    );
  }

  const updateRes = await client.query<{
    previous_payload: Record<string, unknown>;
    payload: Record<string, unknown>;
  }>(
    `UPDATE rules
        SET previous_payload     = payload,
            payload              = $2::jsonb,
            updated_by_lesson_id = $3,
            updated_at           = now()
      WHERE code = $1
        AND kind = 'soft'
        AND active = true
        AND deleted_at IS NULL
      RETURNING previous_payload, payload`,
    [ruleCode, JSON.stringify(validation.mergedPayload), lessonId],
  );

  const updated = updateRes.rows[0];
  if (!updated) {
    throw new Error(`Failed to patch soft rule '${ruleCode}'`);
  }

  return {
    previousPayload: updated.previous_payload,
    newPayload: updated.payload,
  };
}

/**
 * Reverts a previously patched soft rule by restoring `rules.previous_payload` into `rules.payload`.
 */
export async function revertSoftRulePatch(
  client: Queryable,
  ruleCode: string,
  lessonId: string,
): Promise<{ reverted: boolean; restoredPayload: Record<string, unknown> | null }> {
  const fetchRes = await client.query<RuleRowLike>(
    `SELECT id, code, kind, payload, previous_payload
       FROM rules
      WHERE code = $1
        AND deleted_at IS NULL
      LIMIT 1`,
    [ruleCode],
  );
  const ruleRow = fetchRes.rows[0];
  if (!ruleRow) {
    throw new Error(`Rule '${ruleCode}' not found`);
  }
  if (ruleRow.kind === 'hard' || ruleRow.code.startsWith('hard.')) {
    throw new Error(`Rule '${ruleCode}' is a hard rule and cannot be reverted by lessons`);
  }
  if (!ruleRow.previous_payload) {
    return { reverted: false, restoredPayload: null };
  }

  const updateRes = await client.query<{ payload: Record<string, unknown> }>(
    `UPDATE rules
        SET payload              = previous_payload,
            previous_payload     = NULL,
            updated_by_lesson_id = $2,
            updated_at           = now()
      WHERE code = $1
        AND kind = 'soft'
        AND previous_payload IS NOT NULL
      RETURNING payload`,
    [ruleCode, lessonId],
  );
  const restored = updateRes.rows[0]?.payload ?? null;
  return {
    reverted: restored !== null,
    restoredPayload: restored,
  };
}
