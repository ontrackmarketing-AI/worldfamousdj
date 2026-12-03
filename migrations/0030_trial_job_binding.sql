-- Dedicated single-job trials are bound durably to one newly queued job.
-- wfdj_music has SELECT but no column UPDATE privilege for this binding.
ALTER TABLE gpu_sessions
  ADD COLUMN trial_target_job_id uuid REFERENCES jobs(id),
  ADD COLUMN trial_release_safe boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT gpu_trial_release_safe CHECK (
    NOT trial_release_safe OR (trial_target_job_id IS NOT NULL AND status = 'failed' AND pod_id IS NULL)
  ),
  ADD CONSTRAINT gpu_trial_hard_cap CHECK (
    trial_target_job_id IS NULL OR (
      hard_cap_minutes BETWEEN 1 AND 30 AND hard_cap_at IS NOT NULL AND started_at IS NOT NULL
      AND hard_cap_at <= started_at + interval '30 minutes'
    )
  );

CREATE UNIQUE INDEX gpu_trial_target_once ON gpu_sessions (trial_target_job_id)
  WHERE trial_target_job_id IS NOT NULL AND NOT trial_release_safe;
