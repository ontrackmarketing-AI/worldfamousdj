/**
 * Post efficiency scoring, zero-safe baselines, 72 h / 7 d / sound-snapshot Pop Trigger,
 * T+24 h silent-mute anomaly detection, Gear 2 sprint checklist, 60-post kill-or-pivot,
 * and `score_posts` worker handler (WFDJ-PRD.md §11.2, §11.4, §9.4).
 */

import {
  enqueueJob,
  recordIncident,
  type Logger,
  type OutcomeType,
  type PostPlatform,
  type Queryable,
} from '../shared/index.js';
import type { JobContext, JobHandler } from '../worker/registry.js';
import {
  computeCombinedReward,
  computePostReward,
  linkLessonApplicationOutcomes,
  upsertDecisionOutcome,
} from './experiments.js';

export type ScoreFormulaVersion = 'v1_saves_share' | 'v1_shares_only';
export type ScoreHorizon = '24h' | '72h' | '7d';

export const HORIZON_HOURS: Readonly<Record<ScoreHorizon, number>> = {
  '24h': 24,
  '72h': 72,
  '7d': 168,
};

export interface PopThresholds {
  minBaselineN: number;
  minViews: number;
  efficiencyRatio: number;
  breakoutRatio: number;
  soundVideosPerDay: number;
  soundVelocityMult: number;
  killOrPivotPosts: number;
  killOrPivotRepeat: number;
  savesCoverageThreshold: number;
}

export const DEFAULT_POP_THRESHOLDS: Readonly<PopThresholds> = {
  minBaselineN: 15,
  minViews: 1000,
  efficiencyRatio: 2.5,
  breakoutRatio: 5.0,
  soundVideosPerDay: 25,
  soundVelocityMult: 3.0,
  killOrPivotPosts: 60,
  killOrPivotRepeat: 30,
  savesCoverageThreshold: 0.8,
};

export interface PostEfficiencyResult {
  formulaVersion: ScoreFormulaVersion;
  efficiency: number;
  savesPerView: number | null;
  sharesPerView: number;
  saveSharePerView: number | null;
}

/**
 * Computes post efficiency under `v1_saves_share` (when saves are present)
 * or `v1_shares_only` (when saves are absent). Each formula has its own
 * independent baseline and is NEVER compared with the other (§11.2).
 */
export function computePostEfficiency(
  views: number,
  shares: number,
  saves?: number | null,
): PostEfficiencyResult {
  const safeViews = Math.max(Number.isFinite(views) ? views : 0, 1);
  const safeShares = Math.max(Number.isFinite(shares) ? shares : 0, 0);
  const sharesPerView = safeShares / safeViews;

  if (saves !== undefined && saves !== null && Number.isFinite(saves) && saves >= 0) {
    const savesPerView = saves / safeViews;
    const saveSharePerView = (saves + safeShares) / safeViews;
    return {
      formulaVersion: 'v1_saves_share',
      efficiency: Number(saveSharePerView.toFixed(6)),
      savesPerView: Number(savesPerView.toFixed(6)),
      sharesPerView: Number(sharesPerView.toFixed(6)),
      saveSharePerView: Number(saveSharePerView.toFixed(5)),
    };
  }

  return {
    formulaVersion: 'v1_shares_only',
    efficiency: Number(sharesPerView.toFixed(6)),
    savesPerView: null,
    sharesPerView: Number(sharesPerView.toFixed(6)),
    saveSharePerView: null,
  };
}

/**
 * Computes exact median of finite numeric values (returns `0` if empty).
 */
export function computeMedian(values: readonly number[]): number {
  const finite = values.filter((v) => Number.isFinite(v));
  if (finite.length === 0) return 0;
  finite.sort((a, b) => a - b);
  const mid = Math.floor(finite.length / 2);
  if (finite.length % 2 === 1) {
    return finite[mid]!;
  }
  return (finite[mid - 1]! + finite[mid]!) / 2;
}

/**
 * Computes mid-rank percentile in `[0, 100]` of `value` within `baselineValues`.
 */
export function computeEfficiencyPercentile(
  value: number,
  baselineValues: readonly number[],
): number | null {
  const finite = baselineValues.filter((v) => Number.isFinite(v));
  if (finite.length === 0 || !Number.isFinite(value)) return null;
  let below = 0;
  let equal = 0;
  for (const v of finite) {
    if (v < value) below += 1;
    else if (v === value) equal += 1;
  }
  const pct = ((below + 0.5 * equal) / finite.length) * 100;
  return Number(pct.toFixed(3));
}

export interface SoundVelocityInput {
  officialSoundAttached: boolean;
  latestFanVideos: number;
  prevFanVideos: number;
  /** Elapsed time between the two sound-scope snapshots in hours (must be >= 24 h). */
  hoursBetweenSnapshots: number;
  /** Age of the older of the two snapshots in hours (both must be within last 96 h). */
  oldestSnapshotAgeHours?: number;
  /** Prior 7-day mean daily fan-video growth; NULL/undefined coalesces to 0. */
  prior7dMean?: number | null;
}

export interface PopTriggerInput {
  /** Horizon or trigger source: `72h`, `7d`, or `sound_snapshot`. (`24h` never triggers pop.) */
  horizon: ScoreHorizon | 'sound_snapshot';
  views: number;
  /** Efficiency under the selected formula (or provide saves/shares baseline objects below). */
  efficiency?: number;
  baselineMedian?: number | null;
  baselineN: number;
  /** Optional formula-aware selection per §11.2 (`v1_saves_share` iff saves exist & >=80% baseline has saves). */
  hasSaves?: boolean;
  baselineSavesCoverage?: number;
  savesShareEfficiency?: number | null;
  savesShareBaselineMedian?: number | null;
  savesShareBaselineN?: number;
  sharesOnlyEfficiency?: number | null;
  sharesOnlyBaselineMedian?: number | null;
  sharesOnlyBaselineN?: number;
  soundVelocity?: SoundVelocityInput | null;
  thresholds?: Partial<PopThresholds>;
}

