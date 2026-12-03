/** SQL predicates use only static aliases supplied by this module. */
export const SOUND_EDIT_SOURCE_PREDICATE = `
  source.gear = 2
  AND source.status IN ('succeeded', 'awaiting_grade', 'approved')
  AND source.deleted_at IS NULL
  AND source.commercial_track = 'commercial_clear'
  AND source.duration_ms BETWEEN 62000 AND 90000
  AND source.master_stream_uri IS NOT NULL AND source.master_stream_uri <> ''
  AND EXISTS (SELECT 1 FROM media_objects source_media
              WHERE source_media.uri = source.master_stream_uri AND source_media.kind = 'master_stream'
                AND source_media.owner_table = 'generations' AND source_media.owner_id = source.id
                AND source_media.deleted_at IS NULL AND source_media.bytes > 0
                AND source_media.sha256 ~ '^[0-9a-fA-F]{64}$')
  AND EXISTS (SELECT 1 FROM planning_sessions sp WHERE sp.id = source.planning_session_id
              AND sp.plan->>'workflow' = 'sound_edit')
  AND EXISTS (SELECT 1 FROM owned_element_versions ov WHERE ov.id = target_oev.id
              AND ov.commercial_track = 'commercial_clear' AND NULLIF(trim(ov.originality_attested_by), '') IS NOT NULL
              AND ov.originality_attested_at IS NOT NULL)
  AND EXISTS (SELECT 1 FROM clip_elements own_ce WHERE own_ce.generation_id = source.id
              AND own_ce.role = 'owned' AND own_ce.owned_element_version_id = target_oev.id
              AND own_ce.commercial_track = 'commercial_clear')
  AND NOT EXISTS (
    SELECT 1 FROM clip_elements bad_ce
    LEFT JOIN library_assets la ON la.id = bad_ce.library_asset_id
    LEFT JOIN owned_element_versions bad_oev ON bad_oev.id = bad_ce.owned_element_version_id
    WHERE bad_ce.generation_id = source.id AND
      (bad_ce.role = 'borrowed' OR bad_ce.commercial_track IS DISTINCT FROM 'commercial_clear'
       OR (bad_ce.library_asset_id IS NOT NULL AND la.commercial_track IS DISTINCT FROM 'commercial_clear')
       OR (bad_ce.owned_element_version_id IS NOT NULL AND bad_oev.commercial_track IS DISTINCT FROM 'commercial_clear'))
  )`;
