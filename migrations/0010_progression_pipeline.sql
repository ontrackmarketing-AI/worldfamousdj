-- Progression: WFDJ Review playlist → score → library_assets → (later) create
-- See docs/progression-pipeline.md

DO $$ BEGIN
  CREATE TYPE progression_status AS ENUM (
    'captured',
    'ingested',
    'awaiting_grades',
    'scored',
    'indexed',
    'in_library',       -- scored assets saved; ready for /music make
    'ready_to_create',  -- alias semantic of in_library (kept for clarity)
    'created_from',
    'rejected'
  );
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE source_kind AS ENUM (
    'soundcloud_playlist',
    'soundcloud_like',
    'slack_paste',
    'slack_file',
    'review_add',
    'manual',
    'other'
  );
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE reference_use AS ENUM (
    'learn',
    'cover_inspire',
    'mix_fuel',
    'skip_create'
  );
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE library_asset_kind AS ENUM (
    'drop',
    'sound',
    'vocal_chop',
    'bass',
    'drum',
    'hook',
    'mix_move',
    'other'
  );
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

-- Single Artist Pro / DJ identity OAuth (tokens never in git)
CREATE TABLE IF NOT EXISTS soundcloud_accounts (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slack_user_id       text NOT NULL UNIQUE,
  actor_type          actor_type NOT NULL,
  soundcloud_user_id  text NOT NULL,
  soundcloud_permalink text,
  is_dj_identity      boolean NOT NULL DEFAULT false,
  access_token        text NOT NULL,
  refresh_token       text,
  token_expires_at    timestamptz,
  scopes              text,
  review_playlist_id  text, -- WFDJ Review playlist id on this account
  connected_at        timestamptz NOT NULL DEFAULT now(),
  last_poll_at        timestamptz,
  last_error          text,
  active              boolean NOT NULL DEFAULT true,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);

-- At most one DJ identity row (enforced in app; partial unique helps)
CREATE UNIQUE INDEX IF NOT EXISTS soundcloud_accounts_one_dj_idx
  ON soundcloud_accounts (is_dj_identity)
  WHERE is_dj_identity = true;

-- Dedupe tracks seen on the review playlist
CREATE TABLE IF NOT EXISTS soundcloud_playlist_tracks (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  soundcloud_account_id uuid NOT NULL REFERENCES soundcloud_accounts (id) ON DELETE CASCADE,
  playlist_id         text NOT NULL,
  track_id            text NOT NULL,
  track_urn           text,
  title               text,
  artist              text,
  permalink_url       text NOT NULL,
  added_at            timestamptz,
  added_via           source_kind NOT NULL DEFAULT 'soundcloud_playlist',
  added_by_slack_user text,
  raw                 jsonb NOT NULL DEFAULT '{}'::jsonb,
  song_id             uuid REFERENCES songs (id),
  processed_at        timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (playlist_id, track_id)
);

CREATE INDEX IF NOT EXISTS soundcloud_playlist_tracks_unprocessed_idx
  ON soundcloud_playlist_tracks (created_at)
  WHERE processed_at IS NULL;

-- Capture log
CREATE TABLE IF NOT EXISTS source_events (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_kind         source_kind NOT NULL,
  actor_type          actor_type,
  actor_ref           text,
  song_id             uuid REFERENCES songs (id),
  playlist_track_id   uuid REFERENCES soundcloud_playlist_tracks (id),
  slack_ingest_item_id uuid REFERENCES slack_ingest_items (id),
  external_url        text,
  payload             jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at          timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS source_events_song_idx
  ON source_events (song_id, created_at);

-- Human “best moments” while scoring
CREATE TABLE IF NOT EXISTS song_highlights (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  song_id             uuid NOT NULL REFERENCES songs (id) ON DELETE CASCADE,
  feedback_event_id   uuid REFERENCES feedback_events (id),
  actor_type          actor_type NOT NULL,
  actor_ref           text,
  start_ms            int NOT NULL,
  end_ms              int NOT NULL,
  label               text,
  note                text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  CHECK (end_ms > start_ms)
);

CREATE INDEX IF NOT EXISTS song_highlights_song_idx
  ON song_highlights (song_id, created_at);

-- Durable library the agent uses (drops, sounds, mix setup) — separate from /music make
CREATE TABLE IF NOT EXISTS library_assets (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  song_id             uuid NOT NULL REFERENCES songs (id) ON DELETE CASCADE,
  song_highlight_id   uuid REFERENCES song_highlights (id),
  feedback_event_id   uuid REFERENCES feedback_events (id),
  kind                library_asset_kind NOT NULL DEFAULT 'other',
  label               text NOT NULL,
  note                text,
  why_picked          text,
  start_ms            int,
  end_ms              int,
  mix_setup           jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- Expected mix_setup keys: energy, transition, layering, camelot_hint, use_in_drop, notes
  local_path          text,
  drive_path          text,
  actor_type          actor_type NOT NULL,
  actor_ref           text,
  active              boolean NOT NULL DEFAULT true,
  metadata            jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CHECK (end_ms IS NULL OR start_ms IS NULL OR end_ms > start_ms)
);

CREATE INDEX IF NOT EXISTS library_assets_song_idx
  ON library_assets (song_id, created_at);
CREATE INDEX IF NOT EXISTS library_assets_kind_idx
  ON library_assets (kind, active);

ALTER TABLE songs
  ADD COLUMN IF NOT EXISTS progression_status progression_status NOT NULL DEFAULT 'captured';

ALTER TABLE songs
  ADD COLUMN IF NOT EXISTS indexed_at timestamptz;

ALTER TABLE songs
  ADD COLUMN IF NOT EXISTS last_source_kind source_kind;

CREATE INDEX IF NOT EXISTS songs_progression_idx
  ON songs (progression_status, updated_at);

ALTER TABLE feedback_events
  ADD COLUMN IF NOT EXISTS why_picked text;

ALTER TABLE feedback_events
  ADD COLUMN IF NOT EXISTS reference_use reference_use;

ALTER TABLE feedback_events
  ADD COLUMN IF NOT EXISTS mix_setup jsonb NOT NULL DEFAULT '{}'::jsonb;
