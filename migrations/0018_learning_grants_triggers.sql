-- Forward migration 0018: learning/experiments columns, append-only triggers (6 tables),
-- complete REVOKE ALL + Grants Matrix across all 71 tables, RLS policies on 4 tables,
-- and missing FK indexes (WFDJ-PRD.md v2.1 §5.7)

-- ---------------------------------------------------------------------------
-- 1. Learning & experiment extensions
-- ---------------------------------------------------------------------------

ALTER TABLE lessons
  ADD COLUMN scope_genre_id           uuid REFERENCES genres (id),
  ADD COLUMN experiment_id            uuid REFERENCES experiments (id),
  ADD COLUMN rule_code                text,
  ADD COLUMN rule_patch               jsonb,
  ADD COLUMN supporting_post_count    int NOT NULL DEFAULT 0,
  ADD COLUMN distinct_weeks_confirmed int NOT NULL DEFAULT 0,
  ADD COLUMN last_confirmed_at        timestamptz,
  ADD COLUMN proposed_by              text;

ALTER TABLE lesson_applications
  ADD COLUMN confidence_applied_at timestamptz;

-- experiments.hypothesis already exists in 0004 (DB-2)
ALTER TABLE experiments
  ADD COLUMN control_variant_id uuid REFERENCES experiment_variants (id),
  ADD COLUMN scope_genre_id     uuid REFERENCES genres (id),
  ADD COLUMN lesson_id          uuid REFERENCES lessons (id);

ALTER TABLE experiment_variants
  ADD COLUMN plan_patch jsonb NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE experiment_assignments
  ADD CONSTRAINT exp_subject_chk
    CHECK (subject_type IN ('planning_session', 'generation', 'post'));

-- ---------------------------------------------------------------------------
-- 2. Append-only enforcement on all 6 append-only tables (AC12)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION wfdj_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'table % is append-only', TG_TABLE_NAME
    USING ERRCODE = '55000';
END $$;

CREATE TRIGGER feedback_events_ao
  BEFORE UPDATE OR DELETE OR TRUNCATE ON feedback_events
  FOR EACH STATEMENT EXECUTE FUNCTION wfdj_append_only();

CREATE TRIGGER decision_log_ao
  BEFORE UPDATE OR DELETE OR TRUNCATE ON decision_log
  FOR EACH STATEMENT EXECUTE FUNCTION wfdj_append_only();

CREATE TRIGGER post_stat_snapshots_ao
  BEFORE UPDATE OR DELETE OR TRUNCATE ON post_stat_snapshots
  FOR EACH STATEMENT EXECUTE FUNCTION wfdj_append_only();

CREATE TRIGGER provenance_events_ao
  BEFORE UPDATE OR DELETE OR TRUNCATE ON provenance_events
  FOR EACH STATEMENT EXECUTE FUNCTION wfdj_append_only();

CREATE TRIGGER learning_events_ao
  BEFORE UPDATE OR DELETE OR TRUNCATE ON learning_events
  FOR EACH STATEMENT EXECUTE FUNCTION wfdj_append_only();

CREATE TRIGGER collab_events_ao
  BEFORE UPDATE OR DELETE OR TRUNCATE ON collab_events
  FOR EACH STATEMENT EXECUTE FUNCTION wfdj_append_only();

-- ---------------------------------------------------------------------------
-- 3. Ensure schema_migrations exists so grants apply cleanly even under raw psql
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS schema_migrations (
  version    text        PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now(),
  checksum   text        NOT NULL
);

-- ---------------------------------------------------------------------------
-- 4. Revoke defaults & lock down schema DDL (AC7)
-- ---------------------------------------------------------------------------

REVOKE CREATE ON SCHEMA public FROM PUBLIC, wfdj_app, wfdj_music, wfdj_readonly;
GRANT USAGE ON SCHEMA public TO wfdj_app, wfdj_music, wfdj_readonly;

REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC, wfdj_app, wfdj_music, wfdj_readonly;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC, wfdj_app, wfdj_music, wfdj_readonly;

