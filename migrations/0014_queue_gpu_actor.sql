-- Forward migration 0014: actor_ref -> actor_id (9 tables), lease job queue, GPU sessions,
-- tool_gate_requests, service_heartbeats, budget_overrides, runtime/stall functions,
-- ops_incidents & cost_daily extensions (WFDJ-PRD.md v2.1 §5.4)

-- ---------------------------------------------------------------------------
-- 1. Rename actor_ref -> actor_id, backfill 'unknown', SET NOT NULL on all 9 tables
--    (Runs before 0018 creates the append-only triggers.)
-- ---------------------------------------------------------------------------

ALTER TABLE decision_log RENAME COLUMN actor_ref TO actor_id;
UPDATE decision_log SET actor_id = 'unknown' WHERE actor_id IS NULL;
ALTER TABLE decision_log ALTER COLUMN actor_id SET NOT NULL;

ALTER TABLE feedback_events RENAME COLUMN actor_ref TO actor_id;
UPDATE feedback_events SET actor_id = 'unknown' WHERE actor_id IS NULL;
ALTER TABLE feedback_events ALTER COLUMN actor_id SET NOT NULL;

ALTER TABLE provenance_events RENAME COLUMN actor_ref TO actor_id;
UPDATE provenance_events SET actor_id = 'unknown' WHERE actor_id IS NULL;
ALTER TABLE provenance_events ALTER COLUMN actor_id SET NOT NULL;

ALTER TABLE collab_events RENAME COLUMN actor_ref TO actor_id;
UPDATE collab_events SET actor_id = 'unknown' WHERE actor_id IS NULL;
ALTER TABLE collab_events ALTER COLUMN actor_id SET NOT NULL;

ALTER TABLE learning_events RENAME COLUMN actor_ref TO actor_id;
UPDATE learning_events SET actor_id = 'unknown' WHERE actor_id IS NULL;
ALTER TABLE learning_events ALTER COLUMN actor_id SET NOT NULL;

ALTER TABLE planning_sessions RENAME COLUMN actor_ref TO actor_id;
UPDATE planning_sessions SET actor_id = 'unknown' WHERE actor_id IS NULL;
ALTER TABLE planning_sessions ALTER COLUMN actor_id SET NOT NULL;

ALTER TABLE song_highlights RENAME COLUMN actor_ref TO actor_id;
UPDATE song_highlights SET actor_id = 'unknown' WHERE actor_id IS NULL;
ALTER TABLE song_highlights ALTER COLUMN actor_id SET NOT NULL;

ALTER TABLE library_assets RENAME COLUMN actor_ref TO actor_id;
UPDATE library_assets SET actor_id = 'unknown' WHERE actor_id IS NULL;
ALTER TABLE library_assets ALTER COLUMN actor_id SET NOT NULL;

ALTER TABLE source_events RENAME COLUMN actor_ref TO actor_id;
UPDATE source_events SET actor_id = 'unknown' WHERE actor_id IS NULL;
ALTER TABLE source_events ALTER COLUMN actor_id SET NOT NULL;

-- ---------------------------------------------------------------------------
-- 2. jobs: lease queue, typed job types (21), idempotency, claim & lease indexes
-- ---------------------------------------------------------------------------

ALTER TABLE jobs
  ADD COLUMN lease_expires_at timestamptz,
  ADD COLUMN heartbeat_at     timestamptz,
  ADD COLUMN progress_at      timestamptz,
  ADD COLUMN progress_note    text,
  ADD COLUMN deadline_at      timestamptz,
  ADD COLUMN idempotency_key  text,
  ADD COLUMN parent_job_id    uuid REFERENCES jobs (id),
  ADD COLUMN slack_channel_id text,
  ADD COLUMN slack_message_ts text,
  ADD COLUMN actor_type       actor_type NOT NULL DEFAULT 'system',
  ADD COLUMN actor_id         text       NOT NULL DEFAULT 'wfdj-worker',
  ADD COLUMN fail_reason      text;

UPDATE jobs SET run_on = 'ttt-ci' WHERE run_on IS NULL;

