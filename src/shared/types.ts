/**
 * Canonical types, enums, and job specifications matching WFDJ-PRD.md v2.1
 * (§3.2, §5.3–§5.8, §6.6, §8.6, §8.8, §10.3).
 */

export type ActorType = 'curator' | 'collaborator' | 'crowd' | 'system' | 'agent';

export interface ActorIdentity {
  actorType: ActorType;
  actorId: string;
}

export interface SlackHumanActor {
  actorType: 'curator' | 'collaborator';
  actorId: string;
}

export type JobStatus =
  | 'pending'
  | 'claimed'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'cancelled'
  | 'dead_letter';

export type JobRunOn = 'ttt-ci' | 'runpod';

export type JobLane = 'interactive' | 'batch' | 'pod';

export const JOB_TYPES = [
  'sc_poll',
  'ingest_track',
  'hydrate_track',
  'embed_entity',
  'make_plan',
  'gpu_start',
  'video_prep',
  'deliver_generation',
  'ocr_stats',
  'stats_pull',
  'score_posts',
  'nightly_rollup',
  'lesson_synthesis',
  'monthly_hygiene',
  'export_dataset',
  'sound_status_check',
  'cache_prune',
  'backup_dump',
  'token_refresh',
  'deconstruct_track',
  'music_make',
] as const;

export type JobType = (typeof JOB_TYPES)[number];

export interface JobSpec {
  readonly runOn: JobRunOn;
  readonly lane: JobLane;
  readonly priority: number;
  readonly maxRuntimeSec: number;
  readonly stallSec: number;
  readonly maxAttempts: number;
}

/**
 * Exact specifications from WFDJ-PRD.md §10.3 and 0014_queue_gpu_actor.sql.
 */
export const JOB_SPECS: Readonly<Record<JobType, JobSpec>> = {
  gpu_start: {
    runOn: 'ttt-ci',
    lane: 'interactive',
    priority: 10,
    maxRuntimeSec: 420,
    stallSec: 180,
    maxAttempts: 1,
  },
  make_plan: {
    runOn: 'ttt-ci',
    lane: 'interactive',
    priority: 20,
    maxRuntimeSec: 120,
    stallSec: 60,
    maxAttempts: 2,
  },
  deliver_generation: {
    runOn: 'ttt-ci',
    lane: 'interactive',
    priority: 30,
    maxRuntimeSec: 180,
    stallSec: 90,
    maxAttempts: 3,
  },
  video_prep: {
    runOn: 'ttt-ci',
    lane: 'batch',
    priority: 40,
    maxRuntimeSec: 900,
    stallSec: 120,
    maxAttempts: 3,
  },
  music_make: {
    runOn: 'runpod',
    lane: 'pod',
    priority: 50,
    maxRuntimeSec: 2400,
    stallSec: 300,
    maxAttempts: 2,
  },
  hydrate_track: {
    runOn: 'ttt-ci',
    lane: 'interactive',
    priority: 60,
    maxRuntimeSec: 300,
    stallSec: 120,
    maxAttempts: 3,
  },
  ocr_stats: {
    runOn: 'ttt-ci',
    lane: 'interactive',
    priority: 60,
    maxRuntimeSec: 120,
    stallSec: 60,
    maxAttempts: 3,
  },
  ingest_track: {
    runOn: 'ttt-ci',
    lane: 'interactive',
    priority: 100,
    maxRuntimeSec: 120,
    stallSec: 60,
    maxAttempts: 4,
  },
  deconstruct_track: {
    runOn: 'runpod',
    lane: 'pod',
    priority: 100,
    maxRuntimeSec: 900,
    stallSec: 300,
    maxAttempts: 3,
  },
  embed_entity: {
    runOn: 'ttt-ci',
    lane: 'interactive',
    priority: 120,
    maxRuntimeSec: 180,
    stallSec: 90,
    maxAttempts: 4,
  },
  stats_pull: {
    runOn: 'ttt-ci',
    lane: 'batch',
    priority: 150,
    maxRuntimeSec: 900,
    stallSec: 180,
    maxAttempts: 3,
  },
  score_posts: {
    runOn: 'ttt-ci',
    lane: 'batch',
    priority: 150,
    maxRuntimeSec: 900,
    stallSec: 180,
    maxAttempts: 3,
  },
  nightly_rollup: {
    runOn: 'ttt-ci',
    lane: 'batch',
    priority: 150,
    maxRuntimeSec: 900,
    stallSec: 180,
    maxAttempts: 3,
  },
  token_refresh: {
    runOn: 'ttt-ci',
    lane: 'interactive',
    priority: 150,
    maxRuntimeSec: 600,
    stallSec: 180,
    maxAttempts: 2,
  },
  sound_status_check: {
    runOn: 'ttt-ci',
    lane: 'interactive',
    priority: 150,
    maxRuntimeSec: 600,
    stallSec: 180,
    maxAttempts: 2,
  },
  cache_prune: {
    runOn: 'ttt-ci',
    lane: 'batch',
    priority: 150,
    maxRuntimeSec: 600,
    stallSec: 180,
    maxAttempts: 2,
  },
  backup_dump: {
    runOn: 'ttt-ci',
    lane: 'batch',
    priority: 180,
    maxRuntimeSec: 3600,
    stallSec: 600,
    maxAttempts: 2,
  },
  export_dataset: {
    runOn: 'ttt-ci',
    lane: 'batch',
    priority: 180,
    maxRuntimeSec: 3600,
    stallSec: 600,
    maxAttempts: 2,
  },
  lesson_synthesis: {
    runOn: 'ttt-ci',
    lane: 'batch',
    priority: 180,
    maxRuntimeSec: 1800,
    stallSec: 600,
    maxAttempts: 2,
  },
  monthly_hygiene: {
    runOn: 'ttt-ci',
    lane: 'batch',
    priority: 180,
    maxRuntimeSec: 1800,
    stallSec: 600,
    maxAttempts: 2,
  },
  sc_poll: {
    runOn: 'ttt-ci',
    lane: 'interactive',
    priority: 200,
    maxRuntimeSec: 60,
    stallSec: 60,
    maxAttempts: 1,
  },
};

