/**
 * 10-field ADR Rubric schema, `m:ss-m:ss label [note]` moment parser,
 * `mix_setup` builder, Block Kit rubric card & modal builders, and
 * transactional two-partner grading engine (`SELECT ... FOR UPDATE`)
 * per WFDJ-PRD.md §3.4, §5.8, §6.2, §6.8, and blocker B5.
 *
 * INVARIANT (B5): Accepting a song or generation NEVER enqueues GPU work
 * (`gpu_start`, `deconstruct_track`, `music_make`) and NEVER inserts `gpu_sessions`.
 */

import { z } from 'zod';
import { computeGradeReward, upsertDecisionOutcome } from '../learning/experiments.js';
import {
  enqueueJob,
  type AcceptReject,
  type GenerationStatus,
  type LibraryAssetKind,
  type MixSetup,
  type ProgressionStatus,
  type Queryable,
  type ReferenceUse,
  type SlackHumanActor,
} from '../shared/index.js';

export const MOMENT_LABELS = [
  'drop',
  'sound',
  'vocal',
  'vocal_chop',
  'bass',
  'drum',
  'hook',
  'mix_move',
  'other',
] as const;

export type MomentLabel = (typeof MOMENT_LABELS)[number];

const MOMENT_LABEL_SET: ReadonlySet<string> = new Set(MOMENT_LABELS);

export const REFERENCE_USES: readonly ReferenceUse[] = [
  'learn',
  'cover_inspire',
  'mix_fuel',
  'skip_create',
];

export const ACCEPT_REJECT_VALUES: readonly AcceptReject[] = [
  'accept',
  'reject',
  'abstain',
];

export interface ParsedMoment {
  lineNumber: number;
  startMs: number;
  endMs: number;
  label: MomentLabel;
  note: string | null;
}

export type ParseMomentsResult =
  | { ok: true; moments: ParsedMoment[] }
  | { ok: false; errors: string[] };

/**
 * Parses `m:ss` (or `h:mm:ss`) into milliseconds. Returns `null` if malformed.
 */
export function parseTimestampToMs(raw: string): number | null {
  const trimmed = raw.trim();
  const mmss = /^(\d{1,3}):([0-5]\d)$/.exec(trimmed);
  if (mmss) {
    const mins = Number(mmss[1]);
    const secs = Number(mmss[2]);
    return (mins * 60 + secs) * 1000;
  }
  const hhmmss = /^(\d{1,2}):([0-5]\d):([0-5]\d)$/.exec(trimmed);
  if (hhmmss) {
    const hrs = Number(hhmmss[1]);
    const mins = Number(hhmmss[2]);
    const secs = Number(hhmmss[3]);
    return (hrs * 3600 + mins * 60 + secs) * 1000;
  }
  return null;
}