export interface PopTriggerResult {
  isPop: boolean;
  coldStartBlocked: boolean;
  formulaUsed: ScoreFormulaVersion;
  baselineNUsed: number;
  baselineMedianUsed: number | null;
  vsBaselineRatio: number | null;
  efficiencyPop: boolean;
  soundVelocityOk: boolean;
  soundDailyGrowth: number | null;
  requiredSoundDailyGrowth: number | null;
  reasons: string[];
}

/**
 * Evaluates the WFDJ Pop Trigger (WFDJ-PRD.md §11.2):
 * - Evaluated at **72 h**, **7 d**, and on **sound-snapshot** arrival (never 24 h).
 * - Requires `baseline_n >= 15` (cold-start floor) AND `views >= 1000`.
 * - Triggers iff zero-safe `vs_baseline_ratio >= 2.5` OR `sound_velocity_ok`:
 *   owned sound attached, two sound-scope snapshots >= 24 h apart within 96 h,
 *   `(videos_latest - videos_prev) / days_between >= max(25, 3 * COALESCE(prior7dMean, 0))`.
 */
export function evaluatePopTrigger(input: PopTriggerInput): PopTriggerResult {
  const cfg: PopThresholds = {
    ...DEFAULT_POP_THRESHOLDS,
    ...(input.thresholds ?? {}),
  };
  const reasons: string[] = [];

  // Select formula consistently (§11.2)
  const useSavesFormula =
    Boolean(input.hasSaves) &&
    (input.baselineSavesCoverage ?? 0) >= cfg.savesCoverageThreshold &&
    input.savesShareEfficiency !== undefined &&
    input.savesShareEfficiency !== null;

  const formulaUsed: ScoreFormulaVersion = useSavesFormula
    ? 'v1_saves_share'
    : input.hasSaves && input.savesShareEfficiency === undefined && input.sharesOnlyEfficiency === undefined
      ? 'v1_saves_share'
      : 'v1_shares_only';

  const efficiencyUsed = useSavesFormula
    ? (input.savesShareEfficiency ?? 0)
    : (input.sharesOnlyEfficiency ?? input.efficiency ?? 0);
  const baselineMedianUsed = useSavesFormula
    ? (input.savesShareBaselineMedian ?? null)
    : (input.sharesOnlyBaselineMedian ?? input.baselineMedian ?? null);
  const baselineNUsed = useSavesFormula
    ? (input.savesShareBaselineN ?? input.baselineN)
    : (input.sharesOnlyBaselineN ?? input.baselineN);

  const vsBaselineRatio =
    baselineMedianUsed !== null &&
    baselineMedianUsed !== undefined &&
    Number.isFinite(baselineMedianUsed) &&
    baselineMedianUsed > 0 &&
    Number.isFinite(efficiencyUsed)
      ? Number((efficiencyUsed / baselineMedianUsed).toFixed(6))
      : null;

  // Evaluate sound velocity independently for diagnostic transparency
  let soundVelocityOk = false;
  let soundDailyGrowth: number | null = null;
  let requiredSoundDailyGrowth: number | null = null;

  if (input.soundVelocity && input.soundVelocity.officialSoundAttached) {
    const sv = input.soundVelocity;
    const within96h =
      sv.oldestSnapshotAgeHours === undefined || sv.oldestSnapshotAgeHours <= 96;
    if (sv.hoursBetweenSnapshots >= 24 && within96h) {
      const daysBetween = sv.hoursBetweenSnapshots / 24;
      soundDailyGrowth = Number(
        ((sv.latestFanVideos - sv.prevFanVideos) / daysBetween).toFixed(4),
      );
      const priorMean =
        sv.prior7dMean !== null &&
        sv.prior7dMean !== undefined &&
        Number.isFinite(sv.prior7dMean)
          ? Math.max(0, sv.prior7dMean)
          : 0;
      requiredSoundDailyGrowth = Number(
        Math.max(cfg.soundVideosPerDay, cfg.soundVelocityMult * priorMean).toFixed(4),
      );
      soundVelocityOk = soundDailyGrowth >= requiredSoundDailyGrowth;
    }
  }

  if (input.horizon === '24h') {
    reasons.push('24h horizon is not eligible for Pop Trigger (evaluated at 72h, 7d, or sound_snapshot)');
    return {
      isPop: false,
      coldStartBlocked: baselineNUsed < cfg.minBaselineN,
      formulaUsed,
      baselineNUsed,
      baselineMedianUsed,
      vsBaselineRatio,
      efficiencyPop: false,
      soundVelocityOk,
      soundDailyGrowth,
      requiredSoundDailyGrowth,
      reasons,
    };
  }

  const coldStartBlocked = baselineNUsed < cfg.minBaselineN;
  if (coldStartBlocked) {
    reasons.push(`Cold-start floor: baseline_n=${baselineNUsed} < ${cfg.minBaselineN}`);
  }

  const viewsOk = Number.isFinite(input.views) && input.views >= cfg.minViews;
  if (!viewsOk) {
    reasons.push(`Views floor not met: views=${input.views} < ${cfg.minViews}`);
  }

  const efficiencyPop =
    vsBaselineRatio !== null && vsBaselineRatio >= cfg.efficiencyRatio;

  if (vsBaselineRatio === null) {
    reasons.push('baseline_median <= 0; efficiency pop skipped (zero-safe)');
  } else if (efficiencyPop) {
    reasons.push(
      `Efficiency pop: ${vsBaselineRatio.toFixed(2)}x >= ${cfg.efficiencyRatio}x under ${formulaUsed}`,
    );
  }

  if (soundVelocityOk) {
    reasons.push(
      `Sound velocity pop: ${soundDailyGrowth} videos/day >= ${requiredSoundDailyGrowth} videos/day`,
    );
  }

  const isPop = !coldStartBlocked && viewsOk && (efficiencyPop || soundVelocityOk);

  return {
    isPop,
    coldStartBlocked,
    formulaUsed,
    baselineNUsed,
    baselineMedianUsed,
    vsBaselineRatio,
    efficiencyPop,
    soundVelocityOk,
    soundDailyGrowth,
    requiredSoundDailyGrowth,
    reasons,
  };
}

