-- Recursive learning extensions + work/goals ledger
-- See docs/learning-and-ledger.md

DO $$ BEGIN
  CREATE TYPE goal_horizon AS ENUM ('north_star', 'phase', 'quarter', 'month', 'week');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE goal_status AS ENUM ('active', 'paused', 'achieved', 'abandoned');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE work_item_status AS ENUM (
    'backlog', 'ready', 'in_progress', 'blocked', 'done', 'cancelled'
  );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE learning_event_kind AS ENUM (
    'lesson_proposed',
    'lesson_approved',
    'lesson_proven',
    'lesson_challenged',
    'lesson_retired',
    'lesson_decayed',
    'taste_snapshot',
    'playbook_updated',
    'other'
  );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE contradiction_status AS ENUM ('open', 'resolved', 'retired_lesson');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE open_question_status AS ENUM ('open', 'decided', 'deferred');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- ——— Work ledger ———

CREATE TABLE IF NOT EXISTS goals (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title           text NOT NULL,
  description     text,
  horizon         goal_horizon NOT NULL DEFAULT 'phase',
  status          goal_status NOT NULL DEFAULT 'active',
  target_date     date,
  success_metric  text,
  progress        jsonb NOT NULL DEFAULT '{}'::jsonb,
  owner_slack_user text,
  metadata        jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  deleted_at      timestamptz
);

CREATE INDEX IF NOT EXISTS goals_active_idx
  ON goals (status, horizon)
  WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS initiatives (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  goal_id         uuid REFERENCES goals (id),
  title           text NOT NULL,
  description     text,
  status          work_item_status NOT NULL DEFAULT 'ready',
  starts_on       date,
  ends_on         date,
  metadata        jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  deleted_at      timestamptz
);

CREATE TABLE IF NOT EXISTS work_items (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  goal_id         uuid REFERENCES goals (id),
  initiative_id   uuid REFERENCES initiatives (id),
  title           text NOT NULL,
  description     text,
  status          work_item_status NOT NULL DEFAULT 'backlog',
  priority        int NOT NULL DEFAULT 100,
  assignee_slack_user text,
  blocked_reason  text,
  source          text NOT NULL DEFAULT 'manual', -- manual | bot | lesson | pipeline | checkin
  source_ref_type text,
  source_ref_id   uuid,
  due_at          timestamptz,
  completed_at    timestamptz,
  metadata        jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  deleted_at      timestamptz
);

CREATE INDEX IF NOT EXISTS work_items_board_idx
  ON work_items (status, priority, due_at)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS work_items_assignee_idx
  ON work_items (assignee_slack_user, status)
  WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS work_checkins (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  week_start      date NOT NULL,
  author_slack_user text NOT NULL,
  actor_type      actor_type NOT NULL,
  done_summary    text,
  blocked_summary text,
  next_summary    text,
  payload         jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS work_checkins_week_idx
  ON work_checkins (week_start, created_at);

-- ——— Learning ledger extensions ———

CREATE TABLE IF NOT EXISTS learning_events (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind            learning_event_kind NOT NULL,
  lesson_id       uuid REFERENCES lessons (id),
  summary         text NOT NULL,
  actor_type      actor_type NOT NULL DEFAULT 'system',
  actor_ref       text,
  payload         jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS learning_events_created_idx
  ON learning_events (created_at DESC);
CREATE INDEX IF NOT EXISTS learning_events_lesson_idx
  ON learning_events (lesson_id, created_at);

CREATE TABLE IF NOT EXISTS lesson_applications (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lesson_id           uuid NOT NULL REFERENCES lessons (id),
  planning_session_id uuid REFERENCES planning_sessions (id),
  generation_id       uuid REFERENCES generations (id),
  decision_log_id     uuid REFERENCES decision_log (id),
  applied_at          timestamptz NOT NULL DEFAULT now(),
  outcome_linked_at   timestamptz,
  outcome_success     boolean,
  notes               text,
  payload             jsonb NOT NULL DEFAULT '{}'::jsonb
);

CREATE INDEX IF NOT EXISTS lesson_applications_lesson_idx
  ON lesson_applications (lesson_id, applied_at);

CREATE TABLE IF NOT EXISTS learning_contradictions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lesson_id       uuid NOT NULL REFERENCES lessons (id),
  status          contradiction_status NOT NULL DEFAULT 'open',
  claim_summary   text NOT NULL,
  counter_summary text NOT NULL,
  counter_ref_type text,
  counter_ref_id  uuid,
  resolution_notes text,
  resolved_at     timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS playbooks (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code            text NOT NULL UNIQUE,
  title           text NOT NULL,
  body            text NOT NULL,
  version         int NOT NULL DEFAULT 1,
  active          boolean NOT NULL DEFAULT true,
  metadata        jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS taste_snapshots (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  notes           text,
  dataset_export_id uuid REFERENCES dataset_exports (id),
  drive_path      text,
  metadata        jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now()
);

-- ——— Companion registers ———

CREATE TABLE IF NOT EXISTS open_questions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  question        text NOT NULL,
  context         text,
  status          open_question_status NOT NULL DEFAULT 'open',
  owner_slack_user text,
  due_at          timestamptz,
  decision_notes  text,
  decided_at      timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS ship_calendar_entries (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  planned_at      timestamptz NOT NULL,
  platform        text NOT NULL DEFAULT 'tiktok',
  title           text,
  status          text NOT NULL DEFAULT 'planned', -- planned | shipped | skipped
  post_id         uuid REFERENCES posts (id),
  work_item_id    uuid REFERENCES work_items (id),
  metadata        jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS ops_incidents (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  severity        text NOT NULL DEFAULT 'info', -- info | warn | critical
  source          text NOT NULL, -- bot | worker | watchdog | embed | soundcloud | runpod
  message         text NOT NULL,
  payload         jsonb NOT NULL DEFAULT '{}'::jsonb,
  work_item_id    uuid REFERENCES work_items (id),
  resolved_at     timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ops_incidents_open_idx
  ON ops_incidents (created_at DESC)
  WHERE resolved_at IS NULL;

CREATE TABLE IF NOT EXISTS cost_daily (
  day             date PRIMARY KEY,
  gpu_minutes     numeric(12, 2) NOT NULL DEFAULT 0,
  estimated_usd   numeric(12, 4) NOT NULL DEFAULT 0,
  session_count   int NOT NULL DEFAULT 0,
  notes           text,
  payload         jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now()
);

-- Seed north-star goal (idempotent by title)
INSERT INTO goals (title, description, horizon, status, target_date, success_metric)
SELECT
  'Texas festival / sold-out DFW headline by Dec 2027',
  'World Famous DJ main-stage path; EDC 2028 stretch. Gear 1 attention + Gear 2 owned sounds.',
  'north_star',
  'active',
  '2027-12-31',
  'Booked main-stage or sold-out DFW headline; owned-sound fan-video loop alive'
WHERE NOT EXISTS (
  SELECT 1 FROM goals WHERE horizon = 'north_star' AND deleted_at IS NULL
);