export function formatMsToTimestamp(ms: number): string {
  const totalSec = Math.max(0, Math.round(ms / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

/**
 * Parses multiline best-moments field where each non-blank line has the syntax:
 * `m:ss-m:ss label [note]`
 *
 * Rejects malformed timestamps, unknown labels, and any line with `end <= start` (§6.2).
 */
export function parseMomentLines(raw: string | undefined | null): ParseMomentsResult {
  if (!raw || raw.trim() === '') {
    return { ok: true, moments: [] };
  }

  const lines = raw.split(/\r?\n/);
  const moments: ParsedMoment[] = [];
  const errors: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const lineNum = i + 1;
    const line = lines[i]!.trim();
    if (!line) continue;

    const match = /^(\d{1,3}:[0-5]\d(?::[0-5]\d)?)\s*[-–]\s*(\d{1,3}:[0-5]\d(?::[0-5]\d)?)\s+([A-Za-z_]+)(?:\s+(.*))?$/.exec(
      line,
    );
    if (!match) {
      errors.push(
        `Line ${lineNum}: expected "m:ss-m:ss label [note]" (got "${line.slice(0, 60)}")`,
      );
      continue;
    }

    const startMs = parseTimestampToMs(match[1]!);
    const endMs = parseTimestampToMs(match[2]!);
    const rawLabel = match[3]!.toLowerCase();
    const note = match[4]?.trim() || null;

    if (startMs === null || endMs === null) {
      errors.push(`Line ${lineNum}: invalid timestamp range "${match[1]}-${match[2]}"`);
      continue;
    }
    if (endMs <= startMs) {
      errors.push(
        `Line ${lineNum}: end time (${match[2]}) must be greater than start time (${match[1]})`,
      );
      continue;
    }
    if (!MOMENT_LABEL_SET.has(rawLabel)) {
      errors.push(
        `Line ${lineNum}: unknown label "${rawLabel}" (allowed: ${MOMENT_LABELS.join(', ')})`,
      );
      continue;
    }

    moments.push({
      lineNumber: lineNum,
      startMs,
      endMs,
      label: rawLabel as MomentLabel,
      note,
    });
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }
  return { ok: true, moments };
}

export const mixSetupInputSchema = z.object({
  notes: z.string().trim().max(1000).optional(),
  entry_bar: z.coerce.number().int().min(1).max(512).optional(),
  hpf_hz: z.coerce.number().min(20).max(20_000).optional(),
  pitch_semitones: z.coerce.number().int().min(-12).max(12).optional(),
  target_bpm: z.coerce.number().min(40).max(250).optional(),
  snap: z.enum(['downbeat', 'beat']).optional(),
});

export type MixSetupInput = z.infer<typeof mixSetupInputSchema>;

/**
 * Normalizes optional mix-setup fields into canonical `MixSetup` JSONB (§6.2).
 */
export function buildMixSetup(input: MixSetupInput | undefined | null): MixSetup {
  if (!input) return {};
  const parsed = mixSetupInputSchema.parse(input);
  const out: MixSetup = {};
  if (parsed.notes && parsed.notes.length > 0) out.notes = parsed.notes;
  if (parsed.entry_bar !== undefined) out.entry_bar = parsed.entry_bar;
  if (parsed.hpf_hz !== undefined) out.hpf_hz = parsed.hpf_hz;
  if (parsed.pitch_semitones !== undefined) out.pitch_semitones = parsed.pitch_semitones;
  if (parsed.target_bpm !== undefined) out.target_bpm = parsed.target_bpm;
  if (parsed.snap !== undefined) out.snap = parsed.snap;
  return out;
}

/**
 * Full 10-field ADR Rubric Zod schema (WFDJ-PRD.md §6.2).
 */
export const rubricSubmissionSchema = z
  .object({
    // 1. Hook strength (1-5)
    hook_strength: z.coerce.number().int().min(1).max(5),
    // 2. Dancefloor energy (1-5)
    dancefloor_energy: z.coerce.number().int().min(1).max(5),
    // 3. Brand / signature fit (1-5)
    brand_fit: z.coerce.number().int().min(1).max(5),
    // 4. Release-ready? (yes/no)
    release_ready: z.boolean(),
    // 5. Overall (1-5)
    overall: z.coerce.number().int().min(1).max(5),
    // 6. Why we picked this (text <= 1,000)
    why_picked: z.string().trim().max(1000).default(''),
    // 7. Best moments (lines `m:ss-m:ss label [note]`)
    best_moments_raw: z.string().default(''),
    // 8. Mix setup notes + structured optional fields
    mix_setup: mixSetupInputSchema.optional().default({}),
    // 9. Intended use
    reference_use: z.enum(['learn', 'cover_inspire', 'mix_fuel', 'skip_create']),
    // 10. Decision
    decision: z.enum(['accept', 'reject', 'abstain']),
    // Optional lane / genre selection
    primary_genre_id: z.string().uuid().optional().nullable(),
  })
  .superRefine((data, ctx) => {
    const parsed = parseMomentLines(data.best_moments_raw);
    if (!parsed.ok) {
      for (const err of parsed.errors) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['best_moments_raw'],
          message: err,
        });
      }
    }
  });

export type RubricSubmissionInput = z.input<typeof rubricSubmissionSchema>;
export type RubricSubmission = z.output<typeof rubricSubmissionSchema>;

export const ZERO_HIGHLIGHTS_NOTICE =
  'No highlights: this song is searchable as a reference but has no reusable assets';

// --- Pure Two-Partner State Resolution (§3.4) ---

export type NonAbstainDecision = 'accept' | 'reject' | null;

/**
 * Pure §3.4 two-partner song resolution table.
 *
 * | Latest curator | Latest collaborator | Result |
 * | accept         | any                 | scored |
 * | reject         | any                 | rejected (assets active=false) |
 * | none/abstain   | accept              | scored |
 * | none/abstain   | reject              | pending_curator |
 * | none/abstain   | none/abstain        | unchanged |
 */
export function resolveTwoPartnerSongStatus(
  latestCurator: NonAbstainDecision,
  latestCollaborator: NonAbstainDecision,
  currentStatus: ProgressionStatus,
): { nextStatus: ProgressionStatus; deactivateAssets: boolean; reactivateAssets: boolean } {
  if (latestCurator === 'accept') {
    return {
      nextStatus: 'scored',
      deactivateAssets: false,
      reactivateAssets: currentStatus === 'rejected',
    };
  }
  if (latestCurator === 'reject') {
    return {
      nextStatus: 'rejected',
      deactivateAssets: true,
      reactivateAssets: false,
    };
  }
  if (latestCollaborator === 'accept') {
    return {
      nextStatus: 'scored',
      deactivateAssets: false,
      reactivateAssets: currentStatus === 'rejected',
    };
  }
  if (latestCollaborator === 'reject') {
    return {
      nextStatus: 'pending_curator',
      deactivateAssets: false,
      reactivateAssets: false,
    };
  }
  return {
    nextStatus: currentStatus,
    deactivateAssets: false,
    reactivateAssets: false,
  };
}

/**
 * Pure §3.4 two-partner generation resolution table.
 * Collaborator accept approves ONLY when `allowCollabPublishApprove === true` (default false).
 */
export function resolveTwoPartnerGenerationStatus(
  latestCurator: NonAbstainDecision,
  latestCollaborator: NonAbstainDecision,
  currentStatus: GenerationStatus,
  allowCollabPublishApprove: boolean,
): GenerationStatus {
  if (latestCurator === 'accept') return 'approved';
  if (latestCurator === 'reject') return 'rejected';
  if (latestCollaborator === 'accept' && allowCollabPublishApprove) return 'approved';
  return currentStatus;
}