/**
 * Detects a T+24 h silent-mute anomaly (WFDJ-PRD.md §9.4):
 * TikTok occasionally mutes audio without removing the video, producing
 * `views >= 200` with `0` likes, comments, and shares.
 */
export function detectSilentMuteAnomaly(
  views: number,
  likes: number,
  comments: number,
  shares: number,
): boolean {
  if (!Number.isFinite(views) || views < 200) return false;
  const totalEngagement =
    (Number.isFinite(likes) ? likes : 0) +
    (Number.isFinite(comments) ? comments : 0) +
    (Number.isFinite(shares) ? shares : 0);
  return totalEngagement === 0;
}

export interface Gear2SprintPostInfo {
  postId: string;
  platform: PostPlatform | string;
  url?: string | null;
  caption?: string | null;
  generationId?: string | null;
  officialSoundId?: string | null;
  hasBorrowedVocal?: boolean;
  triggeredAt?: Date;
}

export interface Gear2SprintTask {
  title: string;
  description: string;
  priority: number;
  dayOffset: number;
}

export interface Gear2SprintChecklist {
  goal: {
    title: string;
    horizon: 'week';
    targetDaysMin: number;
    targetDaysMax: number;
    targetDateIso: string;
  };
  workItems: Gear2SprintTask[];
  includesViralVocalReplacementOption: boolean;
}

/**
 * Builds the Gear 2 7–14 day sprint goal and `work_items` checklist (§1.2, §11.2),
 * explicitly including the viral-vocal replacement playbook option when converting
 * a Gear 1 clip with a borrowed vocal into a 100% commercial-clear Gear 2 single.
 */
export function buildGear2SprintChecklist(post: Gear2SprintPostInfo): Gear2SprintChecklist {
  const start = post.triggeredAt ?? new Date();
  const targetDate = new Date(start.getTime() + 14 * 86_400_000);
  const label = post.caption ? post.caption.slice(0, 60) : `post ${post.postId.slice(0, 8)}`;

  const vocalReplacementNote =
    'Viral-vocal replacement playbook option: if the popping Gear 1 clip used a borrowed vocal, replace it with an original/cleared vocal topline or vocal chop while retaining the winning owned drop & Official Sound.';

  const workItems: Gear2SprintTask[] = [
    {
      title: `Workflow B make: 88-bar Gear 2 commercial-clear full track (${label})`,
      description: `Run /music make --gear 2 using only commercial_clear assets & the popping owned element. ${vocalReplacementNote}`,
      priority: 10,
      dayOffset: 3,
    },
    {
      title: `Finishing night: mix/master ear check & stems.zip sign-off (${label})`,
      description:
        'Bryson & Grayson finishing session in REAPER: refine vocal replacement / transitions, verify club & -14 LUFS stream masters, confirm zero uncleared samples.',
      priority: 20,
      dayOffset: 6,
    },
    {
      title: `Cover artwork, credits & release metadata (${label})`,
      description:
        'Prepare 3000x3000 cover art, song title, contributor splits, and ISRC linkage to the live Official Sound.',
      priority: 30,
      dayOffset: 8,
    },
    {
      title: `Distributor upload (DistroKid / SoundOn) & Official Sound linkage (${label})`,
      description:
        'Upload final commercial_clear WAV master + artwork to distributor; link ISRC to existing Official Sound so fan videos carry forward.',
      priority: 40,
      dayOffset: 10,
    },
    {
      title: `Release date lock & 7-14 day launch promo schedule (${label})`,
      description:
        'Lock release date (target within 7-14 days of sprint start), schedule pre-save / follow-up TikTok clips, and register release row.',
      priority: 50,
      dayOffset: 14,
    },
  ];

  return {
    goal: {
      title: `Gear 2 Sprint: ${label}`,
      horizon: 'week',
      targetDaysMin: 7,
      targetDaysMax: 14,
      targetDateIso: targetDate.toISOString().slice(0, 10),
    },
    workItems,
    includesViralVocalReplacementOption: true,
  };
}

export interface KillOrPivotOptions {
  windowSize?: number;
  breakoutThreshold?: number;
  postsSinceLastAlert?: number;
  repeatInterval?: number;
}

export interface KillOrPivotResult {
  triggered: boolean;
  evaluatedCount: number;
  maxRatioInWindow: number | null;
  suppressedByRepeatWindow: boolean;
  message: string | null;
}

export const KILL_OR_PIVOT_MESSAGE =
  '60 posts without a 5× breakout. Change format mix or genre lane, not volume.';

/**
 * Kill-or-pivot check per WFDJ-PRD.md §11.2:
 * After each scored post, if the most recent 60 post-cold-start scored posts contain
 * none with `vs_baseline_ratio >= 5.0`, alert once in `#wfdj-brain` and open an
 * `open_questions` row; repeats only after another 30 posts.
 */