GRANT EXECUTE ON FUNCTION max_runtime_sec(text), stall_sec(text)
  TO wfdj_app, wfdj_music, wfdj_readonly;

-- ---------------------------------------------------------------------------
-- 5. Complete Grants Matrix (every table in 0001-0018 + schema_migrations)
-- ---------------------------------------------------------------------------

-- 5a. Append-only six: feedback_events, decision_log, post_stat_snapshots,
--     provenance_events, learning_events, collab_events
GRANT SELECT, INSERT ON TABLE
  feedback_events,
  decision_log,
  post_stat_snapshots,
  provenance_events,
  learning_events,
  collab_events
  TO wfdj_app;

GRANT SELECT, INSERT ON TABLE
  decision_log,
  provenance_events
  TO wfdj_music;

GRANT SELECT ON TABLE
  feedback_events,
  decision_log,
  post_stat_snapshots,
  provenance_events,
  learning_events,
  collab_events
  TO wfdj_readonly;

-- 5b. service_heartbeats (RLS-scoped for wfdj_music)
GRANT SELECT, INSERT, UPDATE ON TABLE service_heartbeats TO wfdj_app, wfdj_music;
GRANT SELECT ON TABLE service_heartbeats TO wfdj_readonly;

-- 5c. jobs (column-restricted UPDATE + RLS run_on = 'runpod' for wfdj_music)
GRANT SELECT, INSERT, UPDATE ON TABLE jobs TO wfdj_app;
GRANT SELECT ON TABLE jobs TO wfdj_music, wfdj_readonly;
GRANT UPDATE (
  status,
  claimed_by,
  claimed_at,
  attempts,
  run_after,
  lease_expires_at,
  heartbeat_at,
  progress_at,
  progress_note,
  deadline_at,
  result,
  error_message,
  fail_reason,
  finished_at,
  updated_at,
  gpu_session_id
) ON TABLE jobs TO wfdj_music;

-- 5d. gpu_sessions (column-restricted UPDATE for wfdj_music)
GRANT SELECT, INSERT, UPDATE ON TABLE gpu_sessions TO wfdj_app;
GRANT SELECT ON TABLE gpu_sessions TO wfdj_music, wfdj_readonly;
GRANT UPDATE (
  vllm_ready_at,
  reaper_ready_at,
  pod_heartbeat_at,
  last_activity_at,
  meta
) ON TABLE gpu_sessions TO wfdj_music;

-- 5e. songs (column-restricted UPDATE for wfdj_music; progression_status excluded -> AC14)
GRANT SELECT, INSERT, UPDATE ON TABLE songs TO wfdj_app;
GRANT SELECT ON TABLE songs TO wfdj_music, wfdj_readonly;
GRANT UPDATE (
  hydration_status,
  hydration_error,
  bpm,
  bpm_confidence,
  musical_key,
  camelot,
  key_confidence,
  duration_ms,
  loudness_lufs,
  metadata,
  updated_at
) ON TABLE songs TO wfdj_music;

-- 5f. Song analysis children (full CRUD for app & music; read-only for readonly)
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  song_beatgrids,
  song_stems,
  song_sections,
  song_chords,
  song_lyrics,
  song_melodies,
  hook_candidates
  TO wfdj_app, wfdj_music;

GRANT SELECT ON TABLE
  song_beatgrids,
  song_stems,
  song_sections,
  song_chords,
  song_lyrics,
  song_melodies,
  hook_candidates
  TO wfdj_readonly;

-- 5g. song_highlights
GRANT SELECT, INSERT, UPDATE ON TABLE song_highlights TO wfdj_app;
GRANT SELECT ON TABLE song_highlights TO wfdj_music, wfdj_readonly;

-- 5h. library_assets (column-restricted UPDATE for wfdj_music)
GRANT SELECT, INSERT, UPDATE ON TABLE library_assets TO wfdj_app;
GRANT SELECT ON TABLE library_assets TO wfdj_music, wfdj_readonly;
GRANT UPDATE (
  storage_uri,
  inst_storage_uri,
  snapped_start_ms,
  snapped_end_ms,
  bpm,
  camelot,
  bars,
  stem_type,
  mix_setup,
  audio_ready,
  updated_at
) ON TABLE library_assets TO wfdj_music;

