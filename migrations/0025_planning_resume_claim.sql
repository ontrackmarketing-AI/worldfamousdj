ALTER TABLE planning_sessions DROP CONSTRAINT planning_status_chk;
ALTER TABLE planning_sessions ADD CONSTRAINT planning_status_chk
 CHECK (status IN ('open', 'blocked_unanswerable', 'awaiting_confirm', 'resuming', 'planned', 'closed', 'cancelled'));
