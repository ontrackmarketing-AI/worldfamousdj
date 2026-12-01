-- wfdj:no-transaction
-- Forward migration 0013: extend enums (WFDJ-PRD.md v2.1 §5.3) and assert database roles exist (§5.7)
-- NOTE: Must run outside an explicit transaction block because PostgreSQL requires
-- ALTER TYPE ... ADD VALUE to commit outside multi-statement DDL transactions in all versions.

-- ---------------------------------------------------------------------------
-- 1. Extend 7 existing enums (idempotent via IF NOT EXISTS)
-- ---------------------------------------------------------------------------

-- job_status
ALTER TYPE job_status ADD VALUE IF NOT EXISTS 'dead_letter';

-- gpu_session_status
ALTER TYPE gpu_session_status ADD VALUE IF NOT EXISTS 'draining';

-- gpu_stop_reason
ALTER TYPE gpu_stop_reason ADD VALUE IF NOT EXISTS 'orphan_reconcile';
ALTER TYPE gpu_stop_reason ADD VALUE IF NOT EXISTS 'stockout';
ALTER TYPE gpu_stop_reason ADD VALUE IF NOT EXISTS 'budget_cap';
ALTER TYPE gpu_stop_reason ADD VALUE IF NOT EXISTS 'pod_guard';
ALTER TYPE gpu_stop_reason ADD VALUE IF NOT EXISTS 'provision_timeout';

-- progression_status
ALTER TYPE progression_status ADD VALUE IF NOT EXISTS 'pending_curator';
ALTER TYPE progression_status ADD VALUE IF NOT EXISTS 'archived';

-- generation_status
ALTER TYPE generation_status ADD VALUE IF NOT EXISTS 'qa_failed';
ALTER TYPE generation_status ADD VALUE IF NOT EXISTS 'awaiting_grade';
ALTER TYPE generation_status ADD VALUE IF NOT EXISTS 'approved';
ALTER TYPE generation_status ADD VALUE IF NOT EXISTS 'rejected';

-- lesson_status
ALTER TYPE lesson_status ADD VALUE IF NOT EXISTS 'challenged';

-- library_asset_kind
ALTER TYPE library_asset_kind ADD VALUE IF NOT EXISTS 'vocal';
ALTER TYPE library_asset_kind ADD VALUE IF NOT EXISTS 'fx';
ALTER TYPE library_asset_kind ADD VALUE IF NOT EXISTS 'preset';
ALTER TYPE library_asset_kind ADD VALUE IF NOT EXISTS 'owned_element';

-- ---------------------------------------------------------------------------
-- 2. Role existence check (passwords live in 1Password / ops runbook, never in SQL)
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  missing_roles text[];
BEGIN
  SELECT array_agg(r ORDER BY r)
    INTO missing_roles
    FROM unnest(ARRAY['wfdj_app', 'wfdj_music', 'wfdj_readonly']) AS r
   WHERE NOT EXISTS (
     SELECT 1 FROM pg_roles WHERE rolname = r
   );

  IF missing_roles IS NOT NULL THEN
    RAISE EXCEPTION
      'Required database role(s) missing: %. Provision wfdj_app, wfdj_music, and wfdj_readonly (LOGIN, NOINHERIT, NOCREATEDB, NOCREATEROLE) via Neon console/CLI or local docker-compose init before applying migrations 0013-0018. See WFDJ-PRD.md §5.7 and the ops runbook.',
      array_to_string(missing_roles, ', ')
      USING ERRCODE = '42704';
  END IF;
END $$;