-- 5i. media_objects
GRANT SELECT, INSERT, UPDATE ON TABLE media_objects TO wfdj_app;
GRANT SELECT, INSERT ON TABLE media_objects TO wfdj_music;
GRANT SELECT ON TABLE media_objects TO wfdj_readonly;

-- 5j. planning_sessions
GRANT SELECT, INSERT, UPDATE ON TABLE planning_sessions TO wfdj_app;
GRANT SELECT ON TABLE planning_sessions TO wfdj_music, wfdj_readonly;

-- 5k. generations (column-restricted UPDATE + RLS for wfdj_music; cannot INSERT or set 'approved' -> AC7)
GRANT SELECT, INSERT, UPDATE ON TABLE generations TO wfdj_app;
GRANT SELECT ON TABLE generations TO wfdj_music, wfdj_readonly;
GRANT UPDATE (
  status,
  template_rpp,
  project_uri,
  premaster_uri,
  master_club_uri,
  master_stream_uri,
  stems_export_uri,
  bpm,
  camelot,
  bars,
  drop_start_ms,
  caption_text,
  hook_text,
  qa_report,
  render_attempts,
  commercial_track,
  error_message,
  updated_at
) ON TABLE generations TO wfdj_music;

-- 5l. clip_elements (RLS-scoped to active runpod job for wfdj_music)
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE clip_elements TO wfdj_app, wfdj_music;
GRANT SELECT ON TABLE clip_elements TO wfdj_readonly;

-- 5m. tool_gate_requests (pod inserts & polls; app reads & decides)
GRANT SELECT, UPDATE ON TABLE tool_gate_requests TO wfdj_app;
GRANT SELECT, INSERT ON TABLE tool_gate_requests TO wfdj_music;
GRANT SELECT ON TABLE tool_gate_requests TO wfdj_readonly;

-- 5n. ops_incidents
GRANT SELECT, INSERT, UPDATE ON TABLE ops_incidents TO wfdj_app;
GRANT SELECT, INSERT ON TABLE ops_incidents TO wfdj_music;
GRANT SELECT ON TABLE ops_incidents TO wfdj_readonly;

-- 5o. Embeddings & RAG (wfdj_music: none; wfdj_readonly: S except embeddings -> AC11)
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  embedding_registry,
  embeddings,
  retrieval_documents,
  embedding_models
  TO wfdj_app;

GRANT SELECT ON TABLE
  embedding_registry,
  retrieval_documents,
  embedding_models
  TO wfdj_readonly;

-- 5p. Knowledge, rules, genres, owned elements, experiments (wfdj_app: S,I,U; wfdj_music & readonly: S)
GRANT SELECT, INSERT, UPDATE ON TABLE
  rules,
  genres,
  genre_cards,
  genre_bridges,
  lessons,
  playbooks,
  owned_elements,
  owned_element_versions,
  official_sounds,
  experiments,
  experiment_variants,
  experiment_assignments
  TO wfdj_app;

GRANT SELECT ON TABLE
  rules,
  genres,
  genre_cards,
  genre_bridges,
  lessons,
  playbooks,
  owned_elements,
  owned_element_versions,
  official_sounds,
  experiments,
  experiment_variants,
  experiment_assignments
  TO wfdj_music, wfdj_readonly;

-- 5q. OAuth tokens & SoundCloud accounts (wfdj_app only; wfdj_music & wfdj_readonly: NONE -> AC7, AC11)
GRANT SELECT, INSERT, UPDATE ON TABLE
  oauth_tokens,
  soundcloud_accounts
  TO wfdj_app;

-- 5r. Ingest & Slack tables (wfdj_app: S,I,U; wfdj_music: NONE -> AC7; wfdj_readonly: S)
GRANT SELECT, INSERT, UPDATE ON TABLE
  source_events,
  soundcloud_playlist_tracks,
  slack_messages,
  slack_ingest_items,
  rubric_responses,
  rubric_grades
  TO wfdj_app;