// --- Transactional DB Engine (`SELECT ... FOR UPDATE`) ---

export interface ApplyTwoPartnerGradeParams {
  targetType: 'song' | 'generation';
  targetId: string;
  actor: SlackHumanActor;
  submission: RubricSubmissionInput;
  rubricResponseId?: string | null;
  allowCollabPublishApprove?: boolean;
  slackChannelId?: string | null;
  slackMessageTs?: string | null;
}

export interface ApplyTwoPartnerGradeResult {
  feedbackEventId: string;
  targetType: 'song' | 'generation';
  targetId: string;
  previousStatus: ProgressionStatus | GenerationStatus;
  newStatus: ProgressionStatus | GenerationStatus;
  createdHighlightIds: string[];
  createdAssetIds: string[];
  enqueuedJobIds: string[];
  shouldPromptHydration: boolean;
  zeroHighlightsNotice: boolean;
  mediaExpiryAction: 'cleared' | 'set_14d' | 'unchanged';
}

interface SongLockRow {
  id: string;
  progression_status: ProgressionStatus;
  hydration_status: string;
  primary_genre_id: string | null;
}

interface GenerationLockRow {
  id: string;
  status: GenerationStatus;
  planning_session_id: string | null;
}

interface LatestDecisionRow {
  actor_type: 'curator' | 'collaborator';
  decision: 'accept' | 'reject';
}

/**
 * Applies a 10-field rubric grade inside the caller's Postgres transaction:
 * 1. Locks the target `songs` or `generations` row with `SELECT ... FOR UPDATE`.
 * 2. Inserts append-only `feedback_events` (and optional `rubric_grades`).
 * 3. For songs: inserts `song_highlights` & `library_assets` (`commercial_track='research_only'`),
 *    resolves §3.4 two-partner state (including curator reversals), and enqueues ONLY
 *    `embed_entity` jobs (`run_on='ttt-ci'`, text modality).
 * 4. For generations: resolves §3.4 state (blocking `approved -> rejected` if a `posts` row
 *    exists), and updates `media_objects.expires_at` (`NULL` on approved, `+14 days` on rejected).
 *
 * STRICT INVARIANT (B5): NEVER enqueues `gpu_start`, `deconstruct_track`, `music_make`,
 * or touches `gpu_sessions`.
 */
