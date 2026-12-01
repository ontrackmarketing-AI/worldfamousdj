-- Forward migration 0015: hydration_status, songs & library_assets audio columns,
-- song_beatgrids, song_stems, media_objects, oauth_tokens, SoundCloud token cleanup
-- (WFDJ-PRD.md v2.1 §5.5)

CREATE TYPE hydration_status AS ENUM (
  'metadata_only',
  'awaiting_deconstruct',
  'deconstructing',
  'hydrated',
  'failed'
);

-- source_url, musical_key, camelot, bpm, duration_ms already exist in 0002
ALTER TABLE songs
  ADD COLUMN hydration_status hydration_status NOT NULL DEFAULT 'metadata_only',
  ADD COLUMN hydration_error  text,
  ADD COLUMN master_uri       text,
  ADD COLUMN master_sha256    text,
  ADD COLUMN master_source    text
    CHECK (master_source IN ('beatport', 'bandcamp', 'dj_pool', 'own_recording', 'other')),
  ADD COLUMN loudness_lufs    numeric(5,2),
  ADD COLUMN key_confidence   numeric(4,3),
  ADD COLUMN bpm_confidence   numeric(4,3),
  ADD COLUMN archived_at      timestamptz;

CREATE UNIQUE INDEX songs_source_url_uq
  ON songs (source_url)
  WHERE source_url IS NOT NULL AND deleted_at IS NULL;

CREATE UNIQUE INDEX songs_master_sha_uq
  ON songs (master_sha256)
  WHERE master_sha256 IS NOT NULL AND deleted_at IS NULL;

CREATE TABLE song_beatgrids (
  song_id           uuid PRIMARY KEY REFERENCES songs (id) ON DELETE CASCADE,
  bpm               numeric(6,2) NOT NULL,
  alt_bpm           numeric(6,2),
  beats_ms          int[]        NOT NULL,
  downbeats_ms      int[]        NOT NULL,
  beat_positions    smallint[]   NOT NULL,
  time_sig          text         NOT NULL DEFAULT '4/4',
  analyzer_versions jsonb        NOT NULL,
  created_at        timestamptz  NOT NULL DEFAULT now(),
  updated_at        timestamptz  NOT NULL DEFAULT now()
);

-- Sections, chords, lyrics stay in 0002 child tables (song_lyrics.words & language already exist in 0002).
ALTER TABLE song_sections
  ADD COLUMN source text NOT NULL DEFAULT 'allin1'
    CHECK (source IN ('allin1', 'drop_heuristic', 'human'));

CREATE INDEX song_sections_song_idx ON song_sections (song_id, start_ms);
CREATE INDEX song_chords_song_idx   ON song_chords (song_id, start_ms);

CREATE TABLE song_stems (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  song_id     uuid NOT NULL REFERENCES songs (id) ON DELETE CASCADE,
  stem_type   text NOT NULL
    CHECK (stem_type IN ('vocals', 'instrumental', 'drums', 'bass', 'other')),
  storage_uri text NOT NULL,
  model_used  text NOT NULL,
  sample_rate int  NOT NULL DEFAULT 44100,
  bit_depth   int  NOT NULL DEFAULT 24,
  lufs        numeric(5,2),
  sha256      text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (song_id, stem_type)
);

ALTER TABLE library_assets
  ALTER COLUMN song_id DROP NOT NULL,
  ADD COLUMN commercial_track         commercial_track NOT NULL DEFAULT 'unknown',
  ADD COLUMN stem_type                text
    CHECK (stem_type IN ('vocals', 'instrumental', 'drums', 'bass', 'other', 'full')),
  ADD COLUMN storage_uri              text,
  ADD COLUMN inst_storage_uri         text,
  ADD COLUMN bpm                      numeric(6,2),
  ADD COLUMN camelot                  text,
  ADD COLUMN bars                     int,
  ADD COLUMN snapped_start_ms         int,
  ADD COLUMN snapped_end_ms           int,
  ADD COLUMN audio_ready              boolean NOT NULL DEFAULT false,
  ADD COLUMN owned_element_version_id uuid REFERENCES owned_element_versions (id),
  ADD COLUMN preset_ref               jsonb,
  ADD COLUMN licence_note             text;

CREATE INDEX library_assets_ready_idx
  ON library_assets (kind)
  WHERE active AND audio_ready;

CREATE TABLE media_objects (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  uri          text   NOT NULL UNIQUE,
  sha256       text   NOT NULL,
  bytes        bigint NOT NULL,
  kind         text   NOT NULL
    CHECK (kind IN (
      'master', 'stem', 'slice', 'project', 'premaster', 'master_club',
      'master_stream', 'stems_export', 'video', 'broll', 'screenshot',
      'dataset', 'reference', 'backup'
    )),
  owner_table  text        NOT NULL,
  owner_id     uuid,
  uploaded_by  text        NOT NULL,
  metadata     jsonb       NOT NULL DEFAULT '{}'::jsonb,
  last_used_at timestamptz,
  expires_at   timestamptz,
  deleted_at   timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX media_objects_owner_idx
  ON media_objects (owner_table, owner_id);

CREATE INDEX media_objects_expiry_idx
  ON media_objects (expires_at)
  WHERE deleted_at IS NULL AND expires_at IS NOT NULL;

CREATE TABLE oauth_tokens (
  provider           text PRIMARY KEY
    CHECK (provider IN ('soundcloud', 'tiktok', 'instagram', 'youtube', 'mixcloud')),
  access_token_enc   bytea NOT NULL,
  refresh_token_enc  bytea,
  access_expires_at  timestamptz,
  refresh_expires_at timestamptz,
  scopes             text,
  account_ref        text,
  last_refresh_at    timestamptz,
  last_error         text,
  updated_at         timestamptz NOT NULL DEFAULT now()
);

-- Plaintext tokens removed from soundcloud_accounts; stored AES-256-GCM encrypted in oauth_tokens
ALTER TABLE soundcloud_accounts
  DROP COLUMN access_token,
  DROP COLUMN refresh_token;