GRANT SELECT ON TABLE
  source_events,
  soundcloud_playlist_tracks,
  slack_messages,
  slack_ingest_items,
  rubric_responses,
  rubric_grades
  TO wfdj_readonly;

-- 5s. Remaining control-plane, publishing, learning, work-ledger, export & stub tables
--     (wfdj_app: S,I,U; wfdj_music: NONE; wfdj_readonly: S)
GRANT SELECT, INSERT, UPDATE ON TABLE
  budget_overrides,
  cost_daily,
  posts,
  post_scores,
  releases,
  decision_outcomes,
  lesson_evidence,
  lesson_applications,
  learning_contradictions,
  learning_metrics_daily,
  open_questions,
  ship_calendar_entries,
  goals,
  initiatives,
  work_items,
  work_checkins,
  dataset_exports,
  taste_snapshots,
  judges,
  trend_snapshots,
  shopping_list_items
  TO wfdj_app;

GRANT SELECT ON TABLE
  budget_overrides,
  cost_daily,
  posts,
  post_scores,
  releases,
  decision_outcomes,
  lesson_evidence,
  lesson_applications,
  learning_contradictions,
  learning_metrics_daily,
  open_questions,
  ship_calendar_entries,
  goals,
  initiatives,
  work_items,
  work_checkins,
  dataset_exports,
  taste_snapshots,
  judges,
  trend_snapshots,
  shopping_list_items
  TO wfdj_readonly;

-- 5t. schema_migrations (wfdj_app & wfdj_readonly: S; wfdj_music: NONE)
GRANT SELECT ON TABLE schema_migrations TO wfdj_app, wfdj_readonly;

-- ---------------------------------------------------------------------------
-- 6. Row-Level Security on service_heartbeats, jobs, generations, clip_elements
-- ---------------------------------------------------------------------------

-- service_heartbeats
ALTER TABLE service_heartbeats ENABLE ROW LEVEL SECURITY;

CREATE POLICY service_heartbeats_app_all ON service_heartbeats
  FOR ALL TO wfdj_app
  USING (true)
  WITH CHECK (true);

CREATE POLICY service_heartbeats_readonly_select ON service_heartbeats
  FOR SELECT TO wfdj_readonly
  USING (true);

CREATE POLICY service_heartbeats_music_rw ON service_heartbeats
  FOR ALL TO wfdj_music
  USING (service = 'wfdj-pod-worker')
  WITH CHECK (service = 'wfdj-pod-worker');

-- jobs
ALTER TABLE jobs ENABLE ROW LEVEL SECURITY;

CREATE POLICY jobs_app_all ON jobs
  FOR ALL TO wfdj_app
  USING (true)
  WITH CHECK (true);

CREATE POLICY jobs_readonly_select ON jobs
  FOR SELECT TO wfdj_readonly
  USING (true);

CREATE POLICY jobs_music_select ON jobs
  FOR SELECT TO wfdj_music
  USING (run_on = 'runpod');

CREATE POLICY jobs_music_update ON jobs
  FOR UPDATE TO wfdj_music
  USING (run_on = 'runpod')
  WITH CHECK (run_on = 'runpod');

-- generations (uses jobs.run_on = 'runpod', NOT claimed_by)
ALTER TABLE generations ENABLE ROW LEVEL SECURITY;

CREATE POLICY generations_app_all ON generations
  FOR ALL TO wfdj_app
  USING (true)
  WITH CHECK (true);

CREATE POLICY generations_readonly_select ON generations
  FOR SELECT TO wfdj_readonly
  USING (true);

CREATE POLICY generations_music_select ON generations
  FOR SELECT TO wfdj_music
  USING (true);

CREATE POLICY generations_music_update ON generations
  FOR UPDATE TO wfdj_music
  USING (
    EXISTS (
      SELECT 1
        FROM jobs j
       WHERE j.id = generations.job_id
         AND j.run_on = 'runpod'
    )
    AND status NOT IN ('approved', 'rejected', 'cancelled')
  )
  WITH CHECK (
    EXISTS (
      SELECT 1
        FROM jobs j
       WHERE j.id = generations.job_id
         AND j.run_on = 'runpod'
    )
    AND status IN ('running', 'succeeded', 'qa_failed', 'failed')
  );

