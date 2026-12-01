-- Slack ingest, Neon job queue, provenance, collab, metrics, exports

CREATE TABLE IF NOT EXISTS slack_messages (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slack_team_id       text NOT NULL,
  slack_channel_id    text NOT NULL,
  slack_message_ts    text NOT NULL,
  slack_thread_ts     text,
  slack_user_id       text,
  text                text,
  raw                 jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (slack_team_id, slack_channel_id, slack_message_ts)
);

CREATE TABLE IF NOT EXISTS slack_ingest_items (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slack_message_id    uuid NOT NULL REFERENCES slack_messages (id) ON DELETE CASCADE,
  status              slack_ingest_status NOT NULL DEFAULT 'received',
  source_kind         text NOT NULL, -- file | url | text
  source_url          text,
  slack_file_id       text,
  local_path          text,
  drive_path          text,
  song_id             uuid REFERENCES songs (id),
  generation_id       uuid REFERENCES generations (id),
  error_message       text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS slack_ingest_items_status_idx
  ON slack_ingest_items (status, created_at);

CREATE TABLE IF NOT EXISTS rubric_responses (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slack_ingest_item_id uuid NOT NULL REFERENCES slack_ingest_items (id) ON DELETE CASCADE,
  slack_channel_id    text,
  slack_message_ts    text,
  prompt_payload      jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- Expected fields: hook_strength, dancefloor_energy, brand_fit, release_ready, overall, note, decision
  created_at          timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS rubric_grades (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rubric_response_id  uuid NOT NULL REFERENCES rubric_responses (id) ON DELETE CASCADE,
  feedback_event_id   uuid REFERENCES feedback_events (id),
  slack_user_id       text NOT NULL,
  actor_type          actor_type NOT NULL,
  hook_strength       smallint CHECK (hook_strength BETWEEN 1 AND 5),
  dancefloor_energy   smallint CHECK (dancefloor_energy BETWEEN 1 AND 5),
  brand_fit           smallint CHECK (brand_fit BETWEEN 1 AND 5),
  release_ready       boolean,
  overall             smallint CHECK (overall BETWEEN 1 AND 5),
  decision            accept_reject NOT NULL,
  note                text,
  raw                 jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at          timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS rubric_grades_response_idx ON rubric_grades (rubric_response_id);

-- Neon-backed job queue (claimed by VPS workers)
CREATE TABLE IF NOT EXISTS jobs (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_type        text NOT NULL, -- ingest | analyze | generate | export | stats_pull | …
  status          job_status NOT NULL DEFAULT 'pending',
  priority        int NOT NULL DEFAULT 100,
  payload         jsonb NOT NULL DEFAULT '{}'::jsonb,
  result          jsonb,
  error_message   text,
  attempts        int NOT NULL DEFAULT 0,
  max_attempts    int NOT NULL DEFAULT 3,
  run_on          text, -- ttt-ci | runpod
  claimed_by      text,
  claimed_at      timestamptz,
  run_after       timestamptz NOT NULL DEFAULT now(),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  finished_at     timestamptz
);

CREATE INDEX IF NOT EXISTS jobs_claim_idx
  ON jobs (status, run_after, priority, created_at)
  WHERE status = 'pending';

-- APPEND-ONLY provenance
CREATE TABLE IF NOT EXISTS provenance_events (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  entity_type     text NOT NULL,
  entity_id       uuid NOT NULL,
  event_type      text NOT NULL, -- created | transformed | exported | model_used
  commercial_track commercial_track,
  model_name      text,
  model_version   text,
  actor_type      actor_type NOT NULL DEFAULT 'system',
  actor_ref       text,
  payload         jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE provenance_events IS
  'APPEND-ONLY. Do not UPDATE/DELETE. Required for dual-track commercial vs research.';

CREATE INDEX IF NOT EXISTS provenance_events_entity_idx
  ON provenance_events (entity_type, entity_id, created_at);

CREATE TABLE IF NOT EXISTS collab_events (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_type      actor_type NOT NULL,
  actor_ref       text,
  event_type      text NOT NULL, -- grade | comment | ingest | approve_lesson
  channel         text, -- slack channel or surface
  payload         jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS collab_events_created_idx ON collab_events (created_at DESC);

CREATE TABLE IF NOT EXISTS learning_metrics_daily (
  day             date PRIMARY KEY,
  posts_scored    int NOT NULL DEFAULT 0,
  grades_count    int NOT NULL DEFAULT 0,
  lessons_proposed int NOT NULL DEFAULT 0,
  lessons_proven  int NOT NULL DEFAULT 0,
  exploration_share numeric(5,4),
  avg_efficiency  numeric(12,6),
  payload         jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS dataset_exports (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  version_label   text NOT NULL, -- e.g. v0.1.0
  drive_path      text NOT NULL,
  actor_filter    actor_type[] NOT NULL DEFAULT ARRAY['curator','collaborator']::actor_type[],
  manifests       jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- Expected keys: preferences, accept_reject, audio_pairs, lesson_outcomes
  checksum        text,
  row_counts      jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by      text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (version_label)
);