export function checkKillOrPivot(
  recent60Ratios: readonly (number | null | undefined)[],
  opts: KillOrPivotOptions = {},
): KillOrPivotResult {
  const windowSize = opts.windowSize ?? DEFAULT_POP_THRESHOLDS.killOrPivotPosts;
  const breakoutThreshold = opts.breakoutThreshold ?? DEFAULT_POP_THRESHOLDS.breakoutRatio;
  const repeatInterval = opts.repeatInterval ?? DEFAULT_POP_THRESHOLDS.killOrPivotRepeat;

  if (recent60Ratios.length < windowSize) {
    return {
      triggered: false,
      evaluatedCount: recent60Ratios.length,
      maxRatioInWindow: null,
      suppressedByRepeatWindow: false,
      message: null,
    };
  }

  const windowSlice = recent60Ratios.slice(0, windowSize);
  let maxRatio: number | null = null;
  let hasBreakout = false;

  for (const r of windowSlice) {
    if (r !== null && r !== undefined && Number.isFinite(r)) {
      if (maxRatio === null || r > maxRatio) {
        maxRatio = r;
      }
      if (r >= breakoutThreshold) {
        hasBreakout = true;
      }
    }
  }

  if (hasBreakout) {
    return {
      triggered: false,
      evaluatedCount: windowSlice.length,
      maxRatioInWindow: maxRatio,
      suppressedByRepeatWindow: false,
      message: null,
    };
  }

  const suppressed =
    opts.postsSinceLastAlert !== undefined && opts.postsSinceLastAlert < repeatInterval;

  if (suppressed) {
    return {
      triggered: false,
      evaluatedCount: windowSlice.length,
      maxRatioInWindow: maxRatio,
      suppressedByRepeatWindow: true,
      message: null,
    };
  }

  return {
    triggered: true,
    evaluatedCount: windowSlice.length,
    maxRatioInWindow: maxRatio,
    suppressedByRepeatWindow: false,
    message: KILL_OR_PIVOT_MESSAGE,
  };
}

// ---------------------------------------------------------------------------
// Snapshot window selection & `score_posts` worker job handler
// ---------------------------------------------------------------------------

export interface StatSnapshotRow {
  id: string;
  post_id: string | null;
  official_sound_id: string | null;
  scope: 'post' | 'sound';
  capture_method: string;
  captured_at: Date | string;
  hours_since_post: number | string | null;
  views: number | string | null;
  likes: number | string | null;
  comments: number | string | null;
  shares: number | string | null;
  saves: number | string | null;
  fan_videos: number | string | null;
}

const API_CAPTURE_METHODS = new Set([
  'tiktok_display_api',
  'instagram_insights',
  'youtube_api',
  'chartmetric_api',
  'soundcharts_api',
]);