ALTER TABLE jobs
  ALTER COLUMN run_on SET NOT NULL,
  ADD CONSTRAINT jobs_run_on_chk CHECK (run_on IN ('ttt-ci', 'runpod')),
  ADD CONSTRAINT jobs_job_type_chk CHECK (job_type IN (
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
    'music_make'
  ));

-- Scope uniqueness to active/succeeded jobs so retries on failed/cancelled/dead_letter never collide (DB-6)
CREATE UNIQUE INDEX jobs_idem_uq
  ON jobs (job_type, idempotency_key)
  WHERE idempotency_key IS NOT NULL
    AND status NOT IN ('failed', 'cancelled', 'dead_letter');

DROP INDEX IF EXISTS jobs_claim_idx;
CREATE INDEX jobs_claim_idx
  ON jobs (run_on, priority, run_after, created_at)
  WHERE status = 'pending';

CREATE INDEX jobs_lease_idx
  ON jobs (lease_expires_at)
  WHERE status IN ('claimed', 'running');

-- ---------------------------------------------------------------------------
-- 3. gpu_sessions: lifecycle timestamps, billing guards, B1 single-active index
-- ---------------------------------------------------------------------------

ALTER TABLE gpu_sessions
  ALTER COLUMN gpu_type SET DEFAULT 'NVIDIA RTX PRO 6000 Blackwell Server Edition',
  ADD COLUMN pod_name              text,
  ADD COLUMN started_by_actor_type actor_type NOT NULL DEFAULT 'system',
  ADD COLUMN started_by_actor_id   text       NOT NULL DEFAULT 'unknown',
  ADD COLUMN origin_command        text       NOT NULL DEFAULT 'music_start'
    CHECK (origin_command IN ('music_start', 'music_make')),
  ADD COLUMN pod_created_at        timestamptz,
  ADD COLUMN pod_running_at        timestamptz,
  ADD COLUMN vllm_ready_at         timestamptz,
  ADD COLUMN reaper_ready_at       timestamptz,
  ADD COLUMN pod_heartbeat_at      timestamptz,
  ADD COLUMN idle_snooze_until     timestamptz,
  ADD COLUMN extend_count          int        NOT NULL DEFAULT 0,
  ADD COLUMN hard_cap_at           timestamptz,
  ADD COLUMN nightly_boundary_at   timestamptz,
  ADD COLUMN hourly_rate_usd       numeric(6,3) NOT NULL DEFAULT 2.690,
  ADD COLUMN stop_requested_at     timestamptz,
  ADD COLUMN stop_verified_at      timestamptz,
  ADD COLUMN fail_reason           text;

CREATE UNIQUE INDEX gpu_sessions_pod_uq
  ON gpu_sessions (pod_id)
  WHERE pod_id IS NOT NULL;

-- B1: at most one session that could be billing. 'stopping' is included (fixes F-023).
CREATE UNIQUE INDEX uniq_single_active_gpu_session
  ON gpu_sessions ((true))
  WHERE status IN ('starting', 'on', 'draining', 'stopping');

-- ---------------------------------------------------------------------------
-- 4. tool_gate_requests, service_heartbeats, budget_overrides
-- ---------------------------------------------------------------------------

CREATE TABLE tool_gate_requests (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id           uuid NOT NULL REFERENCES jobs (id),
  generation_id    uuid REFERENCES generations (id),
  verb             text NOT NULL,
  args_summary     jsonb NOT NULL,
  project_diff     jsonb NOT NULL DEFAULT '{}'::jsonb,
  status           text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'allowed', 'denied', 'asked', 'expired')),
  decided_by       text,
  jev_answers      jsonb,
  reason           text,
  slack_message_ts text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  decided_at       timestamptz,
  expires_at       timestamptz NOT NULL DEFAULT now() + interval '10 minutes'
);

CREATE INDEX tool_gate_pending_idx
  ON tool_gate_requests (created_at)
  WHERE status IN ('pending', 'asked');

CREATE TABLE service_heartbeats (
  service text PRIMARY KEY
    CHECK (service IN ('wfdj-bot', 'wfdj-worker', 'wfdj-watchdog', 'wfdj-pod-worker')),
  at      timestamptz NOT NULL DEFAULT now(),
  detail  jsonb NOT NULL DEFAULT '{}'::jsonb
);