export async function applyTwoPartnerGrade(
  client: Queryable,
  params: ApplyTwoPartnerGradeParams,
): Promise<ApplyTwoPartnerGradeResult> {
  const parsed = rubricSubmissionSchema.parse(params.submission);
  const parsedMoments = parseMomentLines(parsed.best_moments_raw);
  if (!parsedMoments.ok) {
    throw new Error(`Invalid best moments: ${parsedMoments.errors.join('; ')}`);
  }
  const moments = parsedMoments.moments;
  const mixSetup = buildMixSetup(parsed.mix_setup);

  if (params.targetType === 'song') {
    // 1. Serialize concurrent Bryson/Grayson grades on this song row.
    const lockRes = await client.query<SongLockRow>(
      `SELECT id, progression_status, hydration_status, primary_genre_id
         FROM songs
        WHERE id = $1
          AND deleted_at IS NULL
        FOR UPDATE`,
      [params.targetId],
    );
    const songRow = lockRes.rows[0];
    if (!songRow) {
      throw new Error(`Song '${params.targetId}' not found`);
    }

    // 2. Insert append-only feedback_events row.
    const fbRes = await client.query<{ id: string }>(
      `INSERT INTO feedback_events (
         actor_type, actor_id, target_type, target_id, song_id,
         hook_strength, dancefloor_energy, brand_fit, release_ready, overall,
         decision, why_picked, reference_use, mix_setup, note, payload
       )
       VALUES ($1, $2, 'song', $3, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13, $14::jsonb)
       RETURNING id`,
      [
        params.actor.actorType,
        params.actor.actorId,
        params.targetId,
        parsed.hook_strength,
        parsed.dancefloor_energy,
        parsed.brand_fit,
        parsed.release_ready,
        parsed.overall,
        parsed.decision,
        parsed.why_picked || null,
        parsed.reference_use,
        JSON.stringify(mixSetup),
        parsed.why_picked || null,
        JSON.stringify({
          moments_count: moments.length,
          primary_genre_id: parsed.primary_genre_id ?? null,
        }),
      ],
    );
    const feedbackEventId = fbRes.rows[0]!.id;

    // Optional rubric_grades record tied to the Slack card's rubric_responses row.
    if (params.rubricResponseId) {
      await client.query(
        `INSERT INTO rubric_grades (
           rubric_response_id, feedback_event_id, slack_user_id, actor_type,
           hook_strength, dancefloor_energy, brand_fit, release_ready, overall,
           decision, note, raw
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb)`,
        [
          params.rubricResponseId,
          feedbackEventId,
          params.actor.actorId,
          params.actor.actorType,
          parsed.hook_strength,
          parsed.dancefloor_energy,
          parsed.brand_fit,
          parsed.release_ready,
          parsed.overall,
          parsed.decision,
          parsed.why_picked || null,
          JSON.stringify({
            reference_use: parsed.reference_use,
            mix_setup: mixSetup,
            moments,
          }),
        ],
      );
    }

    // 3. Insert additive song_highlights + library_assets (`commercial_track='research_only'` per B8).
    const createdHighlightIds: string[] = [];
    const createdAssetIds: string[] = [];
    for (const moment of moments) {
      const hlRes = await client.query<{ id: string }>(
        `INSERT INTO song_highlights (
           song_id, feedback_event_id, actor_type, actor_id,
           start_ms, end_ms, label, note
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         RETURNING id`,
        [
          params.targetId,
          feedbackEventId,
          params.actor.actorType,
          params.actor.actorId,
          moment.startMs,
          moment.endMs,
          moment.label,
          moment.note,
        ],
      );
      const highlightId = hlRes.rows[0]!.id;
      createdHighlightIds.push(highlightId);

      const assetKind: LibraryAssetKind = moment.label;
      const assetRes = await client.query<{ id: string }>(
        `INSERT INTO library_assets (
           song_id, song_highlight_id, feedback_event_id,
           kind, label, note, why_picked, start_ms, end_ms,
           mix_setup, commercial_track, audio_ready,
           actor_type, actor_id, active
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, 'research_only', false, $11, $12, true)
         RETURNING id`,
        [
          params.targetId,
          highlightId,
          feedbackEventId,
          assetKind,
          moment.label,
          moment.note,
          parsed.why_picked || null,
          moment.startMs,
          moment.endMs,
          JSON.stringify(mixSetup),
          params.actor.actorType,
          params.actor.actorId,
        ],
      );
      createdAssetIds.push(assetRes.rows[0]!.id);
    }

    // 4. Read latest non-abstain decision per partner and apply §3.4 rules.
    const latestRes = await client.query<LatestDecisionRow>(
      `SELECT DISTINCT ON (actor_type) actor_type, decision
         FROM feedback_events
        WHERE target_type = 'song'
          AND target_id = $1
          AND actor_type IN ('curator', 'collaborator')
          AND decision IN ('accept', 'reject')
        ORDER BY actor_type, created_at DESC`,
      [params.targetId],
    );

    let latestCurator: NonAbstainDecision = null;
    let latestCollaborator: NonAbstainDecision = null;
    for (const row of latestRes.rows) {
      if (row.actor_type === 'curator') latestCurator = row.decision;
      if (row.actor_type === 'collaborator') latestCollaborator = row.decision;
    }

    const resolution = resolveTwoPartnerSongStatus(
      latestCurator,
      latestCollaborator,
      songRow.progression_status,
    );

    const nextGenreId = parsed.primary_genre_id ?? songRow.primary_genre_id;

    if (
      resolution.nextStatus !== songRow.progression_status ||
      nextGenreId !== songRow.primary_genre_id
    ) {
      await client.query(
        `UPDATE songs
            SET progression_status = $2,
                primary_genre_id = $3,
                updated_at = now()
          WHERE id = $1`,
        [params.targetId, resolution.nextStatus, nextGenreId],
      );
    }

    if (resolution.deactivateAssets) {
      await client.query(
        `UPDATE library_assets
            SET active = false, updated_at = now()
          WHERE song_id = $1`,
        [params.targetId],
      );
    } else if (resolution.reactivateAssets) {
      await client.query(
        `UPDATE library_assets
            SET active = true, updated_at = now()
          WHERE song_id = $1`,
        [params.targetId],
      );
    }

    // 5. Enqueue ONLY text `embed_entity` jobs (run_on='ttt-ci') when song resolves to scored.
    //    B5 INVARIANT: ZERO GPU jobs and ZERO `gpu_sessions` rows.
    const enqueuedJobIds: string[] = [];
    if (resolution.nextStatus === 'scored') {
      const songEmbed = await enqueueJob(client, {
        jobType: 'embed_entity',
        payload: {
          source_table: 'songs',
          source_id: params.targetId,
          modality: 'text',
        },
        idempotencyKey: `embed:songs:${params.targetId}:text:${feedbackEventId}`,
        slackChannelId: params.slackChannelId ?? null,
        slackMessageTs: params.slackMessageTs ?? null,
        actorType: params.actor.actorType,
        actorId: params.actor.actorId,
      });
      enqueuedJobIds.push(songEmbed.job.id);

      const assetsToEmbed = new Set<string>(createdAssetIds);
      if (resolution.reactivateAssets) {
        const reactivatedRes = await client.query<{ id: string }>(
          `SELECT id FROM library_assets WHERE song_id = $1 AND active = true`,
          [params.targetId],
        );
        for (const r of reactivatedRes.rows) {
          assetsToEmbed.add(r.id);
        }
      }

      for (const assetId of assetsToEmbed) {
        const assetEmbed = await enqueueJob(client, {
          jobType: 'embed_entity',
          payload: {
            source_table: 'library_assets',
            source_id: assetId,
            modality: 'text',
          },
          idempotencyKey: `embed:library_assets:${assetId}:text:${feedbackEventId}`,
          slackChannelId: params.slackChannelId ?? null,
          slackMessageTs: params.slackMessageTs ?? null,
          actorType: params.actor.actorType,
          actorId: params.actor.actorId,
        });
        enqueuedJobIds.push(assetEmbed.job.id);
      }
    }

    await client.query(
      `INSERT INTO collab_events (actor_type, actor_id, event_type, channel, payload)
       VALUES ($1, $2, 'grade', $3, $4::jsonb)`,
      [
        params.actor.actorType,
        params.actor.actorId,
        params.slackChannelId ?? null,
        JSON.stringify({
          target_type: 'song',
          target_id: params.targetId,
          feedback_event_id: feedbackEventId,
          decision: parsed.decision,
          previous_status: songRow.progression_status,
          new_status: resolution.nextStatus,
        }),
      ],
    );

    const shouldPromptHydration =
      resolution.nextStatus === 'scored' &&
      (parsed.reference_use === 'cover_inspire' || parsed.reference_use === 'mix_fuel');

    const zeroHighlightsNotice = parsed.decision === 'accept' && moments.length === 0;

    return {
      feedbackEventId,
      targetType: 'song',
      targetId: params.targetId,
      previousStatus: songRow.progression_status,
      newStatus: resolution.nextStatus,
      createdHighlightIds,
      createdAssetIds,
      enqueuedJobIds,
      shouldPromptHydration,
      zeroHighlightsNotice,
      mediaExpiryAction: 'unchanged',
    };
  }

  // --- Generation grading path (§3.4, §5.8, §6.8) ---
  const lockRes = await client.query<GenerationLockRow>(
    `SELECT id, status, planning_session_id
       FROM generations
      WHERE id = $1
      FOR UPDATE`,
    [params.targetId],
  );
  const genRow = lockRes.rows[0];
  if (!genRow) {
    throw new Error(`Generation '${params.targetId}' not found`);
  }

  const fbRes = await client.query<{ id: string }>(
    `INSERT INTO feedback_events (
       actor_type, actor_id, target_type, target_id, generation_id,
       hook_strength, dancefloor_energy, brand_fit, release_ready, overall,
       decision, why_picked, reference_use, mix_setup, note, payload
     )
     VALUES ($1, $2, 'generation', $3, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13, $14::jsonb)
     RETURNING id`,
    [
      params.actor.actorType,
      params.actor.actorId,
      params.targetId,
      parsed.hook_strength,
      parsed.dancefloor_energy,
      parsed.brand_fit,
      parsed.release_ready,
      parsed.overall,
      parsed.decision,
      parsed.why_picked || null,
      parsed.reference_use,
      JSON.stringify(mixSetup),
      parsed.why_picked || null,
      JSON.stringify({}),
    ],
  );
  const feedbackEventId = fbRes.rows[0]!.id;

  const latestRes = await client.query<LatestDecisionRow>(
    `SELECT DISTINCT ON (actor_type) actor_type, decision
       FROM feedback_events
      WHERE target_type = 'generation'
        AND target_id = $1
        AND actor_type IN ('curator', 'collaborator')
        AND decision IN ('accept', 'reject')
      ORDER BY actor_type, created_at DESC, id DESC`,
    [params.targetId],
  );

  let latestCurator: NonAbstainDecision = null;
  let latestCollaborator: NonAbstainDecision = null;
  for (const row of latestRes.rows) {
    if (row.actor_type === 'curator') latestCurator = row.decision;
    if (row.actor_type === 'collaborator') latestCollaborator = row.decision;
  }

  const nextStatus = resolveTwoPartnerGenerationStatus(
    latestCurator,
    latestCollaborator,
    genRow.status,
    params.allowCollabPublishApprove ?? false,
  );

  // §5.8 guard: approved -> rejected curator reversal only allowed if no `posts` row exists.
  if (genRow.status === 'approved' && nextStatus === 'rejected') {
    const postCheck = await client.query<{ id: string }>(
      `SELECT id FROM posts WHERE generation_id = $1 AND deleted_at IS NULL LIMIT 1`,
      [params.targetId],
    );
    if (postCheck.rows.length > 0) {
      throw new Error(
        `Cannot reverse generation '${params.targetId}' from approved to rejected: a post already references it`,
      );
    }
  }

  // Match the plan used by post scoring, without attributing a shared-session
  // plan to the wrong generation. Legacy session-only plans require a unique
  // generation and a unique unlinked plan in that session.
  const planRes = await client.query<{ id: string }>(
    `SELECT dl.id FROM decision_log dl
      WHERE dl.decision_type = 'plan'
        AND (dl.generation_id = $1 OR (
          dl.generation_id IS NULL AND $2::uuid IS NOT NULL
          AND dl.planning_session_id = $2::uuid
          AND (SELECT count(*) FROM generations g WHERE g.planning_session_id = $2::uuid) = 1
          AND (SELECT count(*) FROM decision_log d WHERE d.decision_type = 'plan'
               AND d.generation_id IS NULL AND d.planning_session_id = $2::uuid) = 1
        ))
      ORDER BY (dl.generation_id = $1) DESC NULLS LAST, dl.created_at DESC, dl.id DESC
      LIMIT 1`,
    [params.targetId, genRow.planning_session_id ?? null],
  );
  if (planRes.rows[0]) {
    const grades = await client.query<{
      id: string; actor_type: 'curator' | 'collaborator'; actor_id: string;
      overall: number; decision: AcceptReject; created_at: Date;
    }>(
      `SELECT DISTINCT ON (actor_type, actor_id) id, actor_type, actor_id, overall, decision, created_at
         FROM feedback_events
        WHERE target_type = 'generation' AND target_id = $1
          AND actor_type IN ('curator', 'collaborator') AND overall IS NOT NULL
        ORDER BY actor_type, actor_id, created_at DESC, id DESC`,
      [params.targetId],
    );
    const reward = computeGradeReward(grades.rows.map((grade) => ({
      actorType: grade.actor_type, actorId: grade.actor_id, overall: Number(grade.overall),
      decision: grade.decision, createdAt: grade.created_at,
    })));
    if (reward) {
      const effectiveDecision = latestCurator ?? latestCollaborator;
      await upsertDecisionOutcome(client, {
        decisionLogId: planRes.rows[0].id, outcomeType: 'slack_grade',
        score: reward.rGrade, success: effectiveDecision ? effectiveDecision === 'accept' : reward.success,
        payload: { generation_id: params.targetId, feedback_event_ids: grades.rows.map((row) => row.id),
          actor_count: reward.actorCount, total_weight: reward.totalWeight },
      });
    }
  }

  let mediaExpiryAction: 'cleared' | 'set_14d' | 'unchanged' = 'unchanged';

  if (nextStatus !== genRow.status) {
    await client.query(
      `UPDATE generations
          SET status = $2, updated_at = now()
        WHERE id = $1`,
      [params.targetId, nextStatus],
    );
  }

  // §6.8 media lifecycle: approved clears expires_at; rejected sets 14-day expiry.
  if (nextStatus === 'approved') {
    await client.query(
      `UPDATE media_objects
          SET expires_at = NULL
        WHERE owner_table = 'generations'
          AND owner_id = $1
          AND deleted_at IS NULL`,
      [params.targetId],
    );
    mediaExpiryAction = 'cleared';
  } else if (nextStatus === 'rejected') {
    await client.query(
      `UPDATE media_objects
          SET expires_at = now() + interval '14 days'
        WHERE owner_table = 'generations'
          AND owner_id = $1
          AND deleted_at IS NULL`,
      [params.targetId],
    );
    mediaExpiryAction = 'set_14d';
  }

  await client.query(
    `INSERT INTO collab_events (actor_type, actor_id, event_type, channel, payload)
     VALUES ($1, $2, 'grade', $3, $4::jsonb)`,
    [
      params.actor.actorType,
      params.actor.actorId,
      params.slackChannelId ?? null,
      JSON.stringify({
        target_type: 'generation',
        target_id: params.targetId,
        feedback_event_id: feedbackEventId,
        decision: parsed.decision,
        previous_status: genRow.status,
        new_status: nextStatus,
      }),
    ],
  );

  return {
    feedbackEventId,
    targetType: 'generation',
    targetId: params.targetId,
    previousStatus: genRow.status,
    newStatus: nextStatus,
    createdHighlightIds: [],
    createdAssetIds: [],
    enqueuedJobIds: [],
    shouldPromptHydration: false,
    zeroHighlightsNotice: false,
    mediaExpiryAction,
  };
}