function toNum(v: number | string | null | undefined): number | null {
  if (v === null || v === undefined) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function toMs(d: Date | string): number {
  return d instanceof Date ? d.getTime() : Date.parse(d);
}

/**
 * Selects the best API snapshot and OCR/manual saves snapshot within `[0.75 H, 1.25 H]`
 * closest to horizon `H` (breaking ties by newest `captured_at`) per §11.2.
 */
export function selectHorizonSnapshots(
  snapshots: readonly StatSnapshotRow[],
  horizon: ScoreHorizon,
): { apiSnapshot: StatSnapshotRow | null; ocrSnapshot: StatSnapshotRow | null } {
  const targetH = HORIZON_HOURS[horizon];
  const minH = 0.75 * targetH;
  const maxH = 1.25 * targetH;

  const inWindow = snapshots.filter((s) => {
    if (s.scope !== 'post') return false;
    const h = toNum(s.hours_since_post);
    return h !== null && h >= minH && h <= maxH;
  });

  const pickBest = (candidates: StatSnapshotRow[]): StatSnapshotRow | null => {
    if (candidates.length === 0) return null;
    return [...candidates].sort((a, b) => {
      const da = Math.abs((toNum(a.hours_since_post) ?? targetH) - targetH);
      const db = Math.abs((toNum(b.hours_since_post) ?? targetH) - targetH);
      if (Math.abs(da - db) > 1e-6) return da - db;
      return toMs(b.captured_at) - toMs(a.captured_at);
    })[0]!;
  };

  const apiCandidates = inWindow.filter(
    (s) =>
      API_CAPTURE_METHODS.has(s.capture_method) ||
      (s.capture_method === 'manual' && toNum(s.views) !== null),
  );
  const ocrCandidates = inWindow.filter(
    (s) =>
      (s.capture_method === 'slack_vision_ocr' || s.capture_method === 'manual') &&
      toNum(s.saves) !== null,
  );

  let apiSnapshot = pickBest(apiCandidates);
  const ocrSnapshot = pickBest(ocrCandidates);

  // If no dedicated API snapshot exists yet, allow an OCR snapshot with views/shares to serve metrics
  if (!apiSnapshot && ocrSnapshot && toNum(ocrSnapshot.views) !== null) {
    apiSnapshot = ocrSnapshot;
  }

  return { apiSnapshot, ocrSnapshot };
}

export interface SlackPoster {
  postMessage(params: {
    channel: string;
    text: string;
    blocks?: unknown[];
    threadTs?: string;
  }): Promise<{ ts?: string } | void>;
}

export interface ScorePostsDeps {
  pool: Queryable;
  logger: Logger;
  slack?: SlackPoster;
  channels: {
    stats: string;
    brain: string;
    ops?: string;
  };
  now?: () => Date;
}

interface PostRecord {
  id: string;
  platform: PostPlatform;
  url: string | null;
  caption: string | null;
  generation_id: string | null;
  official_sound_id: string | null;
  published_at: Date | string;
  status: string;
  planning_session_id: string | null;
  plan_decision_log_id: string | null;
}

const HORIZON_TO_OUTCOME_TYPE: Readonly<Record<ScoreHorizon, OutcomeType>> = {
  '24h': 'post_24h',
  '72h': 'post_72h',
  '7d': 'post_7d',
};

async function loadPopThresholds(pool: Queryable): Promise<PopThresholds> {
  try {
    const res = await pool.query<{ payload: Record<string, unknown> }>(
      `SELECT payload
         FROM rules
        WHERE code = 'soft.pop_thresholds'
          AND active = true
          AND deleted_at IS NULL
        LIMIT 1`,
    );
    const p = res.rows[0]?.payload;
    if (!p) return { ...DEFAULT_POP_THRESHOLDS };
    return {
      minBaselineN: Number(p.min_baseline_n ?? DEFAULT_POP_THRESHOLDS.minBaselineN),
      minViews: Number(p.min_views ?? DEFAULT_POP_THRESHOLDS.minViews),
      efficiencyRatio: Number(p.efficiency_ratio ?? DEFAULT_POP_THRESHOLDS.efficiencyRatio),
      breakoutRatio: Number(p.breakout_ratio ?? DEFAULT_POP_THRESHOLDS.breakoutRatio),
      soundVideosPerDay: Number(
        p.sound_videos_per_day ?? DEFAULT_POP_THRESHOLDS.soundVideosPerDay,
      ),
      soundVelocityMult: Number(
        p.sound_velocity_mult ?? DEFAULT_POP_THRESHOLDS.soundVelocityMult,
      ),
      killOrPivotPosts: Number(
        p.kill_or_pivot_posts ?? DEFAULT_POP_THRESHOLDS.killOrPivotPosts,
      ),
      killOrPivotRepeat: Number(
        p.kill_or_pivot_repeat ?? DEFAULT_POP_THRESHOLDS.killOrPivotRepeat,
      ),
      savesCoverageThreshold: DEFAULT_POP_THRESHOLDS.savesCoverageThreshold,
    };
  } catch {
    return { ...DEFAULT_POP_THRESHOLDS };
  }
}

async function computeSoundVelocityForPost(
  pool: Queryable,
  officialSoundId: string | null,
  now: Date,
): Promise<SoundVelocityInput | null> {
  if (!officialSoundId) return null;

  const snapRes = await pool.query<{ captured_at: Date | string; fan_videos: number | string | null }>(
    `SELECT captured_at, fan_videos
       FROM post_stat_snapshots
      WHERE scope = 'sound'
        AND official_sound_id = $1
        AND fan_videos IS NOT NULL
        AND captured_at >= $2::timestamptz - interval '11 days'
      ORDER BY captured_at DESC`,
    [officialSoundId, now.toISOString()],
  );

  const rows = snapRes.rows
    .map((r) => ({
      ts: toMs(r.captured_at),
      fanVideos: toNum(r.fan_videos) ?? 0,
    }))
    .filter((r) => Number.isFinite(r.ts));

  if (rows.length < 2) {
    return {
      officialSoundAttached: true,
      latestFanVideos: rows[0]?.fanVideos ?? 0,
      prevFanVideos: 0,
      hoursBetweenSnapshots: 0,
      prior7dMean: null,
    };
  }

  const nowMs = now.getTime();
  const recent96h = rows.filter((r) => (nowMs - r.ts) / 3_600_000 <= 96);
  const latest = recent96h[0];
  if (!latest) return null;

  const prev = recent96h.find((r) => (latest.ts - r.ts) / 3_600_000 >= 24);
  if (!prev) {
    return {
      officialSoundAttached: true,
      latestFanVideos: latest.fanVideos,
      prevFanVideos: latest.fanVideos,
      hoursBetweenSnapshots: 0,
      prior7dMean: null,
    };
  }

  // Prior 7 days mean daily growth before `prev`
  const priorStartMs = prev.ts - 7 * 86_400_000;
  const priorRows = rows.filter((r) => r.ts <= prev.ts && r.ts >= priorStartMs);
  let prior7dMean: number | null = null;
  if (priorRows.length >= 2) {
    const newestPrior = priorRows[0]!;
    const oldestPrior = priorRows[priorRows.length - 1]!;
    const priorDays = (newestPrior.ts - oldestPrior.ts) / 86_400_000;
    if (priorDays >= 0.5) {
      prior7dMean = Math.max(0, (newestPrior.fanVideos - oldestPrior.fanVideos) / priorDays);
    }
  }

  return {
    officialSoundAttached: true,
    latestFanVideos: latest.fanVideos,
    prevFanVideos: prev.fanVideos,
    hoursBetweenSnapshots: (latest.ts - prev.ts) / 3_600_000,
    oldestSnapshotAgeHours: (nowMs - prev.ts) / 3_600_000,
    prior7dMean,
  };
}

/**
 * Creates the `score_posts` batch job handler (WFDJ-PRD.md §11.2 & §11.4):
 * - Computes 24 h, 72 h, and 7 d `post_scores` with separate `api_snapshot_id` + `ocr_snapshot_id`
 * - Upserts `decision_outcomes` (multi-platform safe) and links 72 h combined reward onto `lesson_applications`
 * - Fires T+24 h silent-mute anomaly warnings
 * - Evaluates 72 h, 7 d, and sound-snapshot Pop Triggers -> `#wfdj-stats` card + `decision_log`
 * - Evaluates 60-post kill-or-pivot -> `#wfdj-brain` + `open_questions`
 * - Chains `nightly_rollup`
 */
export function createScorePostsHandler(deps: ScorePostsDeps): JobHandler {
  return async (ctx: JobContext): Promise<Record<string, unknown>> => {
    const now = (deps.now ?? (() => new Date()))();
    const thresholds = await loadPopThresholds(deps.pool);
    const payload = ctx.job.payload ?? {};
    const targetPostId = typeof payload.post_id === 'string' ? payload.post_id : null;
    const triggerOfficialSoundId =
      typeof payload.official_sound_id === 'string' ? payload.official_sound_id : null;
    const rawChain = payload.chain_nightly_rollup ?? payload.chain_rollup;
    const chainRollup = rawChain !== false;

    await ctx.progress('loading_posts_to_score');

    const postsRes = await deps.pool.query<PostRecord>(
      `SELECT p.id, p.platform, p.url, p.caption, p.generation_id, p.official_sound_id,
              p.published_at, p.status,
              g.planning_session_id,
              (
                SELECT dl.id
                  FROM decision_log dl
                 WHERE dl.decision_type = 'plan'
                   AND (dl.generation_id = p.generation_id OR (
                     dl.generation_id IS NULL AND g.planning_session_id IS NOT NULL
                     AND dl.planning_session_id = g.planning_session_id
                     AND (SELECT count(*) FROM generations gx WHERE gx.planning_session_id = g.planning_session_id) = 1
                     AND (SELECT count(*) FROM decision_log dx WHERE dx.decision_type = 'plan'
                          AND dx.generation_id IS NULL AND dx.planning_session_id = g.planning_session_id) = 1
                   ))
                 ORDER BY (dl.generation_id = p.generation_id) DESC NULLS LAST, dl.created_at DESC, dl.id DESC
                 LIMIT 1
              ) AS plan_decision_log_id
         FROM posts p
         LEFT JOIN generations g ON g.id = p.generation_id
        WHERE p.deleted_at IS NULL
          AND p.status = 'posted'
          AND p.published_at IS NOT NULL
          AND (
            ($1::uuid IS NOT NULL AND p.id = $1::uuid)
            OR ($2::uuid IS NOT NULL AND p.official_sound_id = $2::uuid)
            OR ($1::uuid IS NULL AND $2::uuid IS NULL AND p.published_at >= $3::timestamptz - interval '14 days')
          )
        ORDER BY p.published_at ASC`,
      [targetPostId, triggerOfficialSoundId, now.toISOString()],
    );

    let scoresWritten = 0;
    let outcomesUpserted = 0;
    let popsTriggered = 0;
    let silentMutesDetected = 0;

    for (const post of postsRes.rows) {
      const snapsRes = await deps.pool.query<StatSnapshotRow>(
        `SELECT id, post_id, official_sound_id, scope, capture_method, captured_at,
                hours_since_post, views, likes, comments, shares, saves, fan_videos
           FROM post_stat_snapshots
          WHERE scope = 'post'
            AND post_id = $1
          ORDER BY captured_at DESC`,
        [post.id],
      );

      const soundVelocity = await computeSoundVelocityForPost(
        deps.pool,
        post.official_sound_id,
        now,
      );

      const horizons: ScoreHorizon[] = ['24h', '72h', '7d'];
      for (const horizon of horizons) {
        const { apiSnapshot, ocrSnapshot } = selectHorizonSnapshots(snapsRes.rows, horizon);
        if (!apiSnapshot && !ocrSnapshot) continue;

        const metricSnap = apiSnapshot ?? ocrSnapshot!;
        const views = toNum(metricSnap.views) ?? 0;
        const likes = toNum(metricSnap.likes) ?? 0;
        const comments = toNum(metricSnap.comments) ?? 0;
        const shares = toNum(metricSnap.shares) ?? 0;
        const saves = ocrSnapshot ? toNum(ocrSnapshot.saves) : toNum(metricSnap.saves);

        // Silent-mute anomaly check at 24 h (§9.4)
        if (horizon === '24h' && detectSilentMuteAnomaly(views, likes, comments, shares)) {
          silentMutesDetected += 1;
          await recordIncident(deps.pool, {
            severity: 'warn',
            source: 'score_posts',
            dedupeKey: `silent_mute:${post.id}`,
            message: `T+24h silent-mute anomaly on post ${post.id} (${post.platform}): ${views} views, 0 likes/comments/shares.`,
            payload: { post_id: post.id, platform: post.platform, views },
          });
          if (deps.slack) {
            await deps.slack.postMessage({
              channel: deps.channels.stats,
              text: `:mute: Possible silent mute on ${post.platform} post \`${post.id}\`: ${views} views at 24h with 0 likes, comments, and shares.`,
            });
          }
        }

        // Compute efficiency for v1_shares_only always, and v1_saves_share when saves exist
        const formulasToScore: Array<{
          formula: ScoreFormulaVersion;
          eff: PostEfficiencyResult;
        }> = [
          {
            formula: 'v1_shares_only',
            eff: computePostEfficiency(views, shares, null),
          },
        ];
        if (saves !== null) {
          formulasToScore.push({
            formula: 'v1_saves_share',
            eff: computePostEfficiency(views, shares, saves),
          });
        }

        const baselineByFormula = new Map<
          ScoreFormulaVersion,
          { median: number | null; n: number; values: number[]; eff: PostEfficiencyResult }
        >();

        for (const { formula, eff } of formulasToScore) {
          const baseRes = await deps.pool.query<{ efficiency_score: number | string }>(
            `SELECT ps.efficiency_score
               FROM post_scores ps
               JOIN posts p2 ON p2.id = ps.post_id
              WHERE p2.platform = $1
                AND p2.published_at < $2
                AND p2.status NOT IN ('removed', 'muted')
                AND p2.deleted_at IS NULL
                AND ps.horizon = '72h'
                AND ps.formula_version = $3
              ORDER BY p2.published_at DESC
              LIMIT 30`,
            [post.platform, new Date(post.published_at).toISOString(), formula],
          );

          const baseValues = baseRes.rows
            .map((r) => toNum(r.efficiency_score))
            .filter((v): v is number => v !== null);
          const baselineN = baseValues.length;
          const baselineMedian = baselineN > 0 ? computeMedian(baseValues) : null;

          baselineByFormula.set(formula, {
            median: baselineMedian,
            n: baselineN,
            values: baseValues,
            eff,
          });
        }

        // Choose canonical formula for Pop Trigger & outcome reward
        const sharesBase = baselineByFormula.get('v1_shares_only')!;
        const savesBase = baselineByFormula.get('v1_saves_share');
        const savesCoverage =
          sharesBase.n > 0 && savesBase ? savesBase.n / sharesBase.n : 0;

        const popEval = evaluatePopTrigger({
          horizon: triggerOfficialSoundId && horizon === '72h' ? 'sound_snapshot' : horizon,
          views,
          baselineN: sharesBase.n,
          hasSaves: saves !== null,
          baselineSavesCoverage: savesCoverage,
          savesShareEfficiency: savesBase?.eff.efficiency ?? null,
          savesShareBaselineMedian: savesBase?.median ?? null,
          savesShareBaselineN: savesBase?.n ?? 0,
          sharesOnlyEfficiency: sharesBase.eff.efficiency,
          sharesOnlyBaselineMedian: sharesBase.median,
          sharesOnlyBaselineN: sharesBase.n,
          soundVelocity,
          thresholds,
        });

        for (const [formula, base] of baselineByFormula.entries()) {
          const reward = computePostReward(base.eff.efficiency, base.median);
          const percentile = computeEfficiencyPercentile(base.eff.efficiency, base.values);
          const isPopForRow = popEval.isPop && popEval.formulaUsed === formula;

          await deps.pool.query(
            `INSERT INTO post_scores (
               post_id, horizon, formula_version, scored_at,
               saves_per_view, shares_per_view, save_share_per_view,
               efficiency_score, efficiency_percentile,
               baseline_median, baseline_n, vs_baseline_ratio,
               is_pop_candidate, api_snapshot_id, ocr_snapshot_id, payload
             )
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16::jsonb)
             ON CONFLICT (post_id, horizon, formula_version)
             DO UPDATE SET
               scored_at             = EXCLUDED.scored_at,
               saves_per_view        = EXCLUDED.saves_per_view,
               shares_per_view       = EXCLUDED.shares_per_view,
               save_share_per_view   = EXCLUDED.save_share_per_view,
               efficiency_score      = EXCLUDED.efficiency_score,
               efficiency_percentile = EXCLUDED.efficiency_percentile,
               baseline_median       = EXCLUDED.baseline_median,
               baseline_n            = EXCLUDED.baseline_n,
               vs_baseline_ratio     = EXCLUDED.vs_baseline_ratio,
               is_pop_candidate      = EXCLUDED.is_pop_candidate,
               api_snapshot_id       = EXCLUDED.api_snapshot_id,
               ocr_snapshot_id       = EXCLUDED.ocr_snapshot_id,
               payload               = EXCLUDED.payload`,
            [
              post.id,
              horizon,
              formula,
              now.toISOString(),
              base.eff.savesPerView,
              base.eff.sharesPerView,
              base.eff.saveSharePerView,
              base.eff.efficiency,
              percentile,
              base.median,
              base.n,
              reward.vsBaselineRatio,
              isPopForRow,
              apiSnapshot?.id ?? null,
              ocrSnapshot?.id ?? null,
              JSON.stringify({
                views,
                likes,
                comments,
                shares,
                saves,
                r_post: reward.rPost,
                pop_reasons: popEval.reasons,
              }),
            ],
          );
          scoresWritten += 1;
        }

        // Upsert multi-platform decision_outcomes using the canonical formula
        const primaryBase =
          baselineByFormula.get(popEval.formulaUsed) ?? sharesBase;
        const primaryReward = computePostReward(
          primaryBase.eff.efficiency,
          primaryBase.median,
        );

        if (post.plan_decision_log_id) {
          await upsertDecisionOutcome(deps.pool, {
            decisionLogId: post.plan_decision_log_id,
            outcomeType: HORIZON_TO_OUTCOME_TYPE[horizon],
            postId: post.id,
            success: primaryReward.success,
            score: primaryReward.rPost,
            notes: `${post.platform} ${horizon} (${popEval.formulaUsed})`,
            payload: {
              platform: post.platform,
              horizon,
              formula_version: popEval.formulaUsed,
              efficiency: primaryBase.eff.efficiency,
              baseline_median: primaryBase.median,
              baseline_n: primaryBase.n,
              vs_baseline_ratio: primaryReward.vsBaselineRatio,
            },
          });
          outcomesUpserted += 1;

          // At 72 h, compute combined reward R = 0.4*r_grade + 0.6*r_post_72h and link lesson_applications
          if (horizon === '72h') {
            const gradeRes = await deps.pool.query<{ score: number | string }>(
              `SELECT score
                 FROM decision_outcomes
                WHERE decision_log_id = $1
                  AND outcome_type = 'slack_grade'
                ORDER BY created_at DESC
                LIMIT 1`,
              [post.plan_decision_log_id],
            );
            const rGrade = toNum(gradeRes.rows[0]?.score) ?? 0;
            const combinedR = computeCombinedReward(rGrade, primaryReward.rPost);
            await linkLessonApplicationOutcomes(deps.pool, {
              planningSessionId: post.planning_session_id,
              generationId: post.generation_id,
              combinedReward: combinedR,
              now,
            });
          }
        }

        // Fire Pop Trigger log + Slack card
        if (popEval.isPop) {
          popsTriggered += 1;
          const checklist = buildGear2SprintChecklist({
            postId: post.id,
            platform: post.platform,
            url: post.url,
            caption: post.caption,
            generationId: post.generation_id,
            officialSoundId: post.official_sound_id,
            triggeredAt: now,
          });

          await deps.pool.query(
            `INSERT INTO decision_log (
               planning_session_id, generation_id, decision_type, summary,
               payload, actor_type, actor_id, job_id
             )
             VALUES ($1, $2, 'pop_trigger', $3, $4::jsonb, 'system', 'wfdj-worker', $5)`,
            [
              post.planning_session_id,
              post.generation_id,
              `Pop trigger fired for post ${post.id} (${horizon}, ${popEval.formulaUsed})`,
              JSON.stringify({
                post_id: post.id,
                horizon,
                ...popEval,
                gear2_sprint_checklist: checklist,
              }),
              ctx.job.id,
            ],
          );

          if (deps.slack) {
            await deps.slack.postMessage({
              channel: deps.channels.stats,
              text: `:fire: Pop Trigger (${horizon}) on ${post.platform} post \`${post.id}\` — ${popEval.reasons.join(' | ')}`,
              blocks: [
                {
                  type: 'section',
                  text: {
                    type: 'mrkdwn',
                    text:
                      `*:fire: Pop Trigger (${horizon})*\n` +
                      `Post: \`${post.id}\` (${post.platform})${post.url ? ` — <${post.url}|View>` : ''}\n` +
                      `Signals: ${popEval.reasons.join(' • ')}\n` +
                      `Target Gear 2 sprint window: 7–14 days (target ${checklist.goal.targetDateIso})`,
                  },
                },
                {
                  type: 'actions',
                  elements: [
                    {
                      type: 'button',
                      style: 'primary',
                      text: { type: 'plain_text', text: 'Start Gear 2 sprint' },
                      action_id: 'pop_start_gear2_sprint',
                      value: JSON.stringify({ post_id: post.id, generation_id: post.generation_id }),
                    },
                    {
                      type: 'button',
                      text: { type: 'plain_text', text: 'Not a pop' },
                      action_id: 'pop_dismiss',
                      value: JSON.stringify({ post_id: post.id }),
                    },
                  ],
                },
              ],
            });
          }
        }
      }
    }

    // Kill-or-pivot check across last 60 post-cold-start 72 h scored posts (§11.2)
    await ctx.progress('evaluating_kill_or_pivot');
    const recent60Res = await deps.pool.query<{ vs_baseline_ratio: number | string | null }>(
      `SELECT ps.vs_baseline_ratio
         FROM post_scores ps
         JOIN posts p ON p.id = ps.post_id
        WHERE ps.horizon = '72h'
          AND ps.baseline_n >= $1
          AND p.deleted_at IS NULL
          AND p.status NOT IN ('removed', 'muted')
        ORDER BY p.published_at DESC
        LIMIT $2`,
      [thresholds.minBaselineN, thresholds.killOrPivotPosts],
    );

    const kop = checkKillOrPivot(
      recent60Res.rows.map((r) => toNum(r.vs_baseline_ratio)),
      {
        windowSize: thresholds.killOrPivotPosts,
        breakoutThreshold: thresholds.breakoutRatio,
        repeatInterval: thresholds.killOrPivotRepeat,
      },
    );

    let killOrPivotAlerted = false;
    if (kop.triggered && kop.message) {
      const existingOq = await deps.pool.query<{ count: string }>(
        `SELECT COUNT(*)::text AS count
           FROM open_questions
          WHERE question = $1
            AND created_at >= $2::timestamptz - interval '14 days'`,
        [kop.message, now.toISOString()],
      );
      if (Number(existingOq.rows[0]?.count ?? '0') === 0) {
        killOrPivotAlerted = true;
        await deps.pool.query(
          `INSERT INTO open_questions (question, context, status)
           VALUES ($1, $2, 'open')`,
          [
            kop.message,
            `Evaluated ${kop.evaluatedCount} post-cold-start posts; max vs_baseline_ratio=${kop.maxRatioInWindow ?? 'null'}.`,
          ],
        );
        if (deps.slack) {
          await deps.slack.postMessage({
            channel: deps.channels.brain,
            text: `:warning: ${kop.message}`,
          });
        }
      }
    }

    // Preserve the scheduler occurrence across delayed retries; manual chains retain
    // the historical execution-date key when no scheduled instant was supplied.
    let chainedRollupJobId: string | null = null;
    if (chainRollup) {
      const dateTag = now.toISOString().slice(0, 10);
      const rawScheduledFor = payload.scheduled_for;
      let scheduledFor: string | null = null;
      if (rawScheduledFor !== undefined && rawScheduledFor !== null) {
        if (typeof rawScheduledFor !== 'string' || !/(?:Z|[+-]\d{2}:\d{2})$/i.test(rawScheduledFor) || !Number.isFinite(Date.parse(rawScheduledFor))) {
          throw new Error('score_posts scheduled_for must be a valid timestamp');
        }
        scheduledFor = new Date(rawScheduledFor).toISOString();
      }
      const enqueued = await enqueueJob(deps.pool, {
        jobType: 'nightly_rollup',
        payload: { triggered_by_job_id: ctx.job.id, date: dateTag, ...(scheduledFor ? { scheduled_for: scheduledFor } : {}) },
        idempotencyKey: `nightly_rollup:${scheduledFor ?? dateTag}`,
        parentJobId: ctx.job.id,
        actorType: 'system',
        actorId: 'wfdj-worker',
      });
      chainedRollupJobId = enqueued.job.id;
    }

    deps.logger.info('score_posts_completed', {
      postsChecked: postsRes.rows.length,
      scoresWritten,
      outcomesUpserted,
      popsTriggered,
      silentMutesDetected,
      killOrPivotAlerted,
      chainedRollupJobId,
    });

    return {
      postsChecked: postsRes.rows.length,
      scoresWritten,
      outcomesUpserted,
      popsTriggered,
      silentMutesDetected,
      killOrPivotAlerted,
      chainedRollupJobId,
    };
  };
}
