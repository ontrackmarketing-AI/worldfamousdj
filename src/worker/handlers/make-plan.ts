/**
 * `make_plan` interactive job handler (WFDJ-PRD.md v2.1 §6.6, §7.2, §7.3, §8.3, §11.3).
 *
 * Executes all 9 planning steps on `ttt-ci` (no GPU touched until Step 9):
 *   1. Deterministic guards (nightly drain, live GPU budget cap, brief length,
 *      MAKE_MAX_PENDING=3, soft.rightsholder_denylist).
 *   2. Resolve gear (--gear 2, --owned, or --sound-edit -> Gear 2; else Gear 1) &
 *      handle `resume_planning_session_id` after curator override button presses.
 *   3. Hybrid RAG Assets + Knowledge retrieval + `--song` / `--asset` pinning.
 *   4. Sequential J1 rerank -> J2 answerability (< 3 assets or p(yes) < 0.50 ->
 *      `blocked_unanswerable`; Jev outage -> `awaiting_confirm` with curator override).
 *   5. Owned-element selection (MIDI+patch_spec key-flexible vs stem-only key+tempo
 *      via `src/shared/theory.ts`; only `live_on_tiktok` auto-selected).
 *   6. Experiment assignment (J4 fit -> outage `'none'`, deterministic SHA-256
 *      `EXPLORE_RATE` coin flip, fewest-assignments arm with next-4-bytes tie-break).
 *   7. Lane template (`BassHouse_126`, `Dubstep_140`, `TechHouse_126`, `OpenFormat_Mashup`),
 *      per-lane `soft.lufs_club_social`, genre reference URI.
 *   8. Mint short-lived R2 presigned GET (inputs) & PUT (outputs) URLs; write
 *      `planning_sessions`, `experiment_assignments`, `jobs` (`music_make`),
 *      `generations` (`queued`), `decision_log`, and `lesson_applications`.
 *   9. Call `ensureGpuSession`; cancel newly inserted `music_make` + `generations`
 *      on non-retryable budget/drain refusal (no `MAKE_MAX_PENDING` leak); leave
 *      `pending` with retry guidance on transient stock-out.
 */

import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import {
  checkPitchShift,
  checkTempoRatio,
  enqueueJob,
  formatMediaUri,
  getNightlyDrainStatus,
  isInNightlyDrainWindow,
  parseCamelot,
  resolveCompatibleCamelots,
  sha256Uint32Fraction,
  withTransaction,
  type ActorIdentity,
  type CommercialTrack,
  type LibraryAssetKind,
  type Logger,
  type MediaStore,
  type MixSetup,
  type OfficialSoundStatus,
  type Queryable,
  type ScaleName,
  type WorkerConfig,
} from '../../shared/index.js';
import {
  LANE_TO_GENRE_SLUG,
  retrieveAssets,
  retrieveKnowledge,
  type AssetSourceTable,
  type RetrievedGenreCard,
  type RetrievedLesson,
  type TargetLane,
} from '../../rag/retrieve.js';
import {
  GEMINI_QUERY_TASK_PREFIX,
  type GeminiClient,
} from '../clients/gemini.js';
import {
  checkAnswerabilityJ2,
  pickExperimentFitJ4,
  rerankAssetsJ1,
  type ActiveExperimentCandidate,
  type J1Candidate,
  type JevClient,
} from '../clients/jev.js';
import type { RunPodClient, TailscaleAuthKeyMinter } from '../clients/runpod.js';
import {
  computeLiveGpuSpend,
  ensureGpuSession,
  type EnsureGpuSessionDeps,
  type EnsureGpuSessionResult,
  type GpuOriginCommand,
} from '../gpu-session.js';
import type { JobContext, JobHandler } from '../registry.js';

export const MAX_BRIEF_LENGTH = 500;
export const MIN_ELIGIBLE_ASSETS = 3;
export const PRESIGN_TTL_SEC = 3_600;

export const DEFAULT_PLAYBOOK_CODES = [
  'reaper.safety',
  'reaper.mashup_drop',
  'reaper.render_loudness',
] as const;

export type TemplateRppName =
  | 'BassHouse_126.rpp'
  | 'Dubstep_140.rpp'
  | 'TechHouse_126.rpp'
  | 'OpenFormat_Mashup.rpp';

export type MakeWorkflow = 'gear1_clip' | 'gear2_original' | 'sound_edit';

const LANE_TO_TEMPLATE: Readonly<Record<TargetLane, TemplateRppName>> = {
  L1: 'BassHouse_126.rpp',
  L2: 'Dubstep_140.rpp',
  L3: 'Dubstep_140.rpp',
  L4: 'TechHouse_126.rpp',
  other: 'OpenFormat_Mashup.rpp',
};

const DEFAULT_LANE_LUFS: Readonly<Record<string, { target: number; tol: number }>> = {
  BassHouse_126: { target: -7.5, tol: 1.0 },
  Dubstep_140: { target: -6.5, tol: 1.0 },
  TechHouse_126: { target: -8.8, tol: 1.0 },
  OpenFormat_Mashup: { target: -8.0, tol: 1.0 },
};

const VALID_TEMPLATES = new Set<TemplateRppName>([
  'BassHouse_126.rpp',
  'Dubstep_140.rpp',
  'TechHouse_126.rpp',
  'OpenFormat_Mashup.rpp',
]);

const VALID_SCALES = new Set<ScaleName>([
  'natural_minor',
  'phrygian',
  'harmonic_minor',
  'dorian',
  'minor_pentatonic',
  'major',
]);

// ---------------------------------------------------------------------------
// Strict Make Plan Contract Types (matching `contracts/make-plan.schema.json`)
// ---------------------------------------------------------------------------

export interface ContractMakePlanAsset {
  library_asset_id: string;
  song_id: string | null;
  role: 'borrowed' | 'owned' | 'sample' | 'synth';
  kind: LibraryAssetKind;
  storage_uri: string;
  download_url: string | null;
  inst_storage_uri: string | null;
  inst_download_url: string | null;
  sha256: string | null;
  bpm: number | null;
  camelot: string | null;
  bars: number | null;
  planned_pitch_semitones: number;
  planned_tempo_ratio: '1:1' | '2:1' | '1:2' | '3:2' | '2:3' | '4:3' | '3:4' | null;
  chop_required: boolean;
  commercial_track: CommercialTrack;
  mix_setup: MixSetup;
}

export interface ContractMakePlanOwned {
  owned_element_id: string;
  owned_element_version_id: string;
  stem_uri: string | null;
  stem_download_url: string | null;
  stem_sha256?: string | null;
  midi_uri: string | null;
  midi_download_url: string | null;
  patch_spec: Record<string, unknown> | null;
  official_sound_id: string | null;
  official_sound_status: OfficialSoundStatus | null;
}

export interface ContractMakePlan {
  planning_session_id: string;
  generation_id: string;
  gear: 1 | 2;
  workflow: MakeWorkflow;
  brief: string;
  target: {
    lane: TargetLane | null;
    genre_slug: string | null;
    bpm: number;
    camelot: string;
    scale: ScaleName;
    bars: number;
    template_rpp: TemplateRppName;
    reference_uri: string | null;
    reference_download_url: string | null;
    lufs_club_target: number;
    lufs_club_tolerance: number;
  };
  assets: ContractMakePlanAsset[];
  owned: ContractMakePlanOwned | null;
  lessons: Array<{
    lesson_id: string;
    statement: string;
    status: 'probation' | 'proven';
  }>;
  playbook_codes: string[];
  experiment: {
    experiment_id: string;
    variant_id: string;
    plan_patch: Record<string, unknown>;
  } | null;
  rules: {
    soft: {
      owned_solo_window_bars: number;
      owned_solo_window_min_sec: number;
      max_stretch_pct: number;
      max_pitch_semitones: number;
      lufs_club_social: number;
      lufs_club_tolerance: number;
    };
  };
  budgets: {
    turns: number;
    tool_calls: number;
    renders: number;
    wall_sec: number;
  };
  upload_urls: Record<string, string>;
  output_artifacts?: Record<string, { uri: string; verify_url: string }>;
}

// ---------------------------------------------------------------------------
// Config, Deps & Result Types
// ---------------------------------------------------------------------------

export type MakePlanConfig = Pick<
  WorkerConfig,
  | 'SLACK_USER_BRYSON'
  | 'DATABASE_URL_MUSIC'
  | 'R2_BUCKET_MEDIA'
  | 'RUNPOD_TEMPLATE_ID'
  | 'RUNPOD_NETWORK_VOLUME_ID'
  | 'RUNPOD_DATACENTER_ID'
  | 'RUNPOD_REGISTRY_AUTH_ID'
  | 'RUNPOD_GPU_TYPE'
  | 'RUNPOD_GPU_FALLBACKS'
  | 'RUNPOD_FALLBACK_HOURLY_RATES_USD'
  | 'RUNPOD_HOURLY_RATE_USD'
  | 'RUNPOD_IDLE_MINUTES'
  | 'RUNPOD_HARD_CAP_MINUTES'
  | 'RUNPOD_STOCK_RETRY_MAX'
  | 'RUNPOD_STOCK_BACKOFF_SEC'
  | 'RUNPOD_POD_PREFIX'
  | 'NIGHTLY_STOP_LOCAL_TIME'
  | 'NIGHTLY_DRAIN_MINUTES'
  | 'BUDGET_DAILY_USD'
  | 'BUDGET_MONTHLY_USD'
  | 'TZ'
  | 'RAG_AUDIO_LEG'
  | 'RAG_K'
  | 'RAG_KEEP'
  | 'RAG_EF_SEARCH'
  | 'JEV_MIN_RELEVANCE'
  | 'JEV_ANSWERABLE_MIN'
  | 'JEV_RERANK_CANDIDATES'
  | 'EXPLORE_RATE'
  | 'MAKE_MAX_PENDING'
>;

export interface SlackCardUpdateArgs {
  channelId: string;
  messageTs?: string | null;
  text: string;
  blocks?: Record<string, unknown>[];
}

export type UpdateMakeCardFn = (args: SlackCardUpdateArgs) => Promise<void>;

export type EnsureGpuSessionFn = (
  deps: EnsureGpuSessionDeps,
  actor: ActorIdentity,
  originCommand: GpuOriginCommand,
) => Promise<EnsureGpuSessionResult>;

export interface MakePlanHandlerDeps {
  pool: Queryable;
  cfg: MakePlanConfig;
  logger: Logger;
  gemini: GeminiClient;
  jev: JevClient;
  mediaStore: MediaStore;
  runpod: RunPodClient;
  tailscale: TailscaleAuthKeyMinter;
  updateCard?: UpdateMakeCardFn;
  ensureGpuSessionFn?: EnsureGpuSessionFn;
  now?: () => Date;
  generateUuid?: () => string;
}

export interface ParsedMakePlanPayload {
  brief: string;
  requestedGear: 1 | 2 | null;
  soundEdit: boolean;
  ownedId: string | null;
  pinnedSongIds: string[];
  pinnedAssetIds: string[];
  resumePlanningSessionId: string | null;
  overrideKind: 'low_answerability' | 'unanswerable' | 'jev_degraded' | null;
  overriddenBy: string | null;
  slackChannelId: string | null;
  slackMessageTs: string | null;
}

export interface HydratedAssetCandidate extends J1Candidate {
  sourceTable: AssetSourceTable;
  id: string;
  songId: string | null;
  artist: string | null;
  label: string;
  kind: LibraryAssetKind;
  storageUri: string;
  instStorageUri: string | null;
  sha256: string | null;
  bpm: number | null;
  camelot: string | null;
  bars: number | null;
  commercialTrack: CommercialTrack;
  mixSetup: MixSetup;
  pinned: boolean;
  rrf: number;
}

export interface OwnedElementCandidate {
  ownedElementId: string;
  ownedElementVersionId: string;
  name: string;
  kind: string;
  bpm: number | null;
  camelot: string | null;
  stemUri: string | null;
  midiUri: string | null;
  patchSpec: Record<string, unknown> | null;
  commercialTrack: CommercialTrack;
  originalityAttestedBy: string | null;
  officialSoundId: string | null;
  officialSoundStatus: OfficialSoundStatus | null;
}

export interface SoftRulesSnapshot {
  ownedSoloWindowBars: number;
  ownedSoloWindowMinSec: number;
  maxStretchPct: number;
  maxPitchSemitones: number;
  lufsByTemplate: Record<string, { target: number; tol: number }>;
  denylistArtists: string[];
  denylistLabels: string[];
}