// --- Slack Block Kit Builders ---

export interface RubricCardSongInfo {
  songId: string;
  title: string | null;
  artist: string | null;
  sourceUrl: string | null;
  progressionStatus: ProgressionStatus;
  hydrationStatus: string;
  bpm?: number | null;
  camelot?: string | null;
  rubricResponseId?: string | null;
}

export function buildRubricCardBlocks(song: RubricCardSongInfo): Record<string, unknown>[] {
  const displayTitle = song.title?.trim() || 'Untitled track';
  const displayArtist = song.artist?.trim() || 'Unknown artist';
  const linkLine = song.sourceUrl ? `\n<${song.sourceUrl}|Open track link>` : '';
  const metaParts: string[] = [
    `Status: *${song.progressionStatus}*`,
    `Audio: *${song.hydrationStatus}*`,
  ];
  if (song.bpm) metaParts.push(`BPM: *${song.bpm}*`);
  if (song.camelot) metaParts.push(`Key: *${song.camelot}*`);

  const actionPayload = JSON.stringify({
    targetType: 'song',
    targetId: song.songId,
    rubricResponseId: song.rubricResponseId ?? null,
  });

  return [
    {
      type: 'header',
      text: {
        type: 'plain_text',
        text: `${displayArtist} — ${displayTitle}`.slice(0, 150),
        emoji: true,
      },
    },
    {
      type: 'section',
      text: {
        type: 'mrkdwn',
        text: `${metaParts.join(' · ')}${linkLine}`,
      },
    },
    {
      type: 'actions',
      block_id: `rubric_actions_${song.songId.slice(0, 8)}`,
      elements: [
        {
          type: 'button',
          action_id: 'rubric_open_grade',
          style: 'primary',
          text: { type: 'plain_text', text: 'Grade' },
          value: actionPayload,
        },
        {
          type: 'button',
          action_id: 'rubric_open_highlight',
          text: { type: 'plain_text', text: 'Add highlight' },
          value: actionPayload,
        },
        {
          type: 'button',
          action_id: 'song_set_key_open',
          text: { type: 'plain_text', text: 'Set key' },
          value: JSON.stringify({ songId: song.songId }),
        },
      ],
    },
  ];
}

