-- A scheduled occurrence is claimed once even if its job reaches a terminal state.
CREATE TABLE scheduler_occurrences (
  job_type text NOT NULL,
  idempotency_key text NOT NULL,
  claimed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (job_type, idempotency_key)
);
INSERT INTO scheduler_occurrences (job_type, idempotency_key)
SELECT DISTINCT job_type, idempotency_key FROM jobs
 WHERE actor_type = 'system' AND actor_id = 'wfdj-watchdog'
   AND idempotency_key IS NOT NULL
   AND payload ? 'scheduled_for'
ON CONFLICT DO NOTHING;
REVOKE ALL ON scheduler_occurrences FROM PUBLIC;
GRANT SELECT, INSERT ON scheduler_occurrences TO wfdj_app;