interface SavedPlanningSessionContext {
  brief: string;
  gear: 1 | 2;
  workflow: MakeWorkflow;
  soundEdit: boolean;
  ownedId: string | null;
  targetLane: TargetLane;
  targetGenreSlug: string;
  explicitBpm: number | null;
  explicitCamelot: string | null;
  explicitBars: number | null;
  keptAssets: HydratedAssetCandidate[];
  lessons: RetrievedLesson[];
  playbookCodes: string[];
  genreCard: RetrievedGenreCard | null;
  jevDegraded: boolean;
  answerableProb: number | null;
}

export interface MakePlanResult {
  ok: boolean;
  status:
    | 'guard_blocked'
    | 'blocked_unanswerable'
    | 'awaiting_confirm'
    | 'planned'
    | 'queued_awaiting_gpu'
    | 'cancelled';
  guard?: string;
  reason?: string;
  planning_session_id?: string;
  generation_id?: string;
  music_make_job_id?: string;
  gpu_session_id?: string | null;
  answerable_prob?: number | null;
  jev_degraded?: boolean;
  owned_notice?: string | null;
  plan?: ContractMakePlan;
  [key: string]: unknown;
}

// ---------------------------------------------------------------------------
// Parsing & Target Inference Helpers
// ---------------------------------------------------------------------------

function asStringArray(val: unknown): string[] {
  if (!Array.isArray(val)) return [];
  return val.filter((v): v is string => typeof v === 'string' && v.trim().length > 0);
}

/**
 * Normalizes both `src/bot/commands.ts` (`owned_id`, `song_ids`, `asset_ids`)
 * and `contracts/job-payloads.schema.json` (`owned_element_id`, `pinned_song_ids`, `pinned_asset_ids`).
 */
export function parseMakePlanPayload(
  payload: Record<string, unknown>,
  jobSlackChannelId: string | null,
  jobSlackMessageTs: string | null,
): ParsedMakePlanPayload {
  const brief = typeof payload.brief === 'string' ? payload.brief.trim() : '';
  const requestedGear =
    payload.gear === 1 || payload.gear === 2 ? payload.gear : null;
  const soundEdit = Boolean(payload.sound_edit);
  const ownedRaw = payload.owned_id ?? payload.owned_element_id;
  const ownedId =
    typeof ownedRaw === 'string' && ownedRaw.trim().length > 0 ? ownedRaw.trim() : null;
  const pinnedSongIds = [
    ...new Set([
      ...asStringArray(payload.song_ids),
      ...asStringArray(payload.pinned_song_ids),
    ]),
  ];
  const pinnedAssetIds = [
    ...new Set([
      ...asStringArray(payload.asset_ids),
      ...asStringArray(payload.pinned_asset_ids),
    ]),
  ];
  const resumeRaw = payload.resume_planning_session_id;
  const resumePlanningSessionId =
    typeof resumeRaw === 'string' && resumeRaw.trim().length > 0 ? resumeRaw.trim() : null;

  const overrideRaw = payload.override_kind;
  const overrideKind =
    overrideRaw === 'low_answerability' ||
    overrideRaw === 'unanswerable' ||
    overrideRaw === 'jev_degraded'
      ? overrideRaw
      : null;

  const overriddenBy =
    typeof payload.overridden_by === 'string' && payload.overridden_by.trim().length > 0
      ? payload.overridden_by.trim()
      : null;

  const slackChannelId =
    typeof payload.slack_channel_id === 'string'
      ? payload.slack_channel_id
      : jobSlackChannelId;
  const slackMessageTs =
    typeof payload.slack_message_ts === 'string'
      ? payload.slack_message_ts
      : jobSlackMessageTs;

  return {
    brief,
    requestedGear,
    soundEdit,
    ownedId,
    pinnedSongIds,
    pinnedAssetIds,
    resumePlanningSessionId,
    overrideKind,
    overriddenBy,
    slackChannelId,
    slackMessageTs,
  };
}

export interface InferredBriefTarget {
  lane: TargetLane;
  genreSlug: string;
  explicitBpm: number | null;
  explicitCamelot: string | null;
  explicitBars: number | null;
}

/**
 * Deterministically infers lane (L1–L4 / other), explicit BPM, explicit Camelot key,
 * and bar length from brief text.
 */
export function inferTargetFromBrief(brief: string): InferredBriefTarget {
  const lower = brief.toLowerCase();

  let lane: TargetLane = 'other';
  const hasDubstep = /\b(dubstep|riddim|tearout|brostep|half[\s-]?time|140|150)\b/.test(lower);
  const hasBassHouse = /\b(bass\s*house|wobble\s*house|uk\s*bass|night\s*bass)\b/.test(lower);
  const hasTechHouse = /\b(tech\s*house|rolling\s*house)\b/.test(lower);
  const hasCountry = /\b(country|nashville|acoustic\s*twang|morgan\s*wallen|luke\s*combs)\b/.test(lower);
  const hasPop = /\b(pop|top\s*40|diva|anthem|mainstream\s*vocal)\b/.test(lower);
  const hasRap = /\b(rap|hip[\s-]?hop|trap|mc|bars|flow|808\s*rap)\b/.test(lower);

  if (hasTechHouse || (hasCountry && !hasDubstep && !hasBassHouse)) {
    lane = 'L4';
  } else if (hasBassHouse) {
    lane = 'L1';
  } else if (hasDubstep) {
    lane = hasPop && !hasRap ? 'L3' : 'L2';
  } else if (hasRap) {
    lane = 'L1';
  } else if (hasPop) {
    lane = 'L3';
  }

  const bpmMatch = /\b(1?\d{2}|200)\s*bpm\b/i.exec(brief);
  const explicitBpm = bpmMatch
    ? Math.min(200, Math.max(60, Number(bpmMatch[1])))
    : null;

  const camMatch = /\b(1[0-2]|[1-9])([AB])\b/.exec(brief);
  let explicitCamelot: string | null = null;
  if (camMatch) {
    try {
      explicitCamelot = parseCamelot(`${camMatch[1]}${camMatch[2]}`).code;
    } catch {
      explicitCamelot = null;
    }
  }

  const barsMatch = /\b(\d{1,3})\s*bars?\b/i.exec(brief);
  const explicitBars = barsMatch
    ? Math.min(256, Math.max(4, Number(barsMatch[1])))
    : null;

  return {
    lane,
    genreSlug: LANE_TO_GENRE_SLUG[lane],
    explicitBpm,
    explicitCamelot,
    explicitBars,
  };
}

// ---------------------------------------------------------------------------
// Slack Override Card Builders
// ---------------------------------------------------------------------------

export function buildMakeOverrideCardBlocks(params: {
  planningSessionId: string;
  kind: 'unanswerable' | 'jev_degraded';
  message: string;
  candidates: readonly HydratedAssetCandidate[];
  answerableProb?: number | null;
}): Record<string, unknown>[] {
  const topLines = params.candidates
    .slice(0, 5)
    .map(
      (c, i) =>
        `${i + 1}. \`${c.kind}\` *${c.label}* (${c.bpm ?? '?'} BPM · ${c.camelot ?? 'unpitched'})`,
    )
    .join('\n');

  const probLine =
    params.answerableProb !== undefined && params.answerableProb !== null
      ? `\n*Answerability p(yes):* ${(params.answerableProb * 100).toFixed(1)}%`
      : '';

  const overrideActionId =
    params.kind === 'unanswerable'
      ? 'make_override_answerability'
      : 'make_override_jev_degraded';
  const overrideButtonLabel =
    params.kind === 'unanswerable'
      ? 'Make anyway'
      : 'Run with unranked retrieval';

  return [
    {
      type: 'section',
      text: {
        type: 'mrkdwn',
        text:
          `:warning: *Make Plan Paused* (\`${params.planningSessionId.slice(0, 8)}\`)\n` +
          `${params.message}${probLine}` +
          (topLines ? `\n\n*Top candidates:*\n${topLines}` : ''),
      },
    },
    {
      type: 'actions',
      block_id: `make_override_${params.planningSessionId}`,
      elements: [
        {
          type: 'button',
          action_id: overrideActionId,
          style: 'primary',
          text: { type: 'plain_text', text: overrideButtonLabel },
          value: JSON.stringify({ planningSessionId: params.planningSessionId }),
        },
        {
          type: 'button',
          action_id: 'make_cancel_plan',
          style: 'danger',
          text: { type: 'plain_text', text: 'Cancel' },
          value: JSON.stringify({ planningSessionId: params.planningSessionId }),
        },
      ],
    },
  ];
}

// ---------------------------------------------------------------------------
// DB Helpers: Soft Rules, Assets, Owned Elements, Experiments
// ---------------------------------------------------------------------------

async function loadSoftRules(client: Queryable): Promise<SoftRulesSnapshot> {
  const res = await client.query<{ code: string; payload: Record<string, unknown> | null }>(
    `SELECT code, payload
       FROM rules
      WHERE kind = 'soft'
        AND active = true
        AND deleted_at IS NULL
        AND code IN (
          'soft.owned_solo_window',
          'soft.max_stretch_pct',
          'soft.pitch_shift_semitones',
          'soft.lufs_club_social',
          'soft.rightsholder_denylist'
        )`,
  );

  const byCode = new Map<string, Record<string, unknown>>();
  for (const row of res.rows) {
    if (row.payload && typeof row.payload === 'object') {
      byCode.set(row.code, row.payload);
    }
  }

  const solo = byCode.get('soft.owned_solo_window') ?? {};
  const stretch = byCode.get('soft.max_stretch_pct') ?? {};
  const pitch = byCode.get('soft.pitch_shift_semitones') ?? {};
  const lufsRaw = byCode.get('soft.lufs_club_social') ?? {};
  const deny = byCode.get('soft.rightsholder_denylist') ?? {};

  const lufsByTemplate: Record<string, { target: number; tol: number }> = {
    ...DEFAULT_LANE_LUFS,
  };
  for (const [k, v] of Object.entries(lufsRaw)) {
    if (v && typeof v === 'object') {
      const obj = v as { target?: unknown; tol?: unknown };
      const target = Number(obj.target);
      const tol = Number(obj.tol);
      if (Number.isFinite(target)) {
        lufsByTemplate[k] = {
          target,
          tol: Number.isFinite(tol) && tol > 0 ? tol : 1.0,
        };
      }
    }
  }

  return {
    ownedSoloWindowBars: Math.max(1, Math.min(8, Number(solo.bars ?? 2) || 2)),
    ownedSoloWindowMinSec: Math.max(1.0, Number(solo.min_sec ?? 3.0) || 3.0),
    maxStretchPct: Math.max(1, Math.min(15, Number(stretch.max_stretch_pct ?? 12) || 12)),
    maxPitchSemitones: Math.max(0, Math.min(3, Math.floor(Number(pitch.max ?? 2)))),
    lufsByTemplate,
    denylistArtists: asStringArray(deny.artists).map((s) => s.toLowerCase()),
    denylistLabels: asStringArray(deny.labels).map((s) => s.toLowerCase()),
  };
}

function matchesDenylist(
  text: string | null | undefined,
  denylist: readonly string[],
): string | null {
  if (!text || denylist.length === 0) return null;
  const lower = text.toLowerCase();
  for (const entry of denylist) {
    if (entry && lower.includes(entry)) {
      return entry;
    }
  }
  return null;
}