function scoreOptions(): Record<string, unknown>[] {
  return [1, 2, 3, 4, 5].map((n) => ({
    text: { type: 'plain_text', text: `${n} / 5` },
    value: String(n),
  }));
}

export interface RubricModalMetadata {
  targetType: 'song' | 'generation';
  targetId: string;
  channelId: string | null;
  messageTs: string | null;
  rubricResponseId?: string | null;
}

export function buildRubricModalView(
  meta: RubricModalMetadata,
  genres: Array<{ id: string; name: string }> = [],
): Record<string, unknown> {
  const blocks: Record<string, unknown>[] = [
    {
      type: 'input',
      block_id: 'hook_strength',
      label: { type: 'plain_text', text: '1. Hook strength (1–5)' },
      element: {
        type: 'static_select',
        action_id: 'value',
        options: scoreOptions(),
      },
    },
    {
      type: 'input',
      block_id: 'dancefloor_energy',
      label: { type: 'plain_text', text: '2. Dancefloor energy (1–5)' },
      element: {
        type: 'static_select',
        action_id: 'value',
        options: scoreOptions(),
      },
    },
    {
      type: 'input',
      block_id: 'brand_fit',
      label: { type: 'plain_text', text: '3. Brand / signature fit (1–5)' },
      element: {
        type: 'static_select',
        action_id: 'value',
        options: scoreOptions(),
      },
    },
    {
      type: 'input',
      block_id: 'release_ready',
      label: { type: 'plain_text', text: '4. Release-ready?' },
      element: {
        type: 'static_select',
        action_id: 'value',
        options: [
          { text: { type: 'plain_text', text: 'Yes' }, value: 'true' },
          { text: { type: 'plain_text', text: 'No' }, value: 'false' },
        ],
      },
    },
    {
      type: 'input',
      block_id: 'overall',
      label: { type: 'plain_text', text: '5. Overall (1–5)' },
      element: {
        type: 'static_select',
        action_id: 'value',
        options: scoreOptions(),
      },
    },
    {
      type: 'input',
      block_id: 'why_picked',
      optional: true,
      label: { type: 'plain_text', text: '6. Why we picked this (≤ 1,000 chars)' },
      element: {
        type: 'plain_text_input',
        action_id: 'value',
        multiline: true,
        max_length: 1000,
      },
    },
    {
      type: 'input',
      block_id: 'best_moments_raw',
      optional: true,
      label: { type: 'plain_text', text: '7. Best moments (m:ss-m:ss label [note])' },
      hint: {
        type: 'plain_text',
        text: `One per line. Labels: ${MOMENT_LABELS.join(', ')}`,
      },
      element: {
        type: 'plain_text_input',
        action_id: 'value',
        multiline: true,
        placeholder: { type: 'plain_text', text: '0:45-1:15 drop heavy bass house drop' },
      },
    },
    {
      type: 'input',
      block_id: 'mix_setup_notes',
      optional: true,
      label: { type: 'plain_text', text: '8. Mix setup notes' },
      element: {
        type: 'plain_text_input',
        action_id: 'value',
        multiline: true,
        placeholder: {
          type: 'plain_text',
          text: 'enter bar 9, HPF 120 Hz, layer vocal over drop',
        },
      },
    },
    {
      type: 'input',
      block_id: 'mix_setup_params',
      optional: true,
      label: {
        type: 'plain_text',
        text: '8b. Optional mix params (entry_bar=9 hpf_hz=120 pitch=0 bpm=126)',
      },
      element: {
        type: 'plain_text_input',
        action_id: 'value',
        placeholder: { type: 'plain_text', text: 'entry_bar=9 hpf_hz=120 pitch=0 bpm=126' },
      },
    },
    {
      type: 'input',
      block_id: 'reference_use',
      label: { type: 'plain_text', text: '9. Intended use' },
      element: {
        type: 'static_select',
        action_id: 'value',
        options: [
          { text: { type: 'plain_text', text: 'mix_fuel (usable stems/slices)' }, value: 'mix_fuel' },
          {
            text: { type: 'plain_text', text: 'cover_inspire (hydration + cover/flip)' },
            value: 'cover_inspire',
          },
          { text: { type: 'plain_text', text: 'learn (metadata/reference only)' }, value: 'learn' },
          { text: { type: 'plain_text', text: 'skip_create (archive ref)' }, value: 'skip_create' },
        ],
      },
    },
    {
      type: 'input',
      block_id: 'decision',
      label: { type: 'plain_text', text: '10. Decision' },
      element: {
        type: 'static_select',
        action_id: 'value',
        options: [
          { text: { type: 'plain_text', text: 'Accept' }, value: 'accept' },
          { text: { type: 'plain_text', text: 'Reject' }, value: 'reject' },
          { text: { type: 'plain_text', text: 'Abstain' }, value: 'abstain' },
        ],
      },
    },
  ];

  if (meta.targetType === 'song' && genres.length > 0) {
    blocks.push({
      type: 'input',
      block_id: 'primary_genre_id',
      optional: true,
      label: { type: 'plain_text', text: 'Primary genre lane' },
      element: {
        type: 'static_select',
        action_id: 'value',
        options: genres.slice(0, 100).map((g) => ({
          text: { type: 'plain_text', text: g.name.slice(0, 75) },
          value: g.id,
        })),
      },
    });
  }

  return {
    type: 'modal',
    callback_id: 'rubric_grade_submit',
    private_metadata: JSON.stringify(meta),
    title: {
      type: 'plain_text',
      text: meta.targetType === 'song' ? 'Grade Track (ADR Rubric)' : 'Grade Generation',
    },
    submit: { type: 'plain_text', text: 'Submit Grade' },
    close: { type: 'plain_text', text: 'Cancel' },
    blocks,
  };
}

