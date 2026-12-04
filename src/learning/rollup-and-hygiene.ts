/**
 * `nightly_rollup` and `monthly_hygiene` batch job handlers
 * (WFDJ-PRD.md §11.5, migrations 0016 & 0018):
 * - Watermark-guarded `lesson_applications.confidence_applied_at` updates (zero double-counting)
 * - Contradiction pass (>= 6/8 failures -> `challenged` + draft challenge experiment + work item)
 * - Weekly Sunday Proof Law evaluation + reversible soft-rule patching/reversion
 * - Empirical `genre_cards` refresh once `sample_size >= 50`
 * - Monthly 10% confidence decay, `< 0.50` / `< 0.20` / `> 90 d` transitions, orphan `embedding_registry` cleanup
 */

import type pg from 'pg';
import { withTransaction, type LessonStatus, type Logger, type Queryable } from '../shared/index.js';
import type { JobContext, JobHandler } from '../worker/registry.js';
import {
  applySoftRulePatch,
  evaluateExperimentProof,
  revertSoftRulePatch,
  type ExperimentPostSample,
  type VariantTasteSummary,
} from './proof-law.js';

// ---------------------------------------------------------------------------
// Pure mathematical helpers (exported for unit tests)
// ---------------------------------------------------------------------------

/**
 * Confirmation confidence step per §11.5:
 * `outcome_success = true` -> `min(0.95, confidence + 0.10 * (1 - confidence))`
 * `outcome_success = false` -> `confidence * 0.95`
 */
export function computeUpdatedLessonConfidence(
  currentConfidence: number,
  outcomeSuccess: boolean,
): number {
  const c = Math.min(1, Math.max(0, currentConfidence));
  const next = outcomeSuccess ? Math.min(0.95, c + 0.1 * (1 - c)) : c * 0.95;
  return Number(next.toFixed(3));
}

/**
 * Contradiction pass check per §11.5:
 * Triggered when a lesson has at least `windowSize` (8) evaluated applications
 * and at least `minFailures` (6) of the most recent 8 failed.
 */
export function isContradictionTriggered(
  recentOutcomes: readonly boolean[],
  windowSize = 8,
  minFailures = 6,
): boolean {
  if (recentOutcomes.length < windowSize) return false;
  const slice = recentOutcomes.slice(0, windowSize);
  const failures = slice.filter((ok) => !ok).length;
  return failures >= minFailures;
}

/**
 * Empirical genre card confidence per §11.5:
 * `min(0.9, 0.35 + 0.011 * sample_size)` once `sample_size >= 50`.
 */
export function computeEmpiricalGenreConfidence(sampleSize: number): number {
  return Number(Math.min(0.9, 0.35 + 0.011 * sampleSize).toFixed(3));
}

export interface MonthlyDecayDecision {
  decayedConfidence: number;
  nextStatus: LessonStatus;
  reason: 'unchanged' | 'proven_below_0_50' | 'probation_below_0_20' | 'probation_over_90d';
}

/**
 * Computes monthly 10% confidence decay and threshold transitions per §11.5:
 * - Unconfirmed > 30 d -> `confidence * 0.90`
 * - `proven` < 0.50 -> `challenged`
 * - `probation` < 0.20 OR approved > 90 d without reaching `proven` -> `retired`
 */
export function evaluateMonthlyLessonDecay(params: {
  status: LessonStatus;
  confidence: number;
  unconfirmedOver30Days: boolean;
  probationDaysElapsed: number;
}): MonthlyDecayDecision {
  const decayedConfidence = params.unconfirmedOver30Days
    ? Number((Math.max(0, params.confidence) * 0.9).toFixed(3))
    : Number(Math.max(0, params.confidence).toFixed(3));

  if (params.status === 'proven' && decayedConfidence < 0.5) {
    return {
      decayedConfidence,
      nextStatus: 'challenged',
      reason: 'proven_below_0_50',
    };
  }

  if (params.status === 'probation') {
    if (decayedConfidence < 0.2) {
      return {
        decayedConfidence,
        nextStatus: 'retired',
        reason: 'probation_below_0_20',
      };
    }
    if (params.probationDaysElapsed > 90) {
      return {
        decayedConfidence,
        nextStatus: 'retired',
        reason: 'probation_over_90d',
      };
    }
  }

  return {
    decayedConfidence,
    nextStatus: params.status,
    reason: 'unchanged',
  };
}