async function hydrateRetrievedCandidates(
  client: Queryable,
  hits: readonly { sourceTable: AssetSourceTable; id: string; rrf: number }[],
): Promise<HydratedAssetCandidate[]> {
  const laIds = hits.filter((h) => h.sourceTable === 'library_assets').map((h) => h.id);
  const oevIds = hits
    .filter((h) => h.sourceTable === 'owned_element_versions')
    .map((h) => h.id);

  const byKey = new Map<string, HydratedAssetCandidate>();

  if (laIds.length > 0) {
    const res = await client.query<{
      id: string;
      song_id: string | null;
      artist: string | null;
      kind: LibraryAssetKind;
      label: string;
      note: string | null;
      why_picked: string | null;
      storage_uri: string | null;
      inst_storage_uri: string | null;
      bpm: number | string | null;
      camelot: string | null;
      bars: number | null;
      commercial_track: CommercialTrack;
      mix_setup: MixSetup | null;
      sha256: string | null;
    }>(
      `SELECT la.id, la.song_id, s.artist, la.kind, la.label, la.note, la.why_picked,
              la.storage_uri, la.inst_storage_uri, la.bpm, la.camelot, la.bars,
              la.commercial_track, la.mix_setup, mo.sha256
         FROM library_assets la
         LEFT JOIN songs s ON s.id = la.song_id
         JOIN media_objects mo ON mo.uri = la.storage_uri AND mo.deleted_at IS NULL AND mo.bytes > 0
        WHERE la.id = ANY($1::uuid[]) AND la.active AND la.audio_ready AND s.deleted_at IS NULL
          AND (s.id IS NULL OR (s.progression_status IN ('in_library','created_from')
            AND COALESCE((s.metadata->>'do_not_use')::boolean, false) = false))
          AND (mo.expires_at IS NULL OR mo.expires_at > now())`,
      [laIds],
    );
    for (const r of res.rows) {
      if (!r.storage_uri) continue;
      const text = [
        `${r.kind}: ${r.label}`,
        r.bpm ? `${r.bpm} BPM` : '',
        r.camelot ?? '',
        r.bars ? `${r.bars} bars` : '',
        r.note ?? '',
        r.why_picked ?? '',
      ]
        .filter(Boolean)
        .join(' · ');
      byKey.set(`library_assets:${r.id}`, {
        sourceTable: 'library_assets',
        id: r.id,
        songId: r.song_id ?? null,
        artist: r.artist ?? null,
        label: r.label,
        kind: r.kind,
        storageUri: r.storage_uri,
        instStorageUri: r.inst_storage_uri ?? null,
        sha256: r.sha256 ?? null,
        bpm: r.bpm !== null ? Number(r.bpm) : null,
        camelot: r.camelot ?? null,
        bars: r.bars !== null ? Number(r.bars) : null,
        commercialTrack: r.commercial_track,
        mixSetup: r.mix_setup ?? {},
        pinned: false,
        rrf: 0,
        text,
      });
    }
  }

  if (oevIds.length > 0) {
    const res = await client.query<{
      id: string;
      name: string;
      kind: string;
      notes: string | null;
      stem_uri: string | null;
      midi_uri: string | null;
      bpm: number | string | null;
      camelot: string | null;
      commercial_track: CommercialTrack;
      sha256: string | null;
    }>(
      `SELECT oev.id, oe.name, oe.kind, oev.notes, oev.stem_uri, oev.midi_uri,
              oe.bpm, oe.camelot, oev.commercial_track, mo.sha256
         FROM owned_element_versions oev
         JOIN owned_elements oe ON oe.id = oev.owned_element_id
         JOIN media_objects mo ON mo.uri = oev.stem_uri AND mo.deleted_at IS NULL AND mo.bytes > 0
        WHERE oev.id = ANY($1::uuid[]) AND oe.deleted_at IS NULL
          AND oev.originality_attested_at IS NOT NULL AND oev.originality_attested_by IS NOT NULL
          AND oev.commercial_track = 'commercial_clear'
          AND (mo.expires_at IS NULL OR mo.expires_at > now())`,
      [oevIds],
    );
    for (const r of res.rows) {
      const storageUri = r.stem_uri ?? r.midi_uri;
      if (!storageUri) continue;
      const text = [
        `owned ${r.kind}: ${r.name}`,
        r.bpm ? `${r.bpm} BPM` : '',
        r.camelot ?? '',
        r.midi_uri ? 'MIDI re-renderable' : 'stem',
        r.notes ?? '',
      ]
        .filter(Boolean)
        .join(' · ');
      byKey.set(`owned_element_versions:${r.id}`, {
        sourceTable: 'owned_element_versions',
        id: r.id,
        songId: null,
        artist: null,
        label: r.name,
        kind: 'owned_element',
        storageUri,
        instStorageUri: null,
        sha256: r.sha256 ?? null,
        bpm: r.bpm !== null ? Number(r.bpm) : null,
        camelot: r.camelot ?? null,
        bars: null,
        commercialTrack: r.commercial_track,
        mixSetup: {},
        pinned: false,
        rrf: 0,
        text,
      });
    }
  }

  const ordered: HydratedAssetCandidate[] = [];
  for (const hit of hits) {
    const item = byKey.get(`${hit.sourceTable}:${hit.id}`);
    if (item) {
      ordered.push({ ...item, rrf: hit.rrf });
    }
  }
  return ordered;
}

async function loadAndVerifyPinnedAssets(
  client: Queryable,
  pinnedSongIds: readonly string[],
  pinnedAssetIds: readonly string[],
  gear: 1 | 2,
  softRules: SoftRulesSnapshot,
): Promise<{ ok: true; assets: HydratedAssetCandidate[] } | { ok: false; error: string }> {
  const pinned: HydratedAssetCandidate[] = [];
  const seen = new Set<string>();

  if (pinnedSongIds.length > 0) {
    const songRes = await client.query<{
      id: string;
      artist: string | null;
      progression_status: string;
      hydration_status: string;
      deleted_at: Date | null;
      metadata: Record<string, unknown> | null;
    }>(
      `SELECT id, artist, progression_status, hydration_status, deleted_at, metadata
         FROM songs
        WHERE id = ANY($1::uuid[])`,
      [pinnedSongIds],
    );
    const byId = new Map(songRes.rows.map((r) => [r.id, r]));

    for (const songId of pinnedSongIds) {
      const song = byId.get(songId);
      if (!song || song.deleted_at) {
        return { ok: false, error: `Pinned song '${songId}' was not found or is deleted.` };
      }
      if (
        song.progression_status !== 'in_library' &&
        song.progression_status !== 'created_from'
      ) {
        return {
          ok: false,
          error: `Pinned song '${songId}' is not eligible (status='${song.progression_status}'). Grade and index it first.`,
        };
      }
      if (song.metadata?.do_not_use === true) {
        return { ok: false, error: `Pinned song '${songId}' is flagged do_not_use.` };
      }
      if (gear === 1) {
        const deniedArtist = matchesDenylist(song.artist, softRules.denylistArtists);
        const labelStr =
          typeof song.metadata?.label === 'string' ? song.metadata.label : null;
        const deniedLabel = matchesDenylist(labelStr, softRules.denylistLabels);
        if (deniedArtist || deniedLabel) {
          return {
            ok: false,
            error: `Pinned song '${songId}' matches rightsholder denylist ('${deniedArtist ?? deniedLabel}').`,
          };
        }
      }
    }

    const assetRes = await client.query<{
      id: string;
      song_id: string;
      artist: string | null;
      kind: LibraryAssetKind;
      label: string;
      note: string | null;
      why_picked: string | null;
      storage_uri: string | null;
      inst_storage_uri: string | null;
      bpm: number | string | null;
      camelot: string | null;
      bars: number | null;
      commercial_track: CommercialTrack;
      mix_setup: MixSetup | null;
      audio_ready: boolean;
      sha256: string | null;
    }>(
      `SELECT la.id, la.song_id, s.artist, la.kind, la.label, la.note, la.why_picked,
              la.storage_uri, la.inst_storage_uri, la.bpm, la.camelot, la.bars,
              la.commercial_track, la.mix_setup, la.audio_ready, mo.sha256
         FROM library_assets la
         JOIN songs s ON s.id = la.song_id
         LEFT JOIN media_objects mo ON mo.uri = la.storage_uri AND mo.deleted_at IS NULL
        WHERE la.song_id = ANY($1::uuid[])
          AND la.active = true`,
      [pinnedSongIds],
    );

    const eligiblePerSong = new Set<string>();
    for (const r of assetRes.rows) {
      if (!r.audio_ready || !r.storage_uri) continue;
      if (gear === 2 && r.commercial_track !== 'commercial_clear') continue;
      eligiblePerSong.add(r.song_id);
      if (seen.has(r.id)) continue;
      seen.add(r.id);
      pinned.push({
        sourceTable: 'library_assets',
        id: r.id,
        songId: r.song_id,
        artist: r.artist ?? null,
        label: r.label,
        kind: r.kind,
        storageUri: r.storage_uri,
        instStorageUri: r.inst_storage_uri ?? null,
        sha256: r.sha256 ?? null,
        bpm: r.bpm !== null ? Number(r.bpm) : null,
        camelot: r.camelot ?? null,
        bars: r.bars !== null ? Number(r.bars) : null,
        commercialTrack: r.commercial_track,
        mixSetup: r.mix_setup ?? {},
        pinned: true,
        rrf: 1,
        text: `${r.kind}: ${r.label} ${r.bpm ?? ''} BPM ${r.camelot ?? ''} ${r.note ?? ''}`.trim(),
      });
    }

    for (const songId of pinnedSongIds) {
      if (!eligiblePerSong.has(songId)) {
        return {
          ok: false,
          error:
            gear === 2
              ? `Pinned song '${songId}' has no hydrated commercial_clear assets for Gear 2.`
              : `Pinned song '${songId}' has no hydrated audio_ready assets. Hydrate and deconstruct it first.`,
        };
      }
    }
  }

  if (pinnedAssetIds.length > 0) {
    const res = await client.query<{
      id: string;
      song_id: string | null;
      artist: string | null;
      kind: LibraryAssetKind;
      label: string;
      note: string | null;
      why_picked: string | null;
      storage_uri: string | null;
      inst_storage_uri: string | null;
      bpm: number | string | null;
      camelot: string | null;
      bars: number | null;
      commercial_track: CommercialTrack;
      mix_setup: MixSetup | null;
      active: boolean;
      audio_ready: boolean;
      progression_status: string | null;
      song_deleted_at: Date | null;
      song_metadata: Record<string, unknown> | null;
      sha256: string | null;
    }>(
      `SELECT la.id, la.song_id, s.artist, la.kind, la.label, la.note, la.why_picked,
              la.storage_uri, la.inst_storage_uri, la.bpm, la.camelot, la.bars,
              la.commercial_track, la.mix_setup, la.active, la.audio_ready,
              s.progression_status, s.deleted_at AS song_deleted_at,
              s.metadata AS song_metadata, mo.sha256
         FROM library_assets la
         LEFT JOIN songs s ON s.id = la.song_id
         LEFT JOIN media_objects mo ON mo.uri = la.storage_uri AND mo.deleted_at IS NULL
        WHERE la.id = ANY($1::uuid[])`,
      [pinnedAssetIds],
    );
    const byId = new Map(res.rows.map((r) => [r.id, r]));

    for (const assetId of pinnedAssetIds) {
      const r = byId.get(assetId);
      if (!r || !r.active) {
        return { ok: false, error: `Pinned asset '${assetId}' was not found or is inactive.` };
      }
      if (!r.audio_ready || !r.storage_uri) {
        return {
          ok: false,
          error: `Pinned asset '${assetId}' is not hydrated (audio_ready=false). Deconstruct its song first.`,
        };
      }
      if (
        r.song_id &&
        (r.song_deleted_at ||
          r.song_metadata?.do_not_use === true ||
          (r.progression_status !== 'in_library' && r.progression_status !== 'created_from'))
      ) {
        return {
          ok: false,
          error: `Pinned asset '${assetId}' belongs to an ineligible song (status='${r.progression_status ?? 'unknown'}').`,
        };
      }
      if (gear === 2 && r.commercial_track !== 'commercial_clear') {
        return {
          ok: false,
          error: `Pinned asset '${assetId}' is '${r.commercial_track}', which is forbidden in Gear 2 (commercial_clear only).`,
        };
      }
      if (gear === 1) {
        const deniedArtist = matchesDenylist(r.artist, softRules.denylistArtists);
        if (deniedArtist) {
          return {
            ok: false,
            error: `Pinned asset '${assetId}' matches rightsholder denylist ('${deniedArtist}').`,
          };
        }
      }

      if (!seen.has(r.id)) {
        seen.add(r.id);
        pinned.push({
          sourceTable: 'library_assets',
          id: r.id,
          songId: r.song_id ?? null,
          artist: r.artist ?? null,
          label: r.label,
          kind: r.kind,
          storageUri: r.storage_uri,
          instStorageUri: r.inst_storage_uri ?? null,
          sha256: r.sha256 ?? null,
          bpm: r.bpm !== null ? Number(r.bpm) : null,
          camelot: r.camelot ?? null,
          bars: r.bars !== null ? Number(r.bars) : null,
          commercialTrack: r.commercial_track,
          mixSetup: r.mix_setup ?? {},
          pinned: true,
          rrf: 1,
          text: `${r.kind}: ${r.label} ${r.bpm ?? ''} BPM ${r.camelot ?? ''} ${r.note ?? ''}`.trim(),
        });
      }
    }
  }

  return { ok: true, assets: pinned };
}