/**
 * Parses `key=value` optional mix params from modal field 8b.
 */
export function parseMixSetupParamsString(
  raw: string | undefined | null,
  notes?: string | null,
): MixSetupInput {
  const out: MixSetupInput = {};
  if (notes && notes.trim()) out.notes = notes.trim();
  if (!raw || !raw.trim()) return out;

  for (const token of raw.trim().split(/\s+/)) {
    const eq = token.indexOf('=');
    if (eq <= 0) continue;
    const k = token.slice(0, eq).toLowerCase();
    const v = token.slice(eq + 1).trim();
    if (!v) continue;
    if (k === 'entry_bar' || k === 'bar') out.entry_bar = Number(v);
    else if (k === 'hpf_hz' || k === 'hpf') out.hpf_hz = Number(v);
    else if (k === 'pitch' || k === 'pitch_semitones') out.pitch_semitones = Number(v);
    else if (k === 'bpm' || k === 'target_bpm') out.target_bpm = Number(v);
    else if (k === 'snap' && (v === 'downbeat' || v === 'beat')) out.snap = v;
  }
  return out;
}

export function buildHydrationPromptBlocks(songId: string): Record<string, unknown>[] {
  return [
    {
      type: 'section',
      text: {
        type: 'mrkdwn',
        text: 'Track accepted for creative use! Upload a purchased lossless file (WAV / AIFF / FLAC, ≤ 400 MB) via a 15-minute R2 upload link (or drop a small lossless file directly in this thread).',
      },
    },
    {
      type: 'actions',
      elements: [
        {
          type: 'button',
          action_id: 'hydration_get_upload_link',
          style: 'primary',
          text: { type: 'plain_text', text: 'Get lossless upload link' },
          value: JSON.stringify({ songId }),
        },
      ],
    },
  ];
}