export const INTERACTIVE_JOB_TYPES: readonly JobType[] = JOB_TYPES.filter(
  (t) => JOB_SPECS[t].lane === 'interactive',
);

export const BATCH_JOB_TYPES: readonly JobType[] = JOB_TYPES.filter(
  (t) => JOB_SPECS[t].lane === 'batch',
);

export const POD_JOB_TYPES: readonly JobType[] = JOB_TYPES.filter(
  (t) => JOB_SPECS[t].lane === 'pod',
);

export type GpuSessionStatus =
  | 'starting'
  | 'on'
  | 'draining'
  | 'stopping'
  | 'off'
  | 'failed';

export type GpuStopReason =
  | 'manual'
  | 'idle'
  | 'hard_cap'
  | 'nightly_force'
  | 'health_fail'
  | 'error'
  | 'orphan_reconcile'
  | 'stockout'
  | 'budget_cap'
  | 'pod_guard'
  | 'provision_timeout';

export type ProgressionStatus =
  | 'captured'
  | 'ingested'
  | 'awaiting_grades'
  | 'scored'
  | 'indexed'
  | 'in_library'
  | 'ready_to_create'
  | 'created_from'
  | 'rejected'
  | 'pending_curator'
  | 'archived';

export type HydrationStatus =
  | 'metadata_only'
  | 'awaiting_deconstruct'
  | 'deconstructing'
  | 'hydrated'
  | 'failed';

export type GenerationStatus =
  | 'queued'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'cancelled'
  | 'qa_failed'
  | 'awaiting_grade'
  | 'approved'
  | 'rejected';

export type OfficialSoundStatus =
  | 'draft'
  | 'submitted_to_distro'
  | 'live_on_tiktok'
  | 'rejected'
  | 'taken_down'
  | 'retired';

export type ReleaseStatus =
  | 'draft'
  | 'registered_sound'
  | 'distributed'
  | 'live'
  | 'taken_down';

export type LessonStatus =
  | 'candidate'
  | 'probation'
  | 'proven'
  | 'retired'
  | 'rejected'
  | 'challenged';

export type AcceptReject = 'accept' | 'reject' | 'abstain';

