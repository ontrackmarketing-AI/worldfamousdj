-- Legacy rows remain unverified until tied to an evidenced source generation.
ALTER TABLE official_sounds ADD COLUMN source_generation_id uuid REFERENCES generations(id);
CREATE INDEX official_sounds_source_generation_idx ON official_sounds(source_generation_id) WHERE source_generation_id IS NOT NULL;
CREATE UNIQUE INDEX official_sounds_verified_source_uq
 ON official_sounds (source_generation_id, owned_element_version_id, platform)
 WHERE source_generation_id IS NOT NULL AND deleted_at IS NULL;