/**
 * Step 5: Evaluates owned-element compatibility against `(targetBpm, targetCamelot)`.
 * - MIDI + `patch_spec`: re-renderable in ANY target key; only tempo-checked if BPM is set.
 * - Stem-only: requires BOTH key compatibility (`checkPitchShift` role='owned', ±1 st) AND tempo compatibility.
 * - Auto-selection only considers elements whose `official_sounds.status = 'live_on_tiktok'`.
 */
export function selectCompatibleOwnedElement(
  candidates: readonly OwnedElementCandidate[],
  targetBpm: number,
  targetCamelot: string,
  maxStretchPct: number,
  allowNonLiveExplicit = false,
): { selected: OwnedElementCandidate | null; isMidiRerenderable: boolean; reason: string } {
  for (const cand of candidates) {
    // hard.owned_element_originality
    if (cand.commercialTrack !== 'commercial_clear' || !cand.originalityAttestedBy) {
      continue;
    }
    if (!allowNonLiveExplicit && cand.officialSoundStatus !== 'live_on_tiktok') {
      continue;
    }

    const hasMidiAndPatch =
      Boolean(cand.midiUri) &&
      cand.patchSpec !== null &&
      typeof cand.patchSpec === 'object' &&
      Object.keys(cand.patchSpec).length > 0;

    // Tempo compatibility check (when element has a defined BPM)
    if (cand.bpm !== null && cand.bpm > 0) {
      const tempoCheck = checkTempoRatio(targetBpm, cand.bpm, { maxStretchPct });
      if (!tempoCheck.ok) {
        continue;
      }
    }

    if (hasMidiAndPatch) {
      // Re-renderable from MIDI in ANY target key (§6.6 step 5)!
      return {
        selected: cand,
        isMidiRerenderable: true,
        reason: `Selected MIDI-rerenderable owned element '${cand.name}' (key-flexible for ${targetCamelot})`,
      };
    }

    // Stem-only: MUST pass both key (±1 st for owned) and tempo checks.
    if (!cand.camelot) {
      continue;
    }
    try {
      const pitchCheck = checkPitchShift(cand.camelot, targetCamelot, { role: 'owned' });
      if (!pitchCheck.ok) {
        continue;
      }
    } catch {
      continue;
    }

    return {
      selected: cand,
      isMidiRerenderable: false,
      reason: `Selected stem-only owned element '${cand.name}' (key ${cand.camelot} compatible with ${targetCamelot})`,
    };
  }

  return {
    selected: null,
    isMidiRerenderable: false,
    reason: 'No live owned sound fits. This clip will not feed Gear 2.',
  };
}

async function resolveOwnedElementForPlan(
  client: Queryable,
  params: {
    gear: 1 | 2;
    explicitOwnedId: string | null;
    targetBpm: number;
    targetCamelot: string;
    maxStretchPct: number;
  },
): Promise<{
  owned: OwnedElementCandidate | null;
  notice: string | null;
  heldClipWarning: boolean;
}> {
  if (params.explicitOwnedId) {
    const res = await client.query<{
      owned_element_id: string;
      owned_element_version_id: string;
      name: string;
      kind: string;
      bpm: number | string | null;
      camelot: string | null;
      stem_uri: string | null;
      midi_uri: string | null;
      patch_spec: Record<string, unknown> | null;
      commercial_track: CommercialTrack;
      originality_attested_by: string | null;
      official_sound_id: string | null;
      official_sound_status: OfficialSoundStatus | null;
    }>(
      `SELECT oe.id AS owned_element_id,
              oev.id AS owned_element_version_id,
              oe.name, oe.kind, oe.bpm, oe.camelot,
              oev.stem_uri, oev.midi_uri, oev.patch_spec,
              oev.commercial_track, oev.originality_attested_by,
              os.id AS official_sound_id, os.status AS official_sound_status
         FROM owned_element_versions oev
         JOIN owned_elements oe ON oe.id = oev.owned_element_id
         LEFT JOIN official_sounds os
           ON os.owned_element_version_id = oev.id
          AND os.deleted_at IS NULL
        WHERE (oev.id = $1::uuid OR oe.id = $1::uuid)
          AND oe.deleted_at IS NULL
        ORDER BY oev.version DESC
        LIMIT 1`,
      [params.explicitOwnedId],
    );

    const row = res.rows[0];
    if (!row) {
      return {
        owned: null,
        notice: `Requested --owned '${params.explicitOwnedId}' not found.`,
        heldClipWarning: false,
      };
    }

    const cand: OwnedElementCandidate = {
      ownedElementId: row.owned_element_id,
      ownedElementVersionId: row.owned_element_version_id,
      name: row.name,
      kind: row.kind,
      bpm: row.bpm !== null ? Number(row.bpm) : null,
      camelot: row.camelot ?? null,
      stemUri: row.stem_uri ?? null,
      midiUri: row.midi_uri ?? null,
      patchSpec: row.patch_spec ?? null,
      commercialTrack: row.commercial_track,
      originalityAttestedBy: row.originality_attested_by ?? null,
      officialSoundId: row.official_sound_id ?? null,
      officialSoundStatus: row.official_sound_status ?? null,
    };

    const pick = selectCompatibleOwnedElement(
      [cand],
      params.targetBpm,
      params.targetCamelot,
      params.maxStretchPct,
      true,
    );
    if (!pick.selected) {
      return {
        owned: null,
        notice: `Requested --owned '${row.name}' failed originality or key/tempo compatibility.`,
        heldClipWarning: false,
      };
    }

    const held = pick.selected.officialSoundStatus !== 'live_on_tiktok';
    return {
      owned: pick.selected,
      notice: held
        ? `Owned element '${row.name}' is not live_on_tiktok (status=${pick.selected.officialSoundStatus ?? 'none'}); clip will be held at Publish Gate.`
        : null,
      heldClipWarning: held,
    };
  }

  if (params.gear !== 1) {
    return { owned: null, notice: null, heldClipWarning: false };
  }

  // Gear 1 auto-selection: ONLY live_on_tiktok + commercial_clear + attested
  const res = await client.query<{
    owned_element_id: string;
    owned_element_version_id: string;
    name: string;
    kind: string;
    bpm: number | string | null;
    camelot: string | null;
    stem_uri: string | null;
    midi_uri: string | null;
    patch_spec: Record<string, unknown> | null;
    commercial_track: CommercialTrack;
    originality_attested_by: string | null;
    official_sound_id: string;
    official_sound_status: OfficialSoundStatus;
  }>(
    `SELECT oe.id AS owned_element_id,
            oev.id AS owned_element_version_id,
            oe.name, oe.kind, oe.bpm, oe.camelot,
            oev.stem_uri, oev.midi_uri, oev.patch_spec,
            oev.commercial_track, oev.originality_attested_by,
            os.id AS official_sound_id, os.status AS official_sound_status
       FROM owned_element_versions oev
       JOIN owned_elements oe ON oe.id = oev.owned_element_id
       JOIN official_sounds os ON os.owned_element_version_id = oev.id
      WHERE oe.deleted_at IS NULL
        AND os.deleted_at IS NULL
        AND os.status = 'live_on_tiktok'
        AND oev.commercial_track = 'commercial_clear'
        AND oev.originality_attested_by IS NOT NULL
      ORDER BY oev.midi_uri IS NOT NULL DESC, os.live_confirmed_at DESC NULLS LAST, oev.version DESC
      LIMIT 25`,
  );

  const candidates: OwnedElementCandidate[] = res.rows.map((r) => ({
    ownedElementId: r.owned_element_id,
    ownedElementVersionId: r.owned_element_version_id,
    name: r.name,
    kind: r.kind,
    bpm: r.bpm !== null ? Number(r.bpm) : null,
    camelot: r.camelot ?? null,
    stemUri: r.stem_uri ?? null,
    midiUri: r.midi_uri ?? null,
    patchSpec: r.patch_spec ?? null,
    commercialTrack: r.commercial_track,
    originalityAttestedBy: r.originality_attested_by ?? null,
    officialSoundId: r.official_sound_id,
    officialSoundStatus: r.official_sound_status,
  }));

  const pick = selectCompatibleOwnedElement(
    candidates,
    params.targetBpm,
    params.targetCamelot,
    params.maxStretchPct,
    false,
  );

  return {
    owned: pick.selected,
    notice: pick.selected ? null : 'No live owned sound fits. This clip will not feed Gear 2.',
    heldClipWarning: false,
  };
}

// ---------------------------------------------------------------------------
// Step 6: Experiment Assignment (§11.3)
// ---------------------------------------------------------------------------

export interface AssignedExperimentResult {
  isExploration: boolean;
  experimentId: string | null;
  variantId: string | null;
  planPatch: Record<string, unknown> | null;
  jevDegraded: boolean;
  u: number;
}

export async function assignExperimentForPlan(
  client: Queryable,
  jev: JevClient,
  params: {
    planningSessionId: string;
    jobId: string;
    brief: string;
    genreId: string | null;
    exploreRate: number;
    actor: ActorIdentity;
  },
): Promise<AssignedExperimentResult> {
  const expRes = await client.query<{
    id: string;
    code: string;
    title: string;
    hypothesis: string | null;
    metadata: Record<string, unknown> | null;
  }>(
    `SELECT id, code, title, hypothesis, metadata
       FROM experiments
      WHERE status = 'active'
        AND deleted_at IS NULL
        AND (scope_genre_id IS NULL OR scope_genre_id = $1::uuid)
      ORDER BY created_at ASC
      LIMIT 3`,
    [params.genreId],
  );

  const u = sha256Uint32Fraction(params.planningSessionId, 0);

  if (expRes.rows.length === 0) {
    return {
      isExploration: false,
      experimentId: null,
      variantId: null,
      planPatch: null,
      jevDegraded: false,
      u,
    };
  }

  const activeCandidates: ActiveExperimentCandidate[] = expRes.rows.map((r) => ({
    id: r.id,
    code: r.code,
    title: r.title,
    hypothesis: r.hypothesis ?? null,
  }));

  const j4 = await pickExperimentFitJ4(jev, params.brief, activeCandidates, {
    db: client,
    planningSessionId: params.planningSessionId,
    jobId: params.jobId,
    actorType: params.actor.actorType,
    actorId: params.actor.actorId,
  });

  if (!j4.experiment || u >= params.exploreRate) {
    return {
      isExploration: false,
      experimentId: null,
      variantId: null,
      planPatch: null,
      jevDegraded: j4.jevDegraded,
      u,
    };
  }

  // Pick variant with fewest assignments; break ties using next 4 bytes of SHA-256 (§11.3).
  const varRes = await client.query<{
    id: string;
    code: string;
    plan_patch: Record<string, unknown> | null;
    assigned_count: number | string;
  }>(
    `SELECT ev.id, ev.code, ev.plan_patch,
            COUNT(ea.id)::int AS assigned_count
       FROM experiment_variants ev
       LEFT JOIN experiment_assignments ea ON ea.variant_id = ev.id
      WHERE ev.experiment_id = $1
      GROUP BY ev.id, ev.code, ev.plan_patch
      ORDER BY assigned_count ASC, ev.code ASC`,
    [j4.experiment.id],
  );

  if (varRes.rows.length === 0) {
    return {
      isExploration: false,
      experimentId: null,
      variantId: null,
      planPatch: null,
      jevDegraded: j4.jevDegraded,
      u,
    };
  }

  const minCount = Number(varRes.rows[0]!.assigned_count) || 0;
  const tied = varRes.rows.filter((r) => (Number(r.assigned_count) || 0) === minCount);
  const tieFrac = sha256Uint32Fraction(params.planningSessionId, 4);
  const chosenVariant = tied[Math.min(tied.length - 1, Math.floor(tieFrac * tied.length))]!;

  return {
    isExploration: true,
    experimentId: j4.experiment.id,
    variantId: chosenVariant.id,
    planPatch: chosenVariant.plan_patch ?? {},
    jevDegraded: j4.jevDegraded,
    u,
  };
}

// ---------------------------------------------------------------------------
// Step 8: Presigned R2 URL Minting (strictly outside DB TX)
// ---------------------------------------------------------------------------

async function safePresignGet(
  mediaStore: MediaStore,
  uri: string | null | undefined,
): Promise<string | null> {
  if (!uri || !uri.startsWith('r2://')) return null;
  return mediaStore.presignGet(uri, { expiresInSec: PRESIGN_TTL_SEC });
}