-- clip_elements (scoped to generations owned by an active runpod job)
ALTER TABLE clip_elements ENABLE ROW LEVEL SECURITY;

CREATE POLICY clip_elements_app_all ON clip_elements
  FOR ALL TO wfdj_app
  USING (true)
  WITH CHECK (true);

CREATE POLICY clip_elements_readonly_select ON clip_elements
  FOR SELECT TO wfdj_readonly
  USING (true);

CREATE POLICY clip_elements_music_rw ON clip_elements
  FOR ALL TO wfdj_music
  USING (
    EXISTS (
      SELECT 1
        FROM generations g
        JOIN jobs j ON j.id = g.job_id
       WHERE g.id = clip_elements.generation_id
         AND j.run_on = 'runpod'
         AND j.status IN ('claimed', 'running')
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1
        FROM generations g
        JOIN jobs j ON j.id = g.job_id
       WHERE g.id = clip_elements.generation_id
         AND j.run_on = 'runpod'
         AND j.status IN ('claimed', 'running')
    )
  );

-- ---------------------------------------------------------------------------
-- 7. Missing FK indexes across 0002-0018 (IF NOT EXISTS)
-- ---------------------------------------------------------------------------

-- 0002
CREATE INDEX IF NOT EXISTS genres_parent_idx
  ON genres (parent_id) WHERE parent_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS genre_bridges_to_idx
  ON genre_bridges (to_genre_id);
CREATE INDEX IF NOT EXISTS songs_primary_genre_idx
  ON songs (primary_genre_id) WHERE primary_genre_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS song_melodies_song_idx
  ON song_melodies (song_id);
CREATE INDEX IF NOT EXISTS song_lyrics_song_idx
  ON song_lyrics (song_id);
CREATE INDEX IF NOT EXISTS hook_candidates_song_idx
  ON hook_candidates (song_id);

-- 0003
CREATE INDEX IF NOT EXISTS generations_planning_session_idx
  ON generations (planning_session_id) WHERE planning_session_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS generations_parent_song_idx
  ON generations (parent_song_id) WHERE parent_song_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS generations_parent_gen_idx
  ON generations (parent_generation_id) WHERE parent_generation_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS decision_log_job_idx
  ON decision_log (job_id) WHERE job_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS decision_outcomes_post_idx
  ON decision_outcomes (post_id) WHERE post_id IS NOT NULL;

-- 0004
CREATE INDEX IF NOT EXISTS feedback_events_song_idx
  ON feedback_events (song_id) WHERE song_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS experiment_assignments_variant_idx
  ON experiment_assignments (variant_id);

-- 0005
CREATE INDEX IF NOT EXISTS owned_element_versions_gen_idx
  ON owned_element_versions (generation_id) WHERE generation_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS official_sounds_oev_idx
  ON official_sounds (owned_element_version_id) WHERE owned_element_version_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS releases_official_sound_idx
  ON releases (official_sound_id) WHERE official_sound_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS releases_owned_element_idx
  ON releases (owned_element_id) WHERE owned_element_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS releases_generation_idx
  ON releases (generation_id) WHERE generation_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS clip_elements_song_idx
  ON clip_elements (song_id) WHERE song_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS clip_elements_asset_idx
  ON clip_elements (library_asset_id) WHERE library_asset_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS posts_clip_element_idx
  ON posts (clip_element_id) WHERE clip_element_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS posts_official_sound_idx
  ON posts (official_sound_id) WHERE official_sound_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS post_stat_snapshots_sound_idx
  ON post_stat_snapshots (official_sound_id, captured_at) WHERE official_sound_id IS NOT NULL;

-- 0006 & 0017
CREATE INDEX IF NOT EXISTS retrieval_documents_registry_idx
  ON retrieval_documents (registry_id) WHERE registry_id IS NOT NULL;

