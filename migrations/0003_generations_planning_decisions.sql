-- Generations, planning sessions, decision log (append-only), outcomes

CREATE TABLE IF NOT EXISTS planning_sessions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  goal            text NOT NULL,
  actor_type      actor_type NOT NULL DEFAULT 'system',
  actor_ref       text, -- slack user id, agent name, etc.
  context         jsonb NOT NULL DEFAULT '{}'::jsonb,
  status          text NOT NULL DEFAULT 'open',
  created_at      timestamptz NOT NULL DEFAULT now(),
  closed_at       timestamptz
);

CREATE TABLE IF NOT EXISTS generations (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  planning_session_id uuid REFERENCES planning_sessions (id),
  parent_song_id      uuid REFERENCES songs (id),
  status              generation_status NOT NULL DEFAULT 'queued',
  model_name          text,
  model_version       text,
  commercial_track    commercial_track NOT NULL DEFAULT 'unknown',
  prompt              text,
  params              jsonb NOT NULL DEFAULT '{}'::jsonb,
  local_path          text,
  drive_path          text,
  duration_ms         int,
  error_message       text,
  worker_host         text, -- bryson-pc | runpod | …
  started_at          timestamptz,
  finished_at         timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  deleted_at          timestamptz
);

CREATE INDEX IF NOT EXISTS generations_status_idx ON generations (status)
  WHERE deleted_at IS NULL;

-- APPEND-ONLY: never UPDATE or DELETE rows. Corrections = new rows.
CREATE TABLE IF NOT EXISTS decision_log (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  planning_session_id uuid REFERENCES planning_sessions (id),
  generation_id       uuid REFERENCES generations (id),
  decision_type       text NOT NULL, -- plan_step | rule_apply | lesson_cite | model_choice
  summary             text NOT NULL,
  rules_used          uuid[] NOT NULL DEFAULT '{}',
  lessons_used        uuid[] NOT NULL DEFAULT '{}',
  genre_cards_used    uuid[] NOT NULL DEFAULT '{}',
  payload             jsonb NOT NULL DEFAULT '{}'::jsonb,
  actor_type          actor_type NOT NULL DEFAULT 'system',
  actor_ref           text,
  created_at          timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE decision_log IS
  'APPEND-ONLY. Do not UPDATE/DELETE. New facts only.';

CREATE INDEX IF NOT EXISTS decision_log_session_idx ON decision_log (planning_session_id, created_at);
CREATE INDEX IF NOT EXISTS decision_log_generation_idx ON decision_log (generation_id, created_at);

CREATE TABLE IF NOT EXISTS decision_outcomes (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  decision_log_id     uuid NOT NULL REFERENCES decision_log (id),
  outcome_type        text NOT NULL, -- grade | post_score | lesson_result | manual
  success             boolean,
  score               numeric(8,4),
  notes               text,
  payload             jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at          timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS decision_outcomes_log_idx ON decision_outcomes (decision_log_id);
