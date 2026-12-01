-- Taste / feedback (append-only) and experiments

-- APPEND-ONLY: never UPDATE or DELETE. Corrections = new events.
CREATE TABLE IF NOT EXISTS feedback_events (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_type          actor_type NOT NULL,
  actor_ref           text, -- slack user id, judge id, etc.
  target_type         text NOT NULL, -- song | generation | post | clip | other
  target_id           uuid NOT NULL,
  song_id             uuid REFERENCES songs (id),
  generation_id       uuid REFERENCES generations (id),
  hook_strength       smallint CHECK (hook_strength BETWEEN 1 AND 5),
  dancefloor_energy   smallint CHECK (dancefloor_energy BETWEEN 1 AND 5),
  brand_fit           smallint CHECK (brand_fit BETWEEN 1 AND 5),
  release_ready       boolean,
  overall             smallint CHECK (overall BETWEEN 1 AND 5),
  decision            accept_reject,
  note                text,
  payload             jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- Training extracts MUST filter by actor_type; never mix curator and crowd.
  created_at          timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE feedback_events IS
  'APPEND-ONLY. Do not UPDATE/DELETE. Filter training extracts by actor_type; never mix curator and crowd.';

CREATE INDEX IF NOT EXISTS feedback_events_target_idx
  ON feedback_events (target_type, target_id, created_at);
CREATE INDEX IF NOT EXISTS feedback_events_actor_idx
  ON feedback_events (actor_type, created_at);
CREATE INDEX IF NOT EXISTS feedback_events_generation_idx
  ON feedback_events (generation_id, created_at);

CREATE TABLE IF NOT EXISTS experiments (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code            text NOT NULL UNIQUE,
  title           text NOT NULL,
  hypothesis      text,
  status          experiment_status NOT NULL DEFAULT 'draft',
  is_exploration  boolean NOT NULL DEFAULT false,
  -- Exploration (~15–20% traffic) excluded from lesson proof until N met.
  min_n_per_variant int NOT NULL DEFAULT 8,
  metadata        jsonb NOT NULL DEFAULT '{}'::jsonb,
  started_at      timestamptz,
  ended_at        timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  deleted_at      timestamptz
);

CREATE TABLE IF NOT EXISTS experiment_variants (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  experiment_id   uuid NOT NULL REFERENCES experiments (id) ON DELETE CASCADE,
  code            text NOT NULL,
  description     text,
  weight          numeric(6,4) NOT NULL DEFAULT 1.0,
  payload         jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (experiment_id, code)
);

CREATE TABLE IF NOT EXISTS experiment_assignments (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  experiment_id   uuid NOT NULL REFERENCES experiments (id) ON DELETE CASCADE,
  variant_id      uuid NOT NULL REFERENCES experiment_variants (id) ON DELETE CASCADE,
  subject_type    text NOT NULL, -- generation | post | song
  subject_id      uuid NOT NULL,
  assigned_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (experiment_id, subject_type, subject_id)
);

CREATE INDEX IF NOT EXISTS experiment_assignments_subject_idx
  ON experiment_assignments (subject_type, subject_id);