-- 0007 & 0014
CREATE INDEX IF NOT EXISTS slack_ingest_items_msg_idx
  ON slack_ingest_items (slack_message_id);
CREATE INDEX IF NOT EXISTS slack_ingest_items_song_idx
  ON slack_ingest_items (song_id) WHERE song_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS slack_ingest_items_gen_idx
  ON slack_ingest_items (generation_id) WHERE generation_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS rubric_responses_ingest_idx
  ON rubric_responses (slack_ingest_item_id);
CREATE INDEX IF NOT EXISTS rubric_grades_feedback_idx
  ON rubric_grades (feedback_event_id) WHERE feedback_event_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS jobs_parent_idx
  ON jobs (parent_job_id) WHERE parent_job_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS tool_gate_requests_job_idx
  ON tool_gate_requests (job_id);
CREATE INDEX IF NOT EXISTS tool_gate_requests_gen_idx
  ON tool_gate_requests (generation_id) WHERE generation_id IS NOT NULL;

-- 0008
CREATE INDEX IF NOT EXISTS shopping_list_items_song_idx
  ON shopping_list_items (song_id) WHERE song_id IS NOT NULL;

-- 0010 & 0015
CREATE INDEX IF NOT EXISTS sc_playlist_tracks_acct_idx
  ON soundcloud_playlist_tracks (soundcloud_account_id);
CREATE INDEX IF NOT EXISTS sc_playlist_tracks_song_idx
  ON soundcloud_playlist_tracks (song_id) WHERE song_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS source_events_playlist_track_idx
  ON source_events (playlist_track_id) WHERE playlist_track_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS source_events_ingest_item_idx
  ON source_events (slack_ingest_item_id) WHERE slack_ingest_item_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS song_highlights_feedback_idx
  ON song_highlights (feedback_event_id) WHERE feedback_event_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS library_assets_highlight_idx
  ON library_assets (song_highlight_id) WHERE song_highlight_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS library_assets_feedback_idx
  ON library_assets (feedback_event_id) WHERE feedback_event_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS library_assets_oev_idx
  ON library_assets (owned_element_version_id) WHERE owned_element_version_id IS NOT NULL;

-- 0012, 0014, 0016 & 0018
CREATE INDEX IF NOT EXISTS initiatives_goal_idx
  ON initiatives (goal_id) WHERE goal_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS work_items_goal_idx
  ON work_items (goal_id) WHERE goal_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS work_items_initiative_idx
  ON work_items (initiative_id) WHERE initiative_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS lesson_applications_session_idx
  ON lesson_applications (planning_session_id) WHERE planning_session_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS lesson_applications_gen_idx
  ON lesson_applications (generation_id) WHERE generation_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS lesson_applications_decision_idx
  ON lesson_applications (decision_log_id) WHERE decision_log_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS learning_contradictions_lesson_idx
  ON learning_contradictions (lesson_id);
CREATE INDEX IF NOT EXISTS taste_snapshots_export_idx
  ON taste_snapshots (dataset_export_id) WHERE dataset_export_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS ship_calendar_entries_post_idx
  ON ship_calendar_entries (post_id) WHERE post_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS ship_calendar_entries_work_item_idx
  ON ship_calendar_entries (work_item_id) WHERE work_item_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS ops_incidents_work_item_idx
  ON ops_incidents (work_item_id) WHERE work_item_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS ops_incidents_gpu_session_idx
  ON ops_incidents (gpu_session_id) WHERE gpu_session_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS ops_incidents_job_idx
  ON ops_incidents (job_id) WHERE job_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS planning_sessions_job_idx
  ON planning_sessions (job_id) WHERE job_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS planning_sessions_experiment_idx
  ON planning_sessions (experiment_id) WHERE experiment_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS lessons_scope_genre_idx
  ON lessons (scope_genre_id) WHERE scope_genre_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS lessons_experiment_idx
  ON lessons (experiment_id) WHERE experiment_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS experiments_scope_genre_idx
  ON experiments (scope_genre_id) WHERE scope_genre_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS experiments_lesson_idx
  ON experiments (lesson_id) WHERE lesson_id IS NOT NULL;