export async function mintPlanPresignedUrls(
  mediaStore: MediaStore,
  bucketMedia: string,
  generationId: string,
  gear: 1 | 2,
  workflow: MakeWorkflow,
  assets: readonly ContractMakePlanAsset[],
  owned: ContractMakePlanOwned | null,
  referenceUri: string | null,
): Promise<{
  assets: ContractMakePlanAsset[];
  owned: ContractMakePlanOwned | null;
  referenceDownloadUrl: string | null;
  uploadUrls: Record<string, string>;
  outputArtifacts: Record<string, { uri: string; verify_url: string }>;
}> {
  const signedAssets: ContractMakePlanAsset[] = [];
  for (const asset of assets) {
    const download_url = await safePresignGet(mediaStore, asset.storage_uri);
    const inst_download_url = await safePresignGet(mediaStore, asset.inst_storage_uri);
    signedAssets.push({
      ...asset,
      download_url,
      inst_download_url,
    });
  }

  let signedOwned: ContractMakePlanOwned | null = null;
  if (owned) {
    signedOwned = {
      ...owned,
      stem_download_url: await safePresignGet(mediaStore, owned.stem_uri),
      midi_download_url: await safePresignGet(mediaStore, owned.midi_uri),
    };
  }

  const referenceDownloadUrl = await safePresignGet(mediaStore, referenceUri);

  const outputFiles: Array<{ key: string; filename: string; contentType: string }> = [
    { key: 'project.rpp', filename: 'project.rpp', contentType: 'text/plain' },
    { key: 'premaster.wav', filename: 'premaster.wav', contentType: 'audio/wav' },
    { key: 'club.wav', filename: 'club.wav', contentType: 'audio/wav' },
    { key: 'stream.wav', filename: 'stream.wav', contentType: 'audio/wav' },
    { key: 'qa.json', filename: 'qa.json', contentType: 'application/json' },
    { key: 'critic.json', filename: 'critic.json', contentType: 'application/json' },
  ];
  if (gear === 2 || workflow === 'sound_edit') {
    outputFiles.push({ key: 'stems.zip', filename: 'stems.zip', contentType: 'application/zip' });
  }

  const uploadUrls: Record<string, string> = {};
  const outputArtifacts: Record<string, { uri: string; verify_url: string }> = {};
  for (const out of outputFiles) {
    const uri = formatMediaUri(bucketMedia, `media/generations/${generationId}/${out.filename}`);
    uploadUrls[out.key] = await mediaStore.presignPut(uri, {
      expiresInSec: PRESIGN_TTL_SEC,
      contentType: out.contentType,
    });
    outputArtifacts[out.key] = {
      uri,
      verify_url: await mediaStore.presignGet(uri, { expiresInSec: PRESIGN_TTL_SEC }),
    };
  }

  return {
    assets: signedAssets,
    owned: signedOwned,
    referenceDownloadUrl,
    uploadUrls,
    outputArtifacts,
  };
}

// ---------------------------------------------------------------------------
// Core `runMakePlan` Execution (Steps 1–9)
// ---------------------------------------------------------------------------

function isPool(client: Queryable): client is pg.Pool {
  return typeof (client as Partial<pg.Pool>).connect === 'function';
}

async function runInTxIfPool<T>(
  pool: Queryable,
  fn: (client: Queryable) => Promise<T>,
): Promise<T> {
  if (isPool(pool)) {
    return withTransaction(pool, (client) => fn(client));
  }
  return fn(pool);
}

/** Atomically claim one paused state and record its author; the same job may retry. */
export async function claimPlanningResume(pool: Queryable, params: {
  sessionId: string; jobId: string; actorId: string; kind: 'low_answerability' | 'jev_degraded';
  previousStatus: 'blocked_unanswerable' | 'awaiting_confirm'; jevDegraded: boolean;
}): Promise<boolean> {
  return runInTxIfPool(pool, async client => {
    const claimed = await client.query<{id: string}>(`UPDATE planning_sessions
      SET status = 'resuming', job_id = $3,
          context = jsonb_set(context, '{_resume_override}', to_jsonb($4::text), true)
      WHERE id = $1 AND status = $2 RETURNING id`,
      [params.sessionId, params.previousStatus, params.jobId, params.kind]);
    if (!claimed.rows[0]) {
      const retry = await client.query<{id: string}>(`SELECT id FROM planning_sessions
        WHERE id = $1 AND status = 'resuming' AND job_id = $2 AND context->>'_resume_override' = $3`,
        [params.sessionId, params.jobId, params.kind]);
      return Boolean(retry.rows[0]);
    }
    await client.query(`INSERT INTO decision_log
      (planning_session_id, job_id, decision_type, summary, payload, actor_type, actor_id, jev_degraded)
      VALUES ($1, $2, 'plan', $3, $4::jsonb, 'curator', $5, $6)`,
      [params.sessionId, params.jobId, `Curator override (${params.kind}) resuming make_plan from ${params.previousStatus}`,
        JSON.stringify({override_kind: params.kind, overridden_by: params.actorId, previous_status: params.previousStatus}),
        params.actorId, params.jevDegraded]);
    return true;
  });
}

/** Transition and subsequent generation writes must share one DB transaction. */
export async function transitionPlanningResume(client: Queryable, values: unknown[]): Promise<boolean> {
  const result = await client.query<{id: string}>(`UPDATE planning_sessions
    SET status = 'planned', plan = $2::jsonb, is_exploration = $3, experiment_id = $4,
        variant_id = $5, retrieved_asset_ids = $6::uuid[], retrieved_lesson_ids = $7::uuid[],
        answerable_prob = $8, jev_degraded = $9
    WHERE id = $1 AND status = 'resuming' AND job_id = $10 RETURNING id`, values);
  return Boolean(result.rows[0]);
}

