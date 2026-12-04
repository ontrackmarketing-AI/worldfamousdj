-- Dedicated single-job trials are bound durably to one newly queued job.
-- wfdj_music has SELECT but no column UPDATE privilege for this binding.
ALTER TABLE gpu_sessions
  ADD COLUMN trial_target_job_id uuid REFERENCES jobs(id),
  ADD COLUMN trial_master_sha256 text,
  ADD COLUMN trial_source_event_id uuid REFERENCES source_events(id),
  ADD COLUMN trial_approval_ref_sha256 text,
  ADD COLUMN trial_image_ref text,
  ADD COLUMN trial_image_bytes bigint,
  ADD COLUMN trial_disk_gb integer,
  ADD COLUMN trial_disk_hourly_usd numeric(10,6),
  ADD COLUMN trial_release_safe boolean NOT NULL DEFAULT false,
  ADD COLUMN trial_scope_verified_at timestamptz,
  ADD CONSTRAINT gpu_trial_verified_target CHECK (trial_scope_verified_at IS NULL OR trial_target_job_id IS NOT NULL),
  ADD CONSTRAINT gpu_trial_binding_complete CHECK (
    (trial_target_job_id IS NULL AND trial_master_sha256 IS NULL AND trial_source_event_id IS NULL AND trial_approval_ref_sha256 IS NULL
      AND trial_image_ref IS NULL AND trial_image_bytes IS NULL AND trial_disk_gb IS NULL AND trial_disk_hourly_usd IS NULL)
    OR (trial_target_job_id IS NOT NULL AND trial_master_sha256 IS NOT NULL AND trial_master_sha256 ~ '^[0-9a-f]{64}$'
      AND trial_source_event_id IS NOT NULL AND trial_approval_ref_sha256 IS NOT NULL
      AND trial_approval_ref_sha256 ~ '^[0-9a-f]{64}$'
      AND trial_image_ref IS NOT NULL AND trial_image_ref ~ '^ghcr[.]io/ontrackmarketing-ai/wfdj-pro6000-qwen-dsh@sha256:[0-9a-f]{64}$'
      AND trial_image_bytes IS NOT NULL AND trial_image_bytes > 0
      AND trial_disk_gb IS NOT NULL AND trial_disk_gb BETWEEN 50 AND 250
      AND trial_disk_gb::bigint * 1000000000 >= trial_image_bytes + 10000000000
      AND trial_disk_hourly_usd IS NOT NULL AND trial_disk_hourly_usd >= 0)
  ),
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

CREATE UNIQUE INDEX gpu_trial_approval_once ON gpu_sessions (trial_approval_ref_sha256)
  WHERE trial_approval_ref_sha256 IS NOT NULL AND NOT trial_release_safe;

-- wfdj_music cannot read source_events. Expose only an exact-match boolean,
-- not source records, to the pod claim transaction.
CREATE FUNCTION public.trial_job_authorized(p_session uuid, p_job uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.gpu_sessions s
      JOIN public.jobs j ON j.id = s.trial_target_job_id
      JOIN public.songs song ON song.id::text = j.payload->>'song_id'
      JOIN public.source_events se ON se.id = s.trial_source_event_id AND se.song_id = song.id
        AND se.source_kind = 'slack_file' AND COALESCE(se.payload->>'file_id','') <> ''
      JOIN public.media_objects m ON m.owner_table = 'songs' AND m.owner_id = song.id
        AND m.kind = 'master' AND m.uri = song.master_uri AND m.sha256 = song.master_sha256
        AND m.bytes > 0 AND m.deleted_at IS NULL AND (m.expires_at IS NULL OR m.expires_at > now())
     WHERE s.id = p_session AND j.id = p_job
       AND s.trial_master_sha256 = '3d9a56da7ada30bc51a9033d7f39d529c2b5eeb16da24be08ec52948cae0d1e5'
       AND song.deleted_at IS NULL AND song.master_source = 'own_recording'
       AND song.master_sha256 = s.trial_master_sha256
       AND j.payload->>'master_sha256' = s.trial_master_sha256
       AND j.payload->>'master_uri' = song.master_uri
  )
$$;
REVOKE ALL ON FUNCTION public.trial_job_authorized(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.trial_job_authorized(uuid, uuid) TO wfdj_app, wfdj_music;
