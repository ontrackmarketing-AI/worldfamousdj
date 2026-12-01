-- RunPod music GPU session tracking (PRO 6000 / Qwen FP8+MTP)
-- Source of truth for /music start|stop idle watchdog + billing audit

DO $$ BEGIN
  CREATE TYPE gpu_session_status AS ENUM (
    'starting',
    'on',
    'stopping',
    'off',
    'failed'
  );
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE gpu_stop_reason AS ENUM (
    'manual',
    'idle',
    'hard_cap',
    'nightly_force',
    'health_fail',
    'error'
  );
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS gpu_sessions (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider            text NOT NULL DEFAULT 'runpod',
  pod_id              text,
  template_id         text,
  gpu_type            text NOT NULL DEFAULT 'NVIDIA RTX PRO 6000',
  status              gpu_session_status NOT NULL DEFAULT 'starting',
  started_by_slack_user text,
  started_at          timestamptz NOT NULL DEFAULT now(),
  last_activity_at    timestamptz NOT NULL DEFAULT now(),
  stopped_at          timestamptz,
  stop_reason         gpu_stop_reason,
  idle_minutes        int NOT NULL DEFAULT 20,
  hard_cap_minutes    int NOT NULL DEFAULT 240,
  endpoint_base_url   text,
  estimated_cost_usd  numeric(10, 4),
  meta                jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS gpu_sessions_status_idx
  ON gpu_sessions (status, last_activity_at);

CREATE INDEX IF NOT EXISTS gpu_sessions_pod_idx
  ON gpu_sessions (pod_id)
  WHERE pod_id IS NOT NULL;

-- Link jobs to the session that ran them
ALTER TABLE jobs
  ADD COLUMN IF NOT EXISTS gpu_session_id uuid REFERENCES gpu_sessions (id);

CREATE INDEX IF NOT EXISTS jobs_gpu_session_idx
  ON jobs (gpu_session_id)
  WHERE gpu_session_id IS NOT NULL;