/**
 * Checks whether `date` falls on Sunday in the given IANA timezone (default `America/Chicago`).
 */
export function isSundayInTimezone(date: Date, timeZone = 'America/Chicago'): boolean {
  const weekday = new Intl.DateTimeFormat('en-US', {
    timeZone,
    weekday: 'short',
  }).format(date);
  return weekday === 'Sun';
}

// ---------------------------------------------------------------------------
// `nightly_rollup` handler
// ---------------------------------------------------------------------------

export interface NightlyRollupDeps {
  pool: Queryable;
  logger: Logger;
  timeZone?: string;
  now?: () => Date;
}

interface UnappliedLessonAppRow {
  application_id: string;
  lesson_id: string;
  outcome_success: boolean;
  confidence: string | number;
  supporting_post_count: number;
}

async function ensureChallengeExperimentAndWorkItem(
  pool: Queryable,
  lesson: { id: string; statement: string; scope_genre_id?: string | null },
): Promise<{ experimentCreated: boolean; workItemCreated: boolean }> {
  const existingExp = await pool.query<{ id: string }>(
    `SELECT id
       FROM experiments
      WHERE lesson_id = $1
        AND status IN ('draft', 'active')
        AND deleted_at IS NULL
      LIMIT 1`,
    [lesson.id],
  );

  let experimentCreated = false;
  let challengeExpId = existingExp.rows[0]?.id ?? null;

  if (!challengeExpId) {
    const code = `challenge-${lesson.id.slice(0, 8)}-${Date.now().toString(36)}`;
    const expRes = await pool.query<{ id: string }>(
      `INSERT INTO experiments (
         code, title, hypothesis, status, is_exploration, min_n_per_variant,
         scope_genre_id, lesson_id
       )
       VALUES ($1, $2, $3, 'draft', true, 8, $4, $5)
       RETURNING id`,
      [
        code,
        `Challenge lesson ${lesson.id.slice(0, 8)}`,
        `Re-test challenged lesson: ${lesson.statement.slice(0, 200)}`,
        lesson.scope_genre_id ?? null,
        lesson.id,
      ],
    );
    challengeExpId = expRes.rows[0]?.id ?? null;
    experimentCreated = challengeExpId !== null;
  }

  const existingWi = await pool.query<{ id: string }>(
    `SELECT id
       FROM work_items
      WHERE source = 'lesson'
        AND source_ref_type = 'lesson'
        AND source_ref_id = $1
        AND status NOT IN ('done', 'cancelled')
        AND deleted_at IS NULL
      LIMIT 1`,
    [lesson.id],
  );

  let workItemCreated = false;
  if (existingWi.rows.length === 0) {
    await pool.query(
      `INSERT INTO work_items (
         title, description, status, priority, source, source_ref_type, source_ref_id, metadata
       )
       VALUES ($1, $2, 'ready', 60, 'lesson', 'lesson', $3, $4::jsonb)`,
      [
        `Activate challenge experiment for lesson ${lesson.id.slice(0, 8)}`,
        `Challenged lesson: ${lesson.statement}`,
        lesson.id,
        JSON.stringify({ experiment_id: challengeExpId }),
      ],
    );
    workItemCreated = true;
  }

  return { experimentCreated, workItemCreated };
}

/**
 * Creates the `nightly_rollup` batch job handler (WFDJ-PRD.md §11.5):
 * 1. Applies confidence updates ONLY for `lesson_applications WHERE outcome_success IS NOT NULL AND confidence_applied_at IS NULL`
 *    and stamps `confidence_applied_at = now()` so re-runs never double-count.
 * 2. Runs contradiction pass (>= 6/8 failures -> `challenged` + draft challenge experiment + work item).
 * 3. On Sunday (or `payload.force_proof_eval === true`), evaluates the 6-condition Proof Law
 *    for active experiments linked to `probation` / `challenged` lessons and applies/reverts soft rules.
 * 4. Recomputes empirical `genre_cards` whenever hydrated `sample_size >= 50`.
 */