export async function runMakePlan(
  ctx: JobContext,
  deps: MakePlanHandlerDeps,
): Promise<MakePlanResult> {
  const nowFn = deps.now ?? (() => new Date());
  const genUuid = deps.generateUuid ?? (() => randomUUID());
  const ensureGpu = deps.ensureGpuSessionFn ?? ensureGpuSession;
  const now = nowFn();

  const parsed = parseMakePlanPayload(
    ctx.job.payload,
    ctx.job.slack_channel_id,
    ctx.job.slack_message_ts,
  );
  const actor: ActorIdentity = {
    actorType: ctx.job.actor_type,
    actorId: ctx.job.actor_id,
  };

  const notifyCard = async (
    text: string,
    blocks?: Record<string, unknown>[],
  ): Promise<void> => {
    if (!deps.updateCard || !parsed.slackChannelId) return;
    await deps
      .updateCard({
        channelId: parsed.slackChannelId,
        messageTs: parsed.slackMessageTs,
        text,
        blocks,
      })
      .catch((err) => {
        deps.logger.warn('make_plan_card_update_failed', { err });
      });
  };

  // =========================================================================
  // STEP 1: Deterministic guards (before ANY Gemini or Jev model call)
  // =========================================================================
  await ctx.progress('step1_guards');

  // 1a. Nightly drain window
  const drain = getNightlyDrainStatus(
    now,
    deps.cfg.NIGHTLY_STOP_LOCAL_TIME,
    deps.cfg.TZ,
    deps.cfg.NIGHTLY_DRAIN_MINUTES,
  );
  if (isInNightlyDrainWindow(now, drain.boundaryUtc, deps.cfg.NIGHTLY_DRAIN_MINUTES)) {
    const msg = `Nightly stop in ${drain.minutesRemaining} minutes. Try after ${deps.cfg.NIGHTLY_STOP_LOCAL_TIME}.`;
    await notifyCard(`:octagonal_sign: ${msg}`);
    return { ok: false, status: 'guard_blocked', guard: 'nightly_drain', reason: msg };
  }

  // 1b. Live GPU budget cap
  const spend = await computeLiveGpuSpend(deps.pool, now, {
    tz: deps.cfg.TZ,
    dailyCapUsd: deps.cfg.BUDGET_DAILY_USD,
    monthlyCapUsd: deps.cfg.BUDGET_MONTHLY_USD,
  });
  if (spend.dailyExceeded || spend.monthlyExceeded) {
    const guard = spend.dailyExceeded ? 'budget_cap_daily' : 'budget_cap_monthly';
    const msg = spend.dailyExceeded
      ? `Daily GPU budget cap reached ($${spend.dailyTotalUsd.toFixed(2)} / $${spend.effectiveDailyCapUsd.toFixed(2)}). Use /budget override to extend.`
      : `Monthly GPU budget cap reached ($${spend.monthlyTotalUsd.toFixed(2)} / $${spend.effectiveMonthlyCapUsd.toFixed(2)}). Use /budget override to extend.`;
    await deps.pool.query(
      `INSERT INTO decision_log (job_id, decision_type, summary, payload, actor_type, actor_id, jev_degraded)
       VALUES ($1, 'budget_gate', $2, $3::jsonb, $4, $5, false)`,
      [
        ctx.job.id,
        msg,
        JSON.stringify({ guard, dailyTotalUsd: spend.dailyTotalUsd, monthlyTotalUsd: spend.monthlyTotalUsd }),
        actor.actorType,
        actor.actorId,
      ],
    );
    await notifyCard(`:money_with_wings: ${msg}`);
    return { ok: false, status: 'guard_blocked', guard, reason: msg };
  }

  // 1c. Brief length check (fresh runs)
  if (!parsed.resumePlanningSessionId) {
    if (parsed.brief.length > MAX_BRIEF_LENGTH) {
      const msg = `Brief is ${parsed.brief.length} chars (max ${MAX_BRIEF_LENGTH}). Please shorten it.`;
      await notifyCard(`:warning: ${msg}`);
      return { ok: false, status: 'guard_blocked', guard: 'brief_too_long', reason: msg };
    }
    if (
      !parsed.brief &&
      !parsed.ownedId &&
      parsed.pinnedSongIds.length === 0 &&
      parsed.pinnedAssetIds.length === 0
    ) {
      const msg = 'Brief is empty and no --song / --asset / --owned flags were provided.';
      await notifyCard(`:warning: ${msg}`);
      return { ok: false, status: 'guard_blocked', guard: 'brief_empty', reason: msg };
    }
  }

  // 1d. MAKE_MAX_PENDING (default 3)
  const pendingRes = await deps.pool.query<{ cnt: number | string }>(
    `SELECT COUNT(*)::int AS cnt
       FROM jobs
      WHERE job_type = 'music_make'
        AND status IN ('pending', 'claimed', 'running')`,
  );
  const pendingCount = Number(pendingRes.rows[0]?.cnt ?? 0);
  if (pendingCount >= deps.cfg.MAKE_MAX_PENDING) {
    const msg = `Queue full: ${pendingCount} unfinished makes already active (max MAKE_MAX_PENDING=${deps.cfg.MAKE_MAX_PENDING}).`;
    await notifyCard(`:hourglass: ${msg}`);
    return { ok: false, status: 'guard_blocked', guard: 'make_max_pending', reason: msg };
  }

  // 1e. Load soft rules (includes `soft.rightsholder_denylist`)
  const softRules = await loadSoftRules(deps.pool);

  // =========================================================================
  // STEP 2: Resolve gear OR resume existing planning session
  // =========================================================================
  await ctx.progress('step2_resolve_gear');

  let planningSessionId: string;
  let sessionExistsInDb = false;
  let brief: string;
  let gear: 1 | 2;
  let workflow: MakeWorkflow;
  let ownedId: string | null;
  let targetLane: TargetLane;
  let targetGenreSlug: string;
  let explicitBpm: number | null;
  let explicitCamelot: string | null;
  let explicitBars: number | null;
  let keptAssets: HydratedAssetCandidate[] = [];
  let lessons: RetrievedLesson[] = [];
  let playbookCodes: string[] = [];
  let genreCard: RetrievedGenreCard | null = null;
  let jevDegraded = false;
  let answerableProb: number | null = null;

  if (parsed.resumePlanningSessionId) {
    if (actor.actorType !== 'curator' || actor.actorId !== deps.cfg.SLACK_USER_BRYSON ||
        (parsed.overriddenBy !== actor.actorId) ||
        (parsed.overrideKind !== 'low_answerability' && parsed.overrideKind !== 'jev_degraded')) {
      return { ok: false, status: 'guard_blocked', guard: 'resume_unauthorized', reason: 'A matching curator override is required.' };
    }
    const expectedStatus = parsed.overrideKind === 'jev_degraded' ? 'awaiting_confirm' : 'blocked_unanswerable';
    const psRes = await deps.pool.query<{
      id: string;
      status: string;
      brief_text: string | null;
      gear: number | null;
      context: SavedPlanningSessionContext | null;
      answerable_prob: number | string | null;
      jev_degraded: boolean;
      job_id: string | null;
    }>(
      `SELECT id, status, brief_text, gear, context, answerable_prob, jev_degraded, job_id
         FROM planning_sessions
        WHERE id = $1
        LIMIT 1`,
      [parsed.resumePlanningSessionId],
    );

    const existing = psRes.rows[0];
    if (!existing) {
      const msg = `Cannot resume planning session '${parsed.resumePlanningSessionId}': not found.`;
      await notifyCard(`:x: ${msg}`);
      return { ok: false, status: 'guard_blocked', guard: 'resume_not_found', reason: msg };
    }
    if (existing.status === 'cancelled') {
      return {
        ok: false,
        status: 'cancelled',
        planning_session_id: existing.id,
        reason: 'Planning session was cancelled.',
      };
    }
    if (existing.status !== expectedStatus && !(existing.status === 'resuming' && existing.job_id === ctx.job.id)) {
      return {
        ok: false,
        status: 'guard_blocked',
        guard: 'resume_invalid_status',
        planning_session_id: existing.id,
        reason: `Planning session '${existing.id}' is already '${existing.status}'.`,
      };
    }

    const saved = existing.context;
    if (!saved) {
      const msg = `Planning session '${existing.id}' is missing saved resumption context.`;
      await notifyCard(`:x: ${msg}`);
      return { ok: false, status: 'guard_blocked', guard: 'resume_missing_context', reason: msg };
    }

    planningSessionId = existing.id;
    sessionExistsInDb = true;
    brief = saved.brief ?? existing.brief_text ?? '';
    gear = saved.gear ?? (existing.gear === 2 ? 2 : 1);
    workflow = saved.workflow ?? (gear === 2 ? 'gear2_original' : 'gear1_clip');
    ownedId = saved.ownedId ?? null;
    targetLane = saved.targetLane ?? 'other';
    targetGenreSlug = saved.targetGenreSlug ?? LANE_TO_GENRE_SLUG[targetLane];
    explicitBpm = saved.explicitBpm ?? null;
    explicitCamelot = saved.explicitCamelot ?? null;
    explicitBars = saved.explicitBars ?? null;
    keptAssets = workflow !== 'sound_edit' && Array.isArray(saved.keptAssets) ? saved.keptAssets : [];
    if (workflow !== 'sound_edit' && keptAssets.length === 0) {
      const msg = 'The saved planning session has no usable assets. Hydrate tracks and start a new plan.';
      await notifyCard(`:warning: ${msg}`);
      return { ok: false, status: 'guard_blocked', guard: 'resume_empty_assets', planning_session_id: existing.id, reason: msg };
    }
    if (keptAssets.length) {
      const currentAssets = await hydrateRetrievedCandidates(deps.pool, keptAssets);
      const savedById = new Map(keptAssets.map((asset) => [asset.id, asset]));
      const invalid = currentAssets.length !== keptAssets.length || currentAssets.some((asset) => {
        const prior = savedById.get(asset.id);
        return !prior || asset.sha256 !== prior.sha256 || asset.storageUri !== prior.storageUri
          || asset.commercialTrack !== prior.commercialTrack || (gear === 2 && asset.commercialTrack !== 'commercial_clear')
          || (gear === 1 && Boolean(matchesDenylist(asset.artist, softRules.denylistArtists)));
      });
      if (invalid) {
        const reason = 'A saved asset was removed, replaced or restricted. Start a new plan to use the current library.';
        await notifyCard(`:warning: ${reason}`);
        return { ok: false, status: 'guard_blocked', guard: 'resume_stale_assets', planning_session_id: existing.id, reason };
      }
      keptAssets = currentAssets.map((asset) => ({ ...asset, pinned: savedById.get(asset.id)?.pinned ?? false }));
    }
    lessons = Array.isArray(saved.lessons) ? saved.lessons : [];
    playbookCodes = Array.isArray(saved.playbookCodes) ? saved.playbookCodes : [];
    genreCard = saved.genreCard ?? null;
    jevDegraded = Boolean(existing.jev_degraded || saved.jevDegraded);
    answerableProb =
      existing.answerable_prob !== null && existing.answerable_prob !== undefined
        ? Number(existing.answerable_prob)
        : (saved.answerableProb ?? null);

    const claimed = await claimPlanningResume(deps.pool, {
      sessionId: planningSessionId, jobId: ctx.job.id, actorId: actor.actorId,
      kind: parsed.overrideKind, previousStatus: expectedStatus, jevDegraded,
    });
    if (!claimed) return { ok: false, status: 'guard_blocked', guard: 'resume_already_claimed',
      planning_session_id: planningSessionId, reason: 'This planning session is already being resumed or has changed.' };
  } else {
    planningSessionId = genUuid();
    brief = parsed.brief || 'curated bass music clip';
    // Step 2 gear resolution: --gear 2, --owned, or --sound-edit -> Gear 2; else Gear 1
    gear = parsed.requestedGear === 2 || Boolean(parsed.ownedId) || parsed.soundEdit ? 2 : 1;
    workflow = parsed.soundEdit
      ? 'sound_edit'
      : gear === 2
        ? 'gear2_original'
        : 'gear1_clip';
    ownedId = parsed.ownedId;

    // Rightsholder denylist check on brief (Gear 1)
    if (gear === 1) {
      const deniedArtist = matchesDenylist(brief, softRules.denylistArtists);
      const deniedLabel = matchesDenylist(brief, softRules.denylistLabels);
      if (deniedArtist || deniedLabel) {
        const msg = `Blocked by soft.rightsholder_denylist: '${deniedArtist ?? deniedLabel}'.`;
        await notifyCard(`:no_entry: ${msg}`);
        return {
          ok: false,
          status: 'guard_blocked',
          guard: 'rightsholder_denylist',
          reason: msg,
        };
      }
    }

    const inferred = inferTargetFromBrief(brief);
    targetLane = inferred.lane;
    targetGenreSlug = inferred.genreSlug;
    explicitBpm = inferred.explicitBpm;
    explicitCamelot = inferred.explicitCamelot;
    explicitBars = inferred.explicitBars;

    if (workflow === 'sound_edit' && (!ownedId || parsed.pinnedSongIds.length || parsed.pinnedAssetIds.length)) {
      const reason = 'Sound Edit requires an explicit owned element and accepts no borrowed song or asset pins.';
      await notifyCard(`:warning: ${reason}`);
      return { ok: false, status: 'guard_blocked', guard: 'sound_edit_source', reason };
    }

    // =======================================================================
    // STEP 3: Hybrid RAG Assets + Knowledge retrieval + Pinning
    // =======================================================================
    if (workflow !== 'sound_edit') {
      await ctx.progress('step3_hybrid_rag');

      // Verify pinned songs/assets first so invalid flags fail fast with actionable error.
      const pinnedRes = await loadAndVerifyPinnedAssets(
        deps.pool,
        parsed.pinnedSongIds,
        parsed.pinnedAssetIds,
        gear,
        softRules,
      );
      if (!pinnedRes.ok) {
        await notifyCard(`:warning: ${pinnedRes.error}`);
        return {
          ok: false,
          status: 'guard_blocked',
          guard: 'pinned_ineligible',
          reason: pinnedRes.error,
        };
      }

      // Embed brief ONCE outside any DB transaction (§7.2).
      const queryVector = await deps.gemini.embedText(brief, GEMINI_QUERY_TASK_PREFIX);

      const allowedCamelots = explicitCamelot
        ? resolveCompatibleCamelots(explicitCamelot, softRules.maxPitchSemitones)
        : null;

      const [assetHits, knowledge] = await Promise.all([
        retrieveAssets(deps.pool, {
          brief,
          queryVector,
          gear,
          allowedCamelots,
          k: deps.cfg.JEV_RERANK_CANDIDATES,
          ragAudioLeg: deps.cfg.RAG_AUDIO_LEG,
          efSearch: deps.cfg.RAG_EF_SEARCH,
        }),
        retrieveKnowledge(deps.pool, {
          brief,
          queryVector,
          lane: targetLane,
          genreSlug: targetGenreSlug,
          efSearch: deps.cfg.RAG_EF_SEARCH,
        }),
      ]);

      lessons = knowledge.lessons;
      playbookCodes = knowledge.playbookCodes;
      genreCard = knowledge.genreCard;

      const hydratedHits = await hydrateRetrievedCandidates(deps.pool, assetHits);

      // Filter out any Gear 1 denylisted artists & merge pinned assets at front (deduped).
      const mergedCandidates: HydratedAssetCandidate[] = [];
      const seenIds = new Set<string>();
      for (const p of pinnedRes.assets) {
        if (!seenIds.has(p.id)) {
          seenIds.add(p.id);
          mergedCandidates.push(p);
        }
      }
      for (const h of hydratedHits) {
        if (seenIds.has(h.id)) continue;
        if (gear === 1 && matchesDenylist(h.artist, softRules.denylistArtists)) {
          continue;
        }
        seenIds.add(h.id);
        mergedCandidates.push(h);
      }

      // =======================================================================
      // STEP 4: Sequential J1 Rerank -> J2 Answerability & Curator Override Gates
      // =======================================================================
      await ctx.progress('step4_jev_rerank_and_answerability');

      const savePausedSession = async (
        status: 'blocked_unanswerable' | 'awaiting_confirm',
        assetsToSave: HydratedAssetCandidate[],
        prob: number | null,
        degraded: boolean,
      ): Promise<void> => {
        const savedContext: SavedPlanningSessionContext = {
          brief,
          gear,
          workflow,
          soundEdit: parsed.soundEdit,
          ownedId,
          targetLane,
          targetGenreSlug,
          explicitBpm,
          explicitCamelot,
          explicitBars,
          keptAssets: assetsToSave,
          lessons,
          playbookCodes,
          genreCard,
          jevDegraded: degraded,
          answerableProb: prob,
        };
        await deps.pool.query(
          `INSERT INTO planning_sessions (
             id, goal, actor_type, actor_id, status, job_id, brief_text, gear,
             retrieved_asset_ids, retrieved_lesson_ids, answerable_prob, jev_degraded, context
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::uuid[], $10::uuid[], $11, $12, $13::jsonb)`,
          [
            planningSessionId,
            brief,
            actor.actorType,
            actor.actorId,
            status,
            ctx.job.id,
            brief,
            gear,
            assetsToSave.map((a) => a.id),
            lessons.map((l) => l.id),
            prob,
            degraded,
            JSON.stringify(savedContext),
          ],
        );
      };

      // Fewer than 3 eligible assets -> blocked_unanswerable (no GPU touched).
      if (mergedCandidates.length < MIN_ELIGIBLE_ASSETS) {
        const msg =
          'The library has nothing usable for this brief. Hydrate more tracks or widen the brief.';
        await savePausedSession('blocked_unanswerable', mergedCandidates, 0, false);
        const blocks = buildMakeOverrideCardBlocks({
          planningSessionId,
          kind: 'unanswerable',
          message: msg,
          candidates: mergedCandidates,
          answerableProb: 0,
        });
        // A session with zero candidates cannot become viable through an override.
        await notifyCard(msg, mergedCandidates.length === 0 ? undefined : blocks);
        return {
          ok: false,
          status: 'blocked_unanswerable',
          planning_session_id: planningSessionId,
          answerable_prob: 0,
          jev_degraded: false,
          reason: msg,
        };
      }

      // Call 1: J1 Rerank
      const j1 = await rerankAssetsJ1(
        deps.jev,
        brief,
        {
          bpm: explicitBpm ?? genreCard?.tempoBpmTypical ?? null,
          camelot: explicitCamelot,
          lane: targetLane,
        },
        mergedCandidates,
        {
          minRelevance: deps.cfg.JEV_MIN_RELEVANCE,
          keep: deps.cfg.RAG_KEEP,
          db: deps.pool,
          planningSessionId,
          jobId: ctx.job.id,
          actorType: actor.actorType,
          actorId: actor.actorId,
          signal: ctx.signal,
        },
      );

      if (j1.jevDegraded) {
        const rrfTop = j1.kept.map((k) => k.candidate);
        const msg = 'Jev is down. Run with unranked retrieval?';
        await savePausedSession('awaiting_confirm', rrfTop, null, true);
        const blocks = buildMakeOverrideCardBlocks({
          planningSessionId,
          kind: 'jev_degraded',
          message: msg,
          candidates: rrfTop,
        });
        await notifyCard(msg, blocks);
        return {
          ok: false,
          status: 'awaiting_confirm',
          planning_session_id: planningSessionId,
          jev_degraded: true,
          reason: msg,
        };
      }

      // Merge pinned assets with J1 kept assets (cap at RAG_KEEP = 8).
      const keptMap = new Map<string, HydratedAssetCandidate>();
      for (const p of pinnedRes.assets) {
        keptMap.set(p.id, p);
      }
      for (const k of j1.kept) {
        if (keptMap.size >= deps.cfg.RAG_KEEP) break;
        if (!keptMap.has(k.candidate.id)) {
          keptMap.set(k.candidate.id, k.candidate);
        }
      }
      keptAssets = [...keptMap.values()].slice(0, deps.cfg.RAG_KEEP);

      if (keptAssets.length < MIN_ELIGIBLE_ASSETS) {
        const fallbackTop = j1.allScored.slice(0, deps.cfg.RAG_KEEP).map((s) => s.candidate);
        const msg =
          'The library has nothing usable for this brief. Hydrate more tracks or widen the brief.';
        await savePausedSession('blocked_unanswerable', fallbackTop, 0, false);
        const blocks = buildMakeOverrideCardBlocks({
          planningSessionId,
          kind: 'unanswerable',
          message: msg,
          candidates: fallbackTop,
          answerableProb: 0,
        });
        await notifyCard(msg, blocks);
        return {
          ok: false,
          status: 'blocked_unanswerable',
          planning_session_id: planningSessionId,
          answerable_prob: 0,
          jev_degraded: false,
          reason: msg,
        };
      }

      // Call 2 (STRICTLY SEQUENTIAL after J1): J2 Answerability on <= 8 kept assets
      const j2 = await checkAnswerabilityJ2(deps.jev, brief, keptAssets, {
        answerableMin: deps.cfg.JEV_ANSWERABLE_MIN,
        db: deps.pool,
        planningSessionId,
        jobId: ctx.job.id,
        actorType: actor.actorType,
        actorId: actor.actorId,
        signal: ctx.signal,
      });

      if (j2.jevDegraded) {
        const msg = 'Jev is down. Run with unranked retrieval?';
        await savePausedSession('awaiting_confirm', keptAssets, null, true);
        const blocks = buildMakeOverrideCardBlocks({
          planningSessionId,
          kind: 'jev_degraded',
          message: msg,
          candidates: keptAssets,
        });
        await notifyCard(msg, blocks);
        return {
          ok: false,
          status: 'awaiting_confirm',
          planning_session_id: planningSessionId,
          jev_degraded: true,
          reason: msg,
        };
      }

      answerableProb = j2.answerableProb;
      if (!j2.answerable) {
        const msg = `Low answerability (${((j2.answerableProb ?? 0) * 100).toFixed(1)}% < ${(deps.cfg.JEV_ANSWERABLE_MIN * 100).toFixed(0)}%). Review candidates or override.`;
        await savePausedSession('blocked_unanswerable', keptAssets, j2.answerableProb, false);
        const blocks = buildMakeOverrideCardBlocks({
          planningSessionId,
          kind: 'unanswerable',
          message: msg,
          candidates: keptAssets,
          answerableProb: j2.answerableProb,
        });
        await notifyCard(msg, blocks);
        return {
          ok: false,
          status: 'blocked_unanswerable',
          planning_session_id: planningSessionId,
          answerable_prob: j2.answerableProb,
          jev_degraded: false,
          reason: msg,
        };
      }
    }
  }

  // =========================================================================
  // STEP 5: Target Resolution, Theory Pre-Check & Owned-Element Selection
  // =========================================================================
  await ctx.progress('step5_owned_and_theory');

  const firstPitchedCamelot =
    keptAssets.find((a) => a.camelot && a.kind !== 'drum' && a.kind !== 'fx')?.camelot ?? null;

  let targetBpm = explicitBpm ?? genreCard?.tempoBpmTypical ?? (targetLane === 'L2' || targetLane === 'L3' ? 140 : 126);
  let targetCamelot =
    explicitCamelot ?? firstPitchedCamelot ?? genreCard?.typicalKeys[0] ?? '8A';
  let targetBars = explicitBars ?? (workflow === 'gear2_original' ? 88 : 16);

  // =========================================================================
  // STEP 6: Experiment Assignment (§11.3)
  // =========================================================================
  await ctx.progress('step6_experiment_assign');

  const expResult = await assignExperimentForPlan(deps.pool, deps.jev, {
    planningSessionId,
    jobId: ctx.job.id,
    brief,
    genreId: genreCard?.genreId ?? null,
    exploreRate: deps.cfg.EXPLORE_RATE,
    actor,
  });

  // Apply safe `plan_patch` overrides from assigned experiment variant
  let patchTemplate: TemplateRppName | null = null;
  let soloWindowBars = softRules.ownedSoloWindowBars;
  if (expResult.isExploration && expResult.planPatch) {
    const patch = expResult.planPatch;
    if (typeof patch.template_rpp === 'string' && VALID_TEMPLATES.has(patch.template_rpp as TemplateRppName)) {
      patchTemplate = patch.template_rpp as TemplateRppName;
    }
    if (typeof patch.bpm === 'number' && patch.bpm >= 60 && patch.bpm <= 200) {
      targetBpm = patch.bpm;
    }
    if (workflow !== 'sound_edit' && typeof patch.bars === 'number' && patch.bars >= 4 && patch.bars <= 256) {
      targetBars = Math.floor(patch.bars);
    }
    if (
      typeof patch.owned_solo_window_bars === 'number' &&
      patch.owned_solo_window_bars >= 1 &&
      patch.owned_solo_window_bars <= 8
    ) {
      soloWindowBars = Math.floor(patch.owned_solo_window_bars);
    }
  }

  if (workflow === 'sound_edit') {
    const minBars = Math.max(32, Math.ceil(62 * targetBpm / 240));
    const maxBars = Math.min(48, Math.floor(90 * targetBpm / 240));
    targetBars = explicitBars ?? Math.min(maxBars, Math.max(minBars, Math.round((75 * targetBpm / 240) / 4) * 4));
    if (minBars > maxBars || targetBars < minBars || targetBars > maxBars) {
      const reason = 'Sound Edit requires 32–48 bars and a 62–90 second render at the planned BPM.';
      await notifyCard(`:warning: ${reason}`);
      return { ok: false, status: 'guard_blocked', guard: 'sound_edit_duration', reason };
    }
  }

  // =========================================================================
  // STEP 7: Lane Template, Per-Lane LUFS & Genre Reference URI
  // =========================================================================
  await ctx.progress('step7_template_and_lufs');

  const cardTemplate =
    genreCard?.templateRpp && VALID_TEMPLATES.has(genreCard.templateRpp as TemplateRppName)
      ? (genreCard.templateRpp as TemplateRppName)
      : null;
  const templateRpp: TemplateRppName =
    patchTemplate ?? cardTemplate ?? LANE_TO_TEMPLATE[targetLane] ?? 'OpenFormat_Mashup.rpp';
  const templateKey = templateRpp.replace(/\.rpp$/, '');
  const lufsSpec =
    softRules.lufsByTemplate[templateKey] ?? DEFAULT_LANE_LUFS.OpenFormat_Mashup!;

  const rawScale = genreCard?.chordHabits?.default_scale;
  const targetScale: ScaleName =
    typeof rawScale === 'string' && VALID_SCALES.has(rawScale as ScaleName)
      ? (rawScale as ScaleName)
      : targetLane === 'L1' || targetLane === 'L2' || targetLane === 'L3'
        ? 'phrygian'
        : 'natural_minor';

  const referenceUri = genreCard?.referenceUri ?? null;

  // Deterministic TypeScript Theory Check on every kept asset
  const planAssets: ContractMakePlanAsset[] = [];
  const theoryLogDetails: Array<Record<string, unknown>> = [];

  for (const asset of keptAssets) {
    const isUnpitched = asset.kind === 'drum' || asset.kind === 'fx';
    let pitchShift = 0;
    let tempoRatio: ContractMakePlanAsset['planned_tempo_ratio'] = null;
    let chopRequired = false;

    if (!isUnpitched && asset.camelot) {
      try {
        const pitchRes = checkPitchShift(asset.camelot, targetCamelot, {
          role: asset.sourceTable === 'owned_element_versions' ? 'owned' : 'borrowed',
          softMaxSemitones: softRules.maxPitchSemitones,
        });
        if (!pitchRes.ok) {
          theoryLogDetails.push({
            asset_id: asset.id,
            kept: false,
            reason: pitchRes.hint ?? 'hard.camelot_compat',
          });
          continue;
        }
        pitchShift = pitchRes.shiftSemitones ?? 0;
      } catch {
        continue;
      }
    }

    if (asset.bpm !== null && asset.bpm > 0) {
      const tempoRes = checkTempoRatio(targetBpm, asset.bpm, {
        maxStretchPct: softRules.maxStretchPct,
      });
      if (!tempoRes.ok) {
        theoryLogDetails.push({
          asset_id: asset.id,
          kept: false,
          reason: tempoRes.hint ?? 'hard.stretch_ceiling',
        });
        continue;
      }
      tempoRatio = tempoRes.ratioLabel;
      chopRequired = tempoRes.needsChop;
    }

    theoryLogDetails.push({
      asset_id: asset.id,
      kept: true,
      pitch_shift: pitchShift,
      tempo_ratio: tempoRatio,
      chop_required: chopRequired,
    });

    planAssets.push({
      library_asset_id: asset.id,
      song_id: asset.songId,
      role: asset.sourceTable === 'owned_element_versions' ? 'owned' : 'borrowed',
      kind: asset.kind,
      storage_uri: asset.storageUri,
      download_url: null,
      inst_storage_uri: asset.instStorageUri,
      inst_download_url: null,
      sha256: asset.sha256,
      bpm: asset.bpm,
      camelot: asset.camelot,
      bars: asset.bars,
      planned_pitch_semitones: pitchShift,
      planned_tempo_ratio: tempoRatio,
      chop_required: chopRequired,
      commercial_track: asset.commercialTrack,
      mix_setup: asset.mixSetup,
    });
  }

  // Owned element selection (Step 5)
  const ownedRes = await resolveOwnedElementForPlan(deps.pool, {
    gear,
    explicitOwnedId: ownedId,
    targetBpm,
    targetCamelot,
    maxStretchPct: softRules.maxStretchPct,
  });

  const contractOwned: ContractMakePlanOwned | null = ownedRes.owned
    ? {
        owned_element_id: ownedRes.owned.ownedElementId,
        owned_element_version_id: ownedRes.owned.ownedElementVersionId,
        stem_uri: ownedRes.owned.stemUri,
        stem_download_url: null,
        midi_uri: ownedRes.owned.midiUri,
        midi_download_url: null,
        patch_spec: ownedRes.owned.patchSpec,
        official_sound_id: ownedRes.owned.officialSoundId,
        official_sound_status: ownedRes.owned.officialSoundStatus,
      }
    : null;

  if (contractOwned?.stem_uri) {
    const { rows: [stem] } = await deps.pool.query<{ sha256: string }>(
      `SELECT sha256 FROM media_objects WHERE uri = $1 AND bytes > 0 AND deleted_at IS NULL
        AND (expires_at IS NULL OR expires_at > now())`,
      [contractOwned.stem_uri],
    );
    contractOwned.stem_sha256 = stem?.sha256 ?? null;
  }
  if (workflow === 'sound_edit' && (!contractOwned?.stem_uri || !contractOwned.stem_sha256)) {
    const reason = ownedRes.notice ?? 'Sound Edit requires an attested owned element with a verified audio stem.';
    await notifyCard(`:warning: ${reason}`);
    return { ok: false, status: 'guard_blocked', guard: 'sound_edit_missing_stem', reason };
  }

  // =========================================================================
  // STEP 8: Mint R2 Presigned URLs (outside DB TX) & Write DB Rows
  // =========================================================================
  await ctx.progress('step8_presign_and_persist');

  const generationId = genUuid();
  const presigned = await mintPlanPresignedUrls(
    deps.mediaStore,
    deps.cfg.R2_BUCKET_MEDIA,
    generationId,
    gear,
    workflow,
    planAssets,
    contractOwned,
    referenceUri,
  );

  const mergedPlaybookCodes = [
    ...new Set([...DEFAULT_PLAYBOOK_CODES, ...playbookCodes]),
  ];

  const plan: ContractMakePlan = {
    planning_session_id: planningSessionId,
    generation_id: generationId,
    gear,
    workflow,
    brief,
    target: {
      lane: targetLane,
      genre_slug: targetGenreSlug,
      bpm: targetBpm,
      camelot: targetCamelot,
      scale: targetScale,
      bars: targetBars,
      template_rpp: templateRpp,
      reference_uri: referenceUri,
      reference_download_url: presigned.referenceDownloadUrl,
      lufs_club_target: lufsSpec.target,
      lufs_club_tolerance: lufsSpec.tol,
    },
    assets: presigned.assets,
    owned: presigned.owned,
    lessons: lessons.slice(0, 8).map((l) => ({
      lesson_id: l.id,
      statement: l.statement.slice(0, 300),
      status: l.status,
    })),
    playbook_codes: mergedPlaybookCodes,
    experiment:
      expResult.isExploration && expResult.experimentId && expResult.variantId
        ? {
            experiment_id: expResult.experimentId,
            variant_id: expResult.variantId,
            plan_patch: expResult.planPatch ?? {},
          }
        : null,
    rules: {
      soft: {
        owned_solo_window_bars: soloWindowBars,
        owned_solo_window_min_sec: softRules.ownedSoloWindowMinSec,
        max_stretch_pct: softRules.maxStretchPct,
        max_pitch_semitones: softRules.maxPitchSemitones,
        lufs_club_social: lufsSpec.target,
        lufs_club_tolerance: lufsSpec.tol,
      },
    },
    budgets: {
      turns: 150,
      tool_calls: 120,
      renders: 3,
      wall_sec: 2400,
    },
    upload_urls: presigned.uploadUrls,
    output_artifacts: presigned.outputArtifacts,
  };

  const persisted = await runInTxIfPool(deps.pool, async (client) => {
    // 8a. Write/update `planning_sessions` -> status = 'planned'
    if (sessionExistsInDb) {
      const transitioned = await transitionPlanningResume(client, [
        planningSessionId, JSON.stringify(plan), expResult.isExploration, expResult.experimentId,
        expResult.variantId, plan.assets.map((a) => a.library_asset_id),
        plan.lessons.map((l) => l.lesson_id), answerableProb,
        jevDegraded || expResult.jevDegraded, ctx.job.id,
      ]);
      if (!transitioned) return null;
    } else {
      await client.query(
        `INSERT INTO planning_sessions (
           id, goal, actor_type, actor_id, status, job_id, brief_text, gear,
           is_exploration, experiment_id, variant_id,
           retrieved_asset_ids, retrieved_lesson_ids, plan,
           answerable_prob, jev_degraded
         )
         VALUES (
           $1, $2, $3, $4, 'planned', $5, $6, $7,
           $8, $9, $10,
           $11::uuid[], $12::uuid[], $13::jsonb,
           $14, $15
         )`,
        [
          planningSessionId,
          brief,
          actor.actorType,
          actor.actorId,
          ctx.job.id,
          brief,
          gear,
          expResult.isExploration,
          expResult.experimentId,
          expResult.variantId,
          plan.assets.map((a) => a.library_asset_id),
          plan.lessons.map((l) => l.lesson_id),
          JSON.stringify(plan),
          answerableProb,
          jevDegraded || expResult.jevDegraded,
        ],
      );
    }

    // 8b. Experiment assignment row if exploring
    if (expResult.isExploration && expResult.experimentId && expResult.variantId) {
      await client.query(
        `INSERT INTO experiment_assignments (experiment_id, variant_id, subject_type, subject_id)
         VALUES ($1, $2, 'planning_session', $3)
         ON CONFLICT (experiment_id, subject_type, subject_id) DO NOTHING`,
        [expResult.experimentId, expResult.variantId, planningSessionId],
      );
    }

    // 8c. Enqueue `music_make` job (run_on='runpod', priority=50, idempotency_key=planning_session_id)
    const enq = await enqueueJob(client, {
      jobType: 'music_make',
      priority: 50,
      idempotencyKey: planningSessionId,
      parentJobId: ctx.job.id,
      slackChannelId: parsed.slackChannelId,
      slackMessageTs: parsed.slackMessageTs,
      actorType: actor.actorType,
      actorId: actor.actorId,
      payload: {
        planning_session_id: planningSessionId,
        generation_id: generationId,
        plan,
      },
    });

    // 8d. Insert `generations` row (`queued`), linked to `music_make` job_id for RLS
    await client.query(
      `INSERT INTO generations (
         id, planning_session_id, job_id, status, gear, template_rpp,
         bpm, camelot, bars, commercial_track, prompt,
         actor_type, actor_id, slack_channel_id, slack_message_ts
       )
       VALUES (
         $1, $2, $3, 'queued', $4, $5,
         $6, $7, $8, $9, $10,
         'agent', 'qwen_dsh', $11, $12
       )`,
      [
        generationId,
        planningSessionId,
        enq.job.id,
        gear,
        templateRpp,
        targetBpm,
        targetCamelot,
        targetBars,
        gear === 2 ? 'commercial_clear' : 'research_only',
        brief,
        parsed.slackChannelId,
        parsed.slackMessageTs,
      ],
    );

    // 8e. `decision_log`: `theory_check` and `plan`
    await client.query(
      `INSERT INTO decision_log (
         planning_session_id, generation_id, job_id, decision_type, summary,
         payload, actor_type, actor_id, jev_degraded
       )
       VALUES ($1, $2, $3, 'theory_check', $4, $5::jsonb, 'system', 'wfdj-theory-check', false)`,
      [
        planningSessionId,
        generationId,
        ctx.job.id,
        `Theory check kept ${plan.assets.length}/${keptAssets.length} assets at ${targetBpm} BPM / ${targetCamelot}`,
        JSON.stringify({ targetBpm, targetCamelot, assets: theoryLogDetails, owned: ownedRes.owned?.ownedElementVersionId ?? null }),
      ],
    );

    const planDecRes = await client.query<{ id: string }>(
      `INSERT INTO decision_log (
         planning_session_id, generation_id, job_id, decision_type, summary,
         lessons_used, genre_cards_used, payload, actor_type, actor_id, jev_degraded
       )
       VALUES ($1, $2, $3, 'plan', $4, $5::uuid[], $6::uuid[], $7::jsonb, $8, $9, $10)
       RETURNING id`,
      [
        planningSessionId,
        generationId,
        ctx.job.id,
        `Planned Gear ${gear} (${templateRpp}, ${targetBpm} BPM, ${targetCamelot}, ${plan.assets.length} assets)`,
        plan.lessons.map((l) => l.lesson_id),
        genreCard ? [genreCard.id] : [],
        JSON.stringify({
          gear,
          workflow,
          template_rpp: templateRpp,
          asset_count: plan.assets.length,
          owned_element_version_id: plan.owned?.owned_element_version_id ?? null,
          is_exploration: expResult.isExploration,
          experiment_id: expResult.experimentId,
          variant_id: expResult.variantId,
        }),
        actor.actorType,
        actor.actorId,
        jevDegraded || expResult.jevDegraded,
      ],
    );
    const planDecisionLogId = planDecRes.rows[0]?.id ?? null;

    // 8f. `lesson_applications` for each cited lesson
    for (const lesson of plan.lessons) {
      await client.query(
        `INSERT INTO lesson_applications (
           lesson_id, planning_session_id, generation_id, decision_log_id
         )
         VALUES ($1, $2, $3, $4)`,
        [lesson.lesson_id, planningSessionId, generationId, planDecisionLogId],
      );
    }

    return { musicMakeJobId: enq.job.id };
  });

  if (!persisted) return { ok: false, status: 'guard_blocked', guard: 'resume_already_completed',
    planning_session_id: planningSessionId, reason: 'This planning session was already completed or cancelled.' };

  // =========================================================================
  // STEP 9: Ensure GPU Session (OUTSIDE any DB TX!) + Refusal Rollback
  // =========================================================================
  await ctx.progress('step9_ensure_gpu_session');

  const gpuRes = await ensureGpu(
    {
      pool: deps.pool,
      runpod: deps.runpod,
      tailscale: deps.tailscale,
      cfg: deps.cfg,
      logger: deps.logger,
      now: nowFn,
    },
    actor,
    'music_make',
  );

  if (!gpuRes.ok) {
    const isNonRetryableRefusal =
      gpuRes.reason === 'budget_cap_daily' ||
      gpuRes.reason === 'budget_cap_monthly' ||
      gpuRes.reason === 'nightly_drain';

    if (isNonRetryableRefusal) {
      // Cancel newly inserted `music_make` job and `generations` row so `MAKE_MAX_PENDING` is NEVER leaked (§6.6 Step 9).
      await runInTxIfPool(deps.pool, async (client) => {
        await client.query(
          `UPDATE jobs
              SET status = 'cancelled',
                  fail_reason = $2,
                  error_message = $3,
                  finished_at = now(),
                  updated_at = now()
            WHERE id = $1
              AND status = 'pending'`,
          [persisted.musicMakeJobId, gpuRes.reason, gpuRes.message],
        );
        await client.query(
          `UPDATE generations
              SET status = 'cancelled',
                  error_message = $2,
                  updated_at = now()
            WHERE id = $1
              AND status = 'queued'`,
          [generationId, gpuRes.message],
        );
        await client.query(
          `UPDATE planning_sessions
              SET status = 'cancelled'
            WHERE id = $1`,
          [planningSessionId],
        );
      });

      await notifyCard(`:octagonal_sign: Make cancelled before GPU boot: ${gpuRes.message}`);
      return {
        ok: false,
        status: 'cancelled',
        reason: gpuRes.reason,
        planning_session_id: planningSessionId,
        generation_id: generationId,
        music_make_job_id: persisted.musicMakeJobId,
        owned_notice: ownedRes.notice,
      };
    }

    // Transient stock-out or provisioning error: keep `music_make` pending & update card with retry guidance.
    const guidance =
      gpuRes.reason === 'stockout'
        ? `${gpuRes.message} Your make (\`${generationId.slice(0, 8)}\`) stays queued; run \`/music start\` when capacity returns.`
        : `GPU boot issue (${gpuRes.reason}): ${gpuRes.message}. Make (\`${generationId.slice(0, 8)}\`) stays queued.`;
    await notifyCard(`:hourglass_flowing_sand: ${guidance}`);
    return {
      ok: true,
      status: 'queued_awaiting_gpu',
      reason: gpuRes.reason,
      planning_session_id: planningSessionId,
      generation_id: generationId,
      music_make_job_id: persisted.musicMakeJobId,
      gpu_session_id: gpuRes.sessionId ?? null,
      owned_notice: ownedRes.notice,
      plan,
    };
  }

  // Attach GPU session id to the queued `music_make` job
  await deps.pool.query(
    `UPDATE jobs SET gpu_session_id = $2, updated_at = now() WHERE id = $1`,
    [persisted.musicMakeJobId, gpuRes.session.id],
  );

  const summaryLines = [
    `:musical_note: *Make Planned* (\`${generationId.slice(0, 8)}\`)`,
    `*Gear:* ${gear} (${workflow}) · *Template:* \`${templateRpp}\` · *Target:* ${targetBpm} BPM / ${targetCamelot} / ${targetBars} bars`,
    `*Assets:* ${plan.assets.length} · *Lessons:* ${plan.lessons.length}${expResult.isExploration ? ' · *Mode:* Exploration' : ''}`,
    `*Studio:* ${gpuRes.message}`,
    ...(ownedRes.notice ? [`_Note:_ ${ownedRes.notice}`] : []),
  ];
  await notifyCard(summaryLines.join('\n'));

  return {
    ok: true,
    status: 'planned',
    planning_session_id: planningSessionId,
    generation_id: generationId,
    music_make_job_id: persisted.musicMakeJobId,
    gpu_session_id: gpuRes.session.id,
    answerable_prob: answerableProb,
    jev_degraded: jevDegraded || expResult.jevDegraded,
    owned_notice: ownedRes.notice,
    plan,
  };
}

/**
 * Factory creating the `make_plan` `JobHandler` for `LaneBoundedWorker`.
 */
export function createMakePlanHandler(deps: MakePlanHandlerDeps): JobHandler {
  return async (ctx: JobContext): Promise<Record<string, unknown>> => {
    return runMakePlan(ctx, deps);
  };
}

/**
 * Convenience alias matching worker handler convention (`makePlanHandler`).
 */
export const makePlanHandler = createMakePlanHandler;