CREATE TABLE budget_overrides (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  extra_usd   numeric(8,2) NOT NULL CHECK (extra_usd > 0),
  valid_until timestamptz NOT NULL,
  reason      text NOT NULL,
  actor_id    text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- 5. Job runtime & stall threshold SQL functions (all 21 job types explicit)
-- ---------------------------------------------------------------------------

CREATE FUNCTION max_runtime_sec(text) RETURNS int LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE $1
    WHEN 'music_make'          THEN 2400
    WHEN 'deconstruct_track'   THEN 900
    WHEN 'video_prep'          THEN 900
    WHEN 'backup_dump'         THEN 3600
    WHEN 'export_dataset'      THEN 3600
    WHEN 'lesson_synthesis'    THEN 1800
    WHEN 'monthly_hygiene'     THEN 1800
    WHEN 'stats_pull'          THEN 900
    WHEN 'score_posts'         THEN 900
    WHEN 'nightly_rollup'      THEN 900
    WHEN 'gpu_start'           THEN 420
    WHEN 'hydrate_track'       THEN 300
    WHEN 'deliver_generation'  THEN 180
    WHEN 'embed_entity'        THEN 180
    WHEN 'sound_status_check'  THEN 600
    WHEN 'cache_prune'         THEN 600
    WHEN 'token_refresh'       THEN 600
    WHEN 'sc_poll'             THEN 60
    WHEN 'ingest_track'        THEN 120
    WHEN 'make_plan'           THEN 120
    WHEN 'ocr_stats'           THEN 120
    ELSE 600
  END
$$;

CREATE FUNCTION stall_sec(text) RETURNS int LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE $1
    WHEN 'music_make'          THEN 300
    WHEN 'deconstruct_track'   THEN 300
    WHEN 'backup_dump'         THEN 600
    WHEN 'export_dataset'      THEN 600
    WHEN 'lesson_synthesis'    THEN 600
    WHEN 'monthly_hygiene'     THEN 600
    WHEN 'gpu_start'           THEN 180
    WHEN 'hydrate_track'       THEN 120
    WHEN 'video_prep'          THEN 120
    WHEN 'deliver_generation'  THEN 90
    WHEN 'embed_entity'        THEN 90
    WHEN 'stats_pull'          THEN 180
    WHEN 'score_posts'         THEN 180
    WHEN 'nightly_rollup'      THEN 180
    WHEN 'token_refresh'       THEN 180
    WHEN 'sound_status_check'  THEN 180
    WHEN 'cache_prune'         THEN 180
    WHEN 'sc_poll'             THEN 60
    WHEN 'ingest_track'        THEN 60
    WHEN 'make_plan'           THEN 60
    WHEN 'ocr_stats'           THEN 60
    ELSE 60
  END
$$;

-- ---------------------------------------------------------------------------
-- 6. ops_incidents & cost_daily extensions
-- ---------------------------------------------------------------------------

ALTER TABLE ops_incidents
  ADD COLUMN relayed_to_slack_at timestamptz,
  ADD COLUMN dedupe_key          text,
  ADD COLUMN gpu_session_id      uuid REFERENCES gpu_sessions (id),
  ADD COLUMN job_id              uuid REFERENCES jobs (id),
  ADD CONSTRAINT ops_incidents_sev_chk
    CHECK (severity IN ('info', 'warn', 'error', 'critical'));

CREATE INDEX ops_incidents_unrelayed_idx
  ON ops_incidents (created_at)
  WHERE relayed_to_slack_at IS NULL;

ALTER TABLE cost_daily
  ADD COLUMN gpu_usd     numeric(10,4) NOT NULL DEFAULT 0,
  ADD COLUMN embed_usd   numeric(10,4) NOT NULL DEFAULT 0,
  ADD COLUMN gateway_usd numeric(10,4) NOT NULL DEFAULT 0,
  ADD COLUMN llm_ops_usd numeric(10,4) NOT NULL DEFAULT 0,
  ADD COLUMN storage_usd numeric(10,4) NOT NULL DEFAULT 0,
  ADD COLUMN detail      jsonb         NOT NULL DEFAULT '{}'::jsonb;