export function createNightlyRollupHandler(deps: NightlyRollupDeps): JobHandler {
  return async (ctx: JobContext): Promise<Record<string, unknown>> => {
    const now = (deps.now ?? (() => new Date()))();
    const tz = deps.timeZone ?? 'America/Chicago';
    const forceProofEval = Boolean(
      ctx.job.payload?.force_proof_eval || ctx.job.payload?.evaluate_proof_law,
    );

    // 1. Watermark-guarded lesson confidence updates
    await ctx.progress('applying_lesson_confidence_updates');
    const unappliedRes = await deps.pool.query<UnappliedLessonAppRow>(
      `SELECT la.id AS application_id,
              la.lesson_id,
              la.outcome_success,
              l.confidence,
              l.supporting_post_count
         FROM lesson_applications la
         JOIN lessons l ON l.id = la.lesson_id
        WHERE la.outcome_success IS NOT NULL
          AND la.confidence_applied_at IS NULL
          AND l.deleted_at IS NULL
        ORDER BY la.applied_at ASC`,
    );

    let confidenceApplicationsProcessed = 0;
    const latestConfidence = new Map<string, number>();

    for (const row of unappliedRes.rows) {
      // Stamp watermark first with guard so concurrent or repeated runs cannot double-count
      const stampRes = await deps.pool.query<{ id: string }>(
        `UPDATE lesson_applications
            SET confidence_applied_at = $2
          WHERE id = $1
            AND confidence_applied_at IS NULL
          RETURNING id`,
        [row.application_id, now.toISOString()],
      );
      if (stampRes.rows.length === 0) {
        continue;
      }

      const currentConf =
        latestConfidence.get(row.lesson_id) ?? Number(row.confidence);
      const nextConf = computeUpdatedLessonConfidence(
        currentConf,
        Boolean(row.outcome_success),
      );
      latestConfidence.set(row.lesson_id, nextConf);

      if (row.outcome_success) {
        await deps.pool.query(
          `UPDATE lessons
              SET confidence               = $2,
                  last_confirmed_at        = $3,
                  supporting_post_count    = supporting_post_count + 1,
                  distinct_weeks_confirmed = (
                    SELECT COUNT(DISTINCT to_char(applied_at AT TIME ZONE 'UTC', 'IYYY-"W"IW'))::int
                      FROM lesson_applications
                     WHERE lesson_id = $1
                       AND outcome_success = true
                  ),
                  updated_at               = $3
            WHERE id = $1`,
          [row.lesson_id, nextConf, now.toISOString()],
        );
      } else {
        await deps.pool.query(
          `UPDATE lessons
              SET confidence = $2,
                  updated_at = $3
            WHERE id = $1`,
          [row.lesson_id, nextConf, now.toISOString()],
        );
      }

      confidenceApplicationsProcessed += 1;
    }

    // 2. Contradiction pass: >= 6 failures in the last 8 evaluated applications -> `challenged`
    await ctx.progress('running_contradiction_pass');
    const activeLessonsRes = await deps.pool.query<{
      id: string;
      statement: string;
      status: LessonStatus;
      scope_genre_id: string | null;
    }>(
      `SELECT id, statement, status, scope_genre_id
         FROM lessons
        WHERE status IN ('probation', 'proven')
          AND deleted_at IS NULL`,
    );

    let contradictionsOpened = 0;
    for (const lesson of activeLessonsRes.rows) {
      const recentRes = await deps.pool.query<{ outcome_success: boolean }>(
        `SELECT outcome_success
           FROM lesson_applications
          WHERE lesson_id = $1
            AND outcome_success IS NOT NULL
          ORDER BY applied_at DESC
          LIMIT 8`,
        [lesson.id],
      );
      const outcomes = recentRes.rows.map((r) => Boolean(r.outcome_success));
      if (!isContradictionTriggered(outcomes, 8, 6)) {
        continue;
      }

      const failCount = outcomes.filter((ok) => !ok).length;
      await deps.pool.query(
        `INSERT INTO learning_contradictions (
           lesson_id, status, claim_summary, counter_summary
         )
         VALUES ($1, 'open', $2, $3)`,
        [
          lesson.id,
          lesson.statement,
          `${failCount}/8 recent lesson applications failed`,
        ],
      );

      await deps.pool.query(
        `UPDATE lessons
            SET status     = 'challenged',
                updated_at = $2
          WHERE id = $1`,
        [lesson.id, now.toISOString()],
      );

      await deps.pool.query(
        `INSERT INTO learning_events (kind, lesson_id, summary, actor_type, actor_id, payload)
         VALUES ('lesson_challenged', $1, $2, 'system', 'wfdj-worker', $3::jsonb)`,
        [
          lesson.id,
          `Lesson challenged after ${failCount}/8 recent application failures`,
          JSON.stringify({ failures: failCount, window: 8 }),
        ],
      );

      await ensureChallengeExperimentAndWorkItem(deps.pool, lesson);
      contradictionsOpened += 1;
    }

    // 3. Weekly Proof Law evaluation (Sunday only, unless force_proof_eval=true)
    let experimentsEvaluated = 0;
    let lessonsProven = 0;
    let lessonsRetiredFromChallenge = 0;
    let rulesPatched = 0;
    let rulesReverted = 0;

    if (forceProofEval || isSundayInTimezone(now, tz)) {
      await ctx.progress('evaluating_sunday_proof_law');
      const expRes = await deps.pool.query<{
        experiment_id: string;
        control_variant_id: string | null;
        min_n_per_variant: number;
        lesson_id: string;
        lesson_status: LessonStatus;
        lesson_statement: string;
        rule_code: string | null;
        rule_patch: Record<string, unknown> | null;
      }>(
        `SELECT e.id AS experiment_id,
                e.control_variant_id,
                e.min_n_per_variant,
                l.id AS lesson_id,
                l.status AS lesson_status,
                l.statement AS lesson_statement,
                l.rule_code,
                l.rule_patch
           FROM experiments e
           JOIN lessons l ON (l.experiment_id = e.id OR e.lesson_id = l.id)
          WHERE e.status = 'active'
            AND e.deleted_at IS NULL
            AND l.status IN ('probation', 'challenged')
            AND l.deleted_at IS NULL`,
      );

      for (const exp of expRes.rows) {
        if (!exp.control_variant_id) continue;
        experimentsEvaluated += 1;

        const variantsRes = await deps.pool.query<{ id: string }>(
          `SELECT id FROM experiment_variants WHERE experiment_id = $1`,
          [exp.experiment_id],
        );
        const variantIds = variantsRes.rows.map((v) => v.id);

        const postsRes = await deps.pool.query<{
          post_id: string;
          variant_id: string;
          published_at: Date | string;
          eff_ss: number | string | null;
          eff_s: number | string | null;
        }>(
          `SELECT p.id AS post_id,
                  psess.variant_id,
                  p.published_at,
                  MAX(CASE WHEN ps.formula_version = 'v1_saves_share' THEN ps.efficiency_score END) AS eff_ss,
                  MAX(CASE WHEN ps.formula_version = 'v1_shares_only' THEN ps.efficiency_score END) AS eff_s
             FROM planning_sessions psess
             JOIN generations g ON g.planning_session_id = psess.id
             JOIN posts p ON p.generation_id = g.id
             JOIN post_scores ps ON ps.post_id = p.id AND ps.horizon = '72h'
            WHERE psess.experiment_id = $1
              AND psess.variant_id IS NOT NULL
              AND p.deleted_at IS NULL
              AND p.status NOT IN ('removed', 'muted')
            GROUP BY p.id, psess.variant_id, p.published_at`,
          [exp.experiment_id],
        );

        const postSamples: ExperimentPostSample[] = postsRes.rows.map((r) => ({
          postId: r.post_id,
          variantId: r.variant_id,
          publishedAt: r.published_at,
          efficiencySavesShare: r.eff_ss !== null ? Number(r.eff_ss) : null,
          efficiencySharesOnly: r.eff_s !== null ? Number(r.eff_s) : null,
        }));

        const tasteRes = await deps.pool.query<{
          variant_id: string;
          accept_rate: number | string;
          mean_r_grade: number | string;
          graded_count: number | string;
        }>(
          `SELECT psess.variant_id,
                  AVG(CASE WHEN d_out.success THEN 1.0 ELSE 0.0 END) AS accept_rate,
                  AVG(d_out.score) AS mean_r_grade,
                  COUNT(*)::int AS graded_count
             FROM planning_sessions psess
             JOIN decision_log dl ON dl.planning_session_id = psess.id AND dl.decision_type = 'plan'
             JOIN decision_outcomes d_out ON d_out.decision_log_id = dl.id AND d_out.outcome_type = 'slack_grade'
            WHERE psess.experiment_id = $1
              AND psess.variant_id IS NOT NULL
            GROUP BY psess.variant_id`,
          [exp.experiment_id],
        );

        const tasteByVariant: Record<string, VariantTasteSummary> = {};
        for (const t of tasteRes.rows) {
          tasteByVariant[t.variant_id] = {
            acceptRate: Number(t.accept_rate),
            meanRGrade: Number(t.mean_r_grade),
            gradedCount: Number(t.graded_count),
          };
        }

        const proof = evaluateExperimentProof({
          experimentId: exp.experiment_id,
          controlVariantId: exp.control_variant_id,
          variantIds,
          posts: postSamples,
          tasteByVariant,
          minNPerVariant: exp.min_n_per_variant,
        });

        // A successful proof or re-test changes the lesson, rule, experiment,
        // and audit record together. Lock both rows so competing rollups cannot
        // apply the same rule twice or promote a stale experiment.
        if (
          (proof.passed && proof.winnerVariantId) ||
          (exp.lesson_status === 'challenged' && proof.conditionsReadyForEvaluation)
        ) {
          await withTransaction(deps.pool as pg.Pool, async (client) => {
            const locked = await client.query(
              `SELECT e.id FROM experiments e JOIN lessons l ON l.id = $2
                WHERE e.id = $1 AND e.status = 'active' AND l.status = $3
                  AND (l.experiment_id = e.id OR e.lesson_id = l.id)
                FOR UPDATE OF e, l`,
              [exp.experiment_id, exp.lesson_id, exp.lesson_status],
            );
            if (!locked.rows.length) return;
            if (proof.passed && proof.winnerVariantId) {
              await client.query(
                `UPDATE lessons
                    SET status            = 'proven',
                        confidence        = 0.800,
                        last_confirmed_at = $2,
                        updated_at        = $2
                  WHERE id = $1`,
                [exp.lesson_id, now.toISOString()],
              );

              if (exp.rule_code && exp.rule_patch) {
                await applySoftRulePatch(client, exp.rule_code, exp.rule_patch, exp.lesson_id);
                rulesPatched += 1;
              }

              await client.query(
                `UPDATE experiments
                    SET status     = 'completed',
                        ended_at   = $2,
                        updated_at = $2
                  WHERE id = $1`,
                [exp.experiment_id, now.toISOString()],
              );

              if (exp.lesson_status === 'challenged') {
                await client.query(
                  `UPDATE learning_contradictions
                      SET status = 'resolved', resolved_at = $2, updated_at = $2
                    WHERE lesson_id = $1 AND status = 'open'`,
                  [exp.lesson_id, now.toISOString()],
                );
              }

              await client.query(
                `INSERT INTO learning_events (kind, lesson_id, summary, actor_type, actor_id, payload)
                 VALUES ('lesson_proven', $1, $2, 'system', 'wfdj-worker', $3::jsonb)`,
                [
                  exp.lesson_id,
                  `Lesson proven by 6-condition Proof Law (winner=${proof.winnerVariantId})`,
                  JSON.stringify(proof),
                ],
              );
              lessonsProven += 1;
            } else if (exp.lesson_status === 'challenged' && proof.conditionsReadyForEvaluation) {
              // Challenged lesson failed re-test after reaching required N & weeks -> retire & revert soft rule
              await client.query(
                `UPDATE lessons
                    SET status     = 'retired',
                        retired_at = $2,
                        updated_at = $2
                  WHERE id = $1`,
                [exp.lesson_id, now.toISOString()],
              );

              if (exp.rule_code) {
                const rev = await revertSoftRulePatch(client, exp.rule_code, exp.lesson_id);
                if (rev.reverted) rulesReverted += 1;
              }

              await client.query(
                `UPDATE learning_contradictions
                    SET status = 'retired_lesson', resolved_at = $2, updated_at = $2
                  WHERE lesson_id = $1 AND status = 'open'`,
                [exp.lesson_id, now.toISOString()],
              );

              await client.query(
                `UPDATE experiments
                    SET status     = 'completed',
                        ended_at   = $2,
                        updated_at = $2
                  WHERE id = $1`,
                [exp.experiment_id, now.toISOString()],
              );

              await client.query(
                `INSERT INTO learning_events (kind, lesson_id, summary, actor_type, actor_id, payload)
                 VALUES ('lesson_retired', $1, $2, 'system', 'wfdj-worker', $3::jsonb)`,
                [
                  exp.lesson_id,
                  'Challenged lesson failed Proof Law re-test and was retired',
                  JSON.stringify(proof),
                ],
              );
              lessonsRetiredFromChallenge += 1;
            }
          });
        }
      }
    }

    // 4. Empirical genre_cards refresh when hydrated sample_size >= 50 (§11.5)
    await ctx.progress('updating_empirical_genre_cards');
    const genreStatsRes = await deps.pool.query<{
      genre_id: string;
      sample_size: number | string;
      bpm_p05: number | string;
      bpm_p50: number | string;
      bpm_p95: number | string;
      top_keys: string[] | null;
    }>(
      `SELECT s.primary_genre_id AS genre_id,
              COUNT(*)::int AS sample_size,
              percentile_cont(0.05) WITHIN GROUP (ORDER BY s.bpm) AS bpm_p05,
              percentile_cont(0.50) WITHIN GROUP (ORDER BY s.bpm) AS bpm_p50,
              percentile_cont(0.95) WITHIN GROUP (ORDER BY s.bpm) AS bpm_p95,
              (
                SELECT ARRAY_AGG(k.camelot ORDER BY k.cnt DESC)
                  FROM (
                    SELECT s2.camelot, COUNT(*) AS cnt
                      FROM songs s2
                     WHERE s2.primary_genre_id = s.primary_genre_id
                       AND s2.hydration_status = 'hydrated'
                       AND s2.deleted_at IS NULL
                       AND s2.camelot IS NOT NULL
                     GROUP BY s2.camelot
                     ORDER BY cnt DESC
                     LIMIT 6
                  ) k
              ) AS top_keys
         FROM songs s
        WHERE s.primary_genre_id IS NOT NULL
          AND s.hydration_status = 'hydrated'
          AND s.deleted_at IS NULL
          AND s.bpm IS NOT NULL
        GROUP BY s.primary_genre_id
       HAVING COUNT(*) >= 50`,
    );

    let genreCardsUpdated = 0;
    for (const g of genreStatsRes.rows) {
      const sampleSize = Number(g.sample_size);
      if (sampleSize < 50) continue;

      const latestCardRes = await deps.pool.query<{
        version: number;
        sample_size: number;
        meter: string | null;
        swing: number | string | null;
        structure_notes: string | null;
        chord_habits: Record<string, unknown>;
        drum_patterns: Record<string, unknown>;
        instruments: unknown[];
        vocal_style: string | null;
        mix_targets: Record<string, unknown>;
        hook_placement: string | null;
        template_rpp: string | null;
        reference_uri: string | null;
      }>(
        `SELECT version, sample_size, meter, swing, structure_notes, chord_habits,
                drum_patterns, instruments, vocal_style, mix_targets, hook_placement,
                template_rpp, reference_uri
           FROM genre_cards
          WHERE genre_id = $1
          ORDER BY version DESC
          LIMIT 1`,
        [g.genre_id],
      );

      const prevCard = latestCardRes.rows[0];
      if (prevCard && prevCard.sample_size === sampleSize) {
        continue; // Already up to date for this sample size
      }

      const nextVersion = (prevCard?.version ?? 0) + 1;
      const confidence = computeEmpiricalGenreConfidence(sampleSize);

      await deps.pool.query(
        `INSERT INTO genre_cards (
           genre_id, version, tempo_bpm_min, tempo_bpm_max, tempo_bpm_typical,
           meter, swing, structure_notes, chord_habits, drum_patterns, instruments,
           vocal_style, mix_targets, hook_placement, typical_keys, template_rpp,
           reference_uri, sample_size, confidence, source
         )
         VALUES (
           $1, $2, $3, $4, $5,
           $6, $7, $8, $9::jsonb, $10::jsonb, $11::jsonb,
           $12, $13::jsonb, $14, $15, $16,
           $17, $18, $19, 'empirical'
         )`,
        [
          g.genre_id,
          nextVersion,
          Number(Number(g.bpm_p05).toFixed(2)),
          Number(Number(g.bpm_p95).toFixed(2)),
          Number(Number(g.bpm_p50).toFixed(2)),
          prevCard?.meter ?? '4/4',
          prevCard?.swing ?? null,
          prevCard?.structure_notes ?? null,
          JSON.stringify(prevCard?.chord_habits ?? {}),
          JSON.stringify(prevCard?.drum_patterns ?? {}),
          JSON.stringify(prevCard?.instruments ?? []),
          prevCard?.vocal_style ?? null,
          JSON.stringify(prevCard?.mix_targets ?? {}),
          prevCard?.hook_placement ?? null,
          g.top_keys ?? [],
          prevCard?.template_rpp ?? null,
          prevCard?.reference_uri ?? null,
          sampleSize,
          confidence,
        ],
      );
      genreCardsUpdated += 1;
    }

    deps.logger.info('nightly_rollup_completed', {
      confidenceApplicationsProcessed,
      contradictionsOpened,
      experimentsEvaluated,
      lessonsProven,
      lessonsRetiredFromChallenge,
      rulesPatched,
      rulesReverted,
      genreCardsUpdated,
    });

    return {
      confidenceApplicationsProcessed,
      contradictionsOpened,
      experimentsEvaluated,
      lessonsProven,
      lessonsRetiredFromChallenge,
      rulesPatched,
      rulesReverted,
      genreCardsUpdated,
    };
  };
}