export type ReferenceUse = 'learn' | 'cover_inspire' | 'mix_fuel' | 'skip_create';

export type CommercialTrack = 'research_only' | 'commercial_clear' | 'unknown';

export type PublishGateStatus = 'pending' | 'deliver' | 'held' | 'overridden';

export type LibraryAssetKind =
  | 'drop'
  | 'sound'
  | 'vocal_chop'
  | 'bass'
  | 'drum'
  | 'hook'
  | 'mix_move'
  | 'other'
  | 'vocal'
  | 'fx'
  | 'preset'
  | 'owned_element';

export type OwnedElementKind =
  | 'hook'
  | 'vocal_chop'
  | 'bassline'
  | 'riser'
  | 'signature'
  | 'other';

export type PostPlatform =
  | 'tiktok'
  | 'instagram_reels'
  | 'youtube_shorts'
  | 'mixcloud'
  | 'soundcloud'
  | 'other';

export type PostStatus = 'posted' | 'removed' | 'muted' | 'deleted';

export type EmbeddingModality =
  | 'text'
  | 'audio'
  | 'multimodal'
  | 'image'
  | 'document'
  | 'video';

export type RuleKind = 'hard' | 'soft';

export type SourceKind =
  | 'soundcloud_playlist'
  | 'soundcloud_like'
  | 'slack_paste'
  | 'slack_file'
  | 'review_add'
  | 'manual'
  | 'other';

export type WorkItemStatus =
  | 'backlog'
  | 'ready'
  | 'in_progress'
  | 'blocked'
  | 'done'
  | 'cancelled';

export type PlanningSessionStatus =
  | 'open'
  | 'blocked_unanswerable'
  | 'awaiting_confirm'
  | 'planned'
  | 'closed'
  | 'cancelled';

export type ToolGateStatus = 'pending' | 'allowed' | 'denied' | 'asked' | 'expired';

export type DecisionType =
  | 'rag_rerank'
  | 'answerability'
  | 'experiment_assign'
  | 'theory_check'
  | 'tool_gate'
  | 'plan'
  | 'qa_verdict'
  | 'publish_gate'
  | 'pop_trigger'
  | 'lesson_transition'
  | 'budget_gate';

export type OutcomeType = 'slack_grade' | 'post_24h' | 'post_72h' | 'post_7d';

export type IncidentSeverity = 'info' | 'warn' | 'error' | 'critical';

export type ServiceName =
  | 'wfdj-bot'
  | 'wfdj-worker'
  | 'wfdj-watchdog'
  | 'wfdj-pod-worker';

export type OAuthProvider =
  | 'soundcloud'
  | 'tiktok'
  | 'instagram'
  | 'youtube'
  | 'mixcloud';

export type MediaObjectKind =
  | 'master'
  | 'stem'
  | 'slice'
  | 'project'
  | 'premaster'
  | 'master_club'
  | 'master_stream'
  | 'stems_export'
  | 'qa_report'
  | 'audio_critic'
  | 'video'
  | 'broll'
  | 'screenshot'
  | 'dataset'
  | 'reference'
  | 'backup';

export type MasterSource =
  | 'beatport'
  | 'bandcamp'
  | 'dj_pool'
  | 'own_recording'
  | 'other';

export interface MixSetup {
  notes?: string;
  entry_bar?: number;
  hpf_hz?: number;
  pitch_semitones?: number;
  target_bpm?: number;
  snap?: 'downbeat' | 'beat';
  [key: string]: unknown;
}

export interface MakePlanAsset {
  library_asset_id: string;
  role: 'borrowed' | 'owned' | 'sample' | 'synth';
  kind: LibraryAssetKind;
  storage_uri: string;
  inst_storage_uri?: string | null;
  download_url?: string;
  inst_download_url?: string;
  sha256?: string;
  bpm: number | null;
  camelot: string | null;
  bars: number | null;
  commercial_track: CommercialTrack;
  pitch_shift_semitones?: number;
  tempo_ratio?: string;
  needs_chop?: boolean;
  mix_setup: MixSetup;
}

