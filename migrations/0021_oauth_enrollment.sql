-- One unresolved integration alert per provider/reason across workers and restarts.
CREATE UNIQUE INDEX ops_incidents_integration_open_uq ON ops_incidents (dedupe_key)
 WHERE dedupe_key LIKE 'integration:disabled:%' AND resolved_at IS NULL;