// ---------------------------------------------------------------------------
// `monthly_hygiene` handler
// ---------------------------------------------------------------------------

export interface MonthlyHygieneDeps {
  pool: Queryable;
  logger: Logger;
  now?: () => Date;
}

const ORPHAN_EMBEDDING_CLEANUP_SQL = `
DELETE FROM embedding_registry er
 WHERE (er.source_table = 'songs' AND NOT EXISTS (
          SELECT 1 FROM songs s WHERE s.id = er.source_id AND s.deleted_at IS NULL
        ))
    OR (er.source_table = 'library_assets' AND NOT EXISTS (
          SELECT 1 FROM library_assets la WHERE la.id = er.source_id AND la.active = true
        ))
    OR (er.source_table = 'lessons' AND NOT EXISTS (
          SELECT 1 FROM lessons l WHERE l.id = er.source_id AND l.deleted_at IS NULL
        ))
    OR (er.source_table = 'genre_cards' AND NOT EXISTS (
          SELECT 1 FROM genre_cards gc WHERE gc.id = er.source_id
        ))
    OR (er.source_table = 'playbooks' AND NOT EXISTS (
          SELECT 1 FROM playbooks pb WHERE pb.id = er.source_id AND pb.active = true
        ))
    OR (er.source_table = 'owned_element_versions' AND NOT EXISTS (
          SELECT 1 FROM owned_element_versions oev WHERE oev.id = er.source_id
        ))
    OR (er.source_table = 'generations' AND NOT EXISTS (
          SELECT 1 FROM generations g WHERE g.id = er.source_id AND g.deleted_at IS NULL
        ))
RETURNING er.id`;