export interface MakePlanOwned {
  owned_element_version_id: string;
  stem_uri: string | null;
  midi_uri: string | null;
  stem_download_url?: string;
  stem_sha256?: string | null;
  midi_download_url?: string;
  patch_spec: Record<string, unknown>;
  official_sound_id: string | null;
}

export interface MakePlanLesson {
  lesson_id: string;
  statement: string;
  status: LessonStatus;
}

export interface MakePlanExperiment {
  experiment_id: string;
  variant_id: string;
  plan_patch: Record<string, unknown>;
}

/**
 * Plan JSON handed from ttt-ci (`make_plan`) to the pod (`music_make`), per §6.6.
 */
export interface MakePlan {
  planning_session_id: string;
  generation_id: string;
  gear: 1 | 2;
  sound_edit?: boolean;
  brief: string;
  target: {
    bpm: number;
    camelot: string;
    bars: number;
    template_rpp: string;
    reference_uri: string | null;
    reference_download_url?: string;
    lufs_club_target?: number;
    lufs_club_tolerance?: number;
  };
  assets: MakePlanAsset[];
  owned: MakePlanOwned | null;
  lessons: MakePlanLesson[];
  playbook_codes: string[];
  experiment: MakePlanExperiment | null;
  rules: {
    soft: {
      owned_solo_window_bars: number;
      owned_solo_window_min_sec?: number;
      max_stretch_pct: number;
      max_pitch_semitones: number;
      [key: string]: unknown;
    };
  };
  budgets: {
    turns: number;
    tool_calls: number;
    renders: number;
    wall_sec: number;
  };
  upload_urls?: Record<string, string>;
  output_artifacts?: Record<string, { uri: string; verify_url: string }>;
}

export interface QaMasterMetrics {
  lufs_i: number;
  true_peak_dbtp: number;
  max_silence_sec: number;
  mono_sub_delta_db: number;
  duration_sec: number;
  clipping_runs?: number;
  crest_psr_db?: number;
}

export interface SingleBassViolation {
  bus: string;
  start_sec: number;
  end_sec: number;
  sub_150hz_rms_dbfs: number;
}

/**
 * Deterministic audio QA report written by `wfdj-audio-qa` (§8.8).
 */
export interface QaReport {
  passed: boolean;
  master: {
    club: QaMasterMetrics;
    stream: QaMasterMetrics;
  };
  active_track_rms_dbfs?: Record<string, number>;
  single_bass_violations: SingleBassViolation[];
  owned_solo: {
    planned_ms: [number, number] | null;
    measured_sec: number | null;
    ok: boolean;
  };
  commercial_track: CommercialTrack;
  failures: string[];
  warnings?: string[];
  versions: Record<string, string>;
}

export interface AudioCriticSectionLufs {
  label: string;
  start_bar: number;
  end_bar: number;
  lufs_i: number;
  sub_120hz_rms_dbfs?: number;
}

/**
 * Quantitative draft audio-critic report fed back to `dsh` (§8.6).
 */
export interface AudioCriticReport {
  generation_id?: string;
  render_attempt: number;
  per_section_lufs: AudioCriticSectionLufs[];
  buildup_to_drop_sub_jump_db: number;
  vocal_drop_masking_1k_4k_db: number | null;
  sub_150hz_stereo_width: number;
  onset_alignment_ms: number;
  active_track_rms_dbfs: Record<string, number>;
  suggestions: string[];
}

export interface JobRow {
  id: string;
  job_type: JobType;
  status: JobStatus;
  priority: number;
  payload: Record<string, unknown>;
  result: Record<string, unknown> | null;
  error_message: string | null;
  fail_reason: string | null;
  attempts: number;
  max_attempts: number;
  run_on: JobRunOn;
  claimed_by: string | null;
  claimed_at: Date | null;
  run_after: Date;
  lease_expires_at: Date | null;
  heartbeat_at: Date | null;
  progress_at: Date | null;
  progress_note: string | null;
  deadline_at: Date | null;
  idempotency_key: string | null;
  parent_job_id: string | null;
  gpu_session_id: string | null;
  slack_channel_id: string | null;
  slack_message_ts: string | null;
  actor_type: ActorType;
  actor_id: string;
  created_at: Date;
  updated_at: Date;
  finished_at: Date | null;
}