export function buildMasterSourcePromptBlocks(songId: string): Record<string, unknown>[] {
  return [
    {
      type: 'section',
      text: {
        type: 'mrkdwn',
        text: 'Lossless master stored in R2 and queued for `deconstruct_track` on the next GPU session. Where did this master come from?',
      },
    },
    {
      type: 'actions',
      elements: [
        {
          type: 'static_select',
          action_id: 'hydration_select_master_source',
          placeholder: { type: 'plain_text', text: 'Select master source' },
          options: [
            { text: { type: 'plain_text', text: 'Beatport' }, value: JSON.stringify({ songId, source: 'beatport' }) },
            { text: { type: 'plain_text', text: 'Bandcamp' }, value: JSON.stringify({ songId, source: 'bandcamp' }) },
            { text: { type: 'plain_text', text: 'DJ Pool' }, value: JSON.stringify({ songId, source: 'dj_pool' }) },
            { text: { type: 'plain_text', text: 'Own Recording' }, value: JSON.stringify({ songId, source: 'own_recording' }) },
            { text: { type: 'plain_text', text: 'Other' }, value: JSON.stringify({ songId, source: 'other' }) },
          ],
        },
      ],
    },
  ];
}

export function buildAddHighlightModalView(meta: {
  songId: string;
  channelId: string | null;
  messageTs: string | null;
}): Record<string, unknown> {
  return {
    type: 'modal',
    callback_id: 'rubric_highlight_submit',
    private_metadata: JSON.stringify(meta),
    title: { type: 'plain_text', text: 'Add Highlight' },
    submit: { type: 'plain_text', text: 'Add' },
    close: { type: 'plain_text', text: 'Cancel' },
    blocks: [
      {
        type: 'input',
        block_id: 'best_moments_raw',
        label: { type: 'plain_text', text: 'Moments (m:ss-m:ss label [note])' },
        hint: {
          type: 'plain_text',
          text: `One per line. Labels: ${MOMENT_LABELS.join(', ')}`,
        },
        element: {
          type: 'plain_text_input',
          action_id: 'value',
          multiline: true,
        },
      },
      {
        type: 'input',
        block_id: 'mix_setup_notes',
        optional: true,
        label: { type: 'plain_text', text: 'Mix setup notes' },
        element: {
          type: 'plain_text_input',
          action_id: 'value',
          multiline: true,
        },
      },
    ],
  };
}