/**
 * Creates the `monthly_hygiene` batch job handler (1st of month 04:00 CT, §11.5):
 * 1. 10% confidence decay on `probation` / `proven` lessons unconfirmed > 30 days.
 * 2. Applies threshold transitions: `proven` `< 0.50 -> challenged` (+ draft challenge experiment),
 *    `probation` `< 0.20` or `> 90 d` without reaching `proven` -> `retired`.
 * 3. Deletes orphaned polymorphic `embedding_registry` rows (cascading to `embeddings`).
 */
export function createMonthlyHygieneHandler(deps: MonthlyHygieneDeps): JobHandler {
  return async (ctx: JobContext): Promise<Record<string, unknown>> => {
    const now = (deps.now ?? (() => new Date()))();
    const nowMs = now.getTime();

    await ctx.progress('decaying_stale_lessons');

    const lessonsRes = await deps.pool.query<{
      id: string;
      statement: string;
      status: LessonStatus;
      confidence: number | string;
      scope_genre_id: string | null;
      last_confirmed_at: Date | string | null;
      approved_at: Date | string | null;
      created_at: Date | string;
    }>(
      `SELECT id, statement, status, confidence, scope_genre_id,
              last_confirmed_at, approved_at, created_at
         FROM lessons
        WHERE status IN ('probation', 'proven')
          AND deleted_at IS NULL`,
    );

    let lessonsDecayed = 0;
    let lessonsChallenged = 0;
    let lessonsRetired = 0;

    const dateParts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit' }).formatToParts(now);
    const period = `${dateParts.find(p => p.type === 'year')?.value}-${dateParts.find(p => p.type === 'month')?.value}`;
    for (const candidate of lessonsRes.rows) {
      await withTransaction(deps.pool as pg.Pool, async (client) => {
        const locked = await client.query<typeof candidate & { last_decay_period: string | null }>(
          `SELECT id, statement, status, confidence, scope_genre_id, last_confirmed_at, approved_at, created_at,
                  to_char(last_decay_period, 'YYYY-MM') AS last_decay_period
             FROM lessons WHERE id = $1 AND status IN ('probation', 'proven') AND deleted_at IS NULL FOR UPDATE`,
          [candidate.id],
        );
        const lesson = locked.rows[0];
        if (!lesson) return;
        const refConfirmed = lesson.last_confirmed_at ?? lesson.approved_at ?? lesson.created_at;
        const refConfirmedMs =
          refConfirmed instanceof Date ? refConfirmed.getTime() : Date.parse(refConfirmed);
        const daysSinceConfirmed = (nowMs - refConfirmedMs) / 86_400_000;

        const approvedRef = lesson.approved_at ?? lesson.created_at;
        const approvedMs =
          approvedRef instanceof Date ? approvedRef.getTime() : Date.parse(approvedRef);
        const probationDaysElapsed = (nowMs - approvedMs) / 86_400_000;

        const unconfirmedOver30Days = daysSinceConfirmed > 30 && (!lesson.last_decay_period || lesson.last_decay_period < period);
        const decision = evaluateMonthlyLessonDecay({
          status: lesson.status,
          confidence: Number(lesson.confidence),
          unconfirmedOver30Days,
          probationDaysElapsed,
        });

        if (!unconfirmedOver30Days && decision.nextStatus === lesson.status) {
          return;
        }

        if (unconfirmedOver30Days) {
          lessonsDecayed += 1;
          await client.query('UPDATE lessons SET last_decay_period = $2::date WHERE id = $1', [lesson.id, `${period}-01`]);
          await client.query(
            `INSERT INTO learning_events (kind, lesson_id, summary, actor_type, actor_id, payload)
             VALUES ('lesson_decayed', $1, $2, 'system', 'wfdj-worker', $3::jsonb)`,
            [
              lesson.id,
              `Monthly 10% confidence decay (${Number(lesson.confidence).toFixed(3)} -> ${decision.decayedConfidence.toFixed(3)})`,
              JSON.stringify({
                previous_confidence: Number(lesson.confidence),
                new_confidence: decision.decayedConfidence,
                days_since_confirmed: Number(daysSinceConfirmed.toFixed(1)),
              }),
            ],
          );
        }

        if (decision.nextStatus === 'challenged') {
          lessonsChallenged += 1;
          await client.query(
            `UPDATE lessons
                SET confidence = $2,
                    status     = 'challenged',
                    updated_at = $3
              WHERE id = $1`,
            [lesson.id, decision.decayedConfidence, now.toISOString()],
          );
          await client.query(
            `INSERT INTO learning_events (kind, lesson_id, summary, actor_type, actor_id, payload)
             VALUES ('lesson_challenged', $1, $2, 'system', 'wfdj-worker', $3::jsonb)`,
            [
              lesson.id,
              `Proven lesson decayed below 0.50 (${decision.decayedConfidence.toFixed(3)}) and moved to challenged`,
              JSON.stringify({ reason: decision.reason, confidence: decision.decayedConfidence }),
            ],
          );
          await ensureChallengeExperimentAndWorkItem(client, lesson);
        } else if (decision.nextStatus === 'retired') {
          lessonsRetired += 1;
          await client.query(
            `UPDATE lessons
                SET confidence = $2,
                    status     = 'retired',
                    retired_at = $3,
                    updated_at = $3
              WHERE id = $1`,
            [lesson.id, decision.decayedConfidence, now.toISOString()],
          );
          await client.query(
            `INSERT INTO learning_events (kind, lesson_id, summary, actor_type, actor_id, payload)
             VALUES ('lesson_retired', $1, $2, 'system', 'wfdj-worker', $3::jsonb)`,
            [
              lesson.id,
              `Probation lesson retired (${decision.reason})`,
              JSON.stringify({
                reason: decision.reason,
                confidence: decision.decayedConfidence,
                probation_days: Number(probationDaysElapsed.toFixed(1)),
              }),
            ],
          );
        } else {
          await client.query(
            `UPDATE lessons
                SET confidence = $2,
                    updated_at = $3
              WHERE id = $1`,
            [lesson.id, decision.decayedConfidence, now.toISOString()],
          );
        }
      });
    }

    // 3. Delete orphaned polymorphic embedding_registry rows
    await ctx.progress('pruning_orphaned_embeddings');
    const orphanRes = await deps.pool.query<{ id: string }>(ORPHAN_EMBEDDING_CLEANUP_SQL);
    const orphanedEmbeddingsDeleted = orphanRes.rowCount ?? orphanRes.rows.length;

    deps.logger.info('monthly_hygiene_completed', {
      lessonsDecayed,
      lessonsChallenged,
      lessonsRetired,
      orphanedEmbeddingsDeleted,
    });

    return {
      lessonsDecayed,
      lessonsChallenged,
      lessonsRetired,
      orphanedEmbeddingsDeleted,
    };
  };
}
