-- Owned elements, official sounds, clips, releases, posts + scores

CREATE TABLE IF NOT EXISTS owned_elements (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name            text NOT NULL,
  kind            owned_element_kind NOT NULL DEFAULT 'other',
  description     text,
  is_signature    boolean NOT NULL DEFAULT false, -- schema-ready; lock later
  metadata        jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  deleted_at      timestamptz
);

CREATE TABLE IF NOT EXISTS owned_element_versions (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owned_element_id    uuid NOT NULL REFERENCES owned_elements (id) ON DELETE CASCADE,
  version             int NOT NULL,
  local_path          text,
  drive_path          text,
  generation_id       uuid REFERENCES generations (id),
  commercial_track    commercial_track NOT NULL DEFAULT 'unknown',
  notes               text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (owned_element_id, version)
);

CREATE TABLE IF NOT EXISTS official_sounds (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owned_element_version_id uuid REFERENCES owned_element_versions (id),
  platform                post_platform NOT NULL DEFAULT 'tiktok',
  external_sound_id       text,
  title                   text,
  registered_at           timestamptz,
  metadata                jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now(),
  deleted_at              timestamptz,
  UNIQUE (platform, external_sound_id)
);

CREATE TABLE IF NOT EXISTS releases (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title           text NOT NULL,
  status          release_status NOT NULL DEFAULT 'draft',
  upc             text,
  isrc            text,
  distributor     text, -- soundon | distrokid | …
  official_sound_id uuid REFERENCES official_sounds (id),
  owned_element_id  uuid REFERENCES owned_elements (id),
  generation_id   uuid REFERENCES generations (id),
  released_at     timestamptz,
  metadata        jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  deleted_at      timestamptz
);

CREATE TABLE IF NOT EXISTS clip_elements (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  generation_id           uuid REFERENCES generations (id),
  song_id                 uuid REFERENCES songs (id),
  owned_element_version_id uuid REFERENCES owned_element_versions (id),
  start_ms                int,
  end_ms                  int,
  solo_owned_ms           int, -- seconds of owned element alone (Gear 2 rule)
  notes                   text,
  created_at              timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS posts (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  platform            post_platform NOT NULL,
  external_id         text,
  url                 text,
  caption             text,
  generation_id       uuid REFERENCES generations (id),
  clip_element_id     uuid REFERENCES clip_elements (id),
  official_sound_id   uuid REFERENCES official_sounds (id),
  published_at        timestamptz,
  is_exploration      boolean NOT NULL DEFAULT false,
  metadata            jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  deleted_at          timestamptz,
  UNIQUE (platform, external_id)
);

CREATE INDEX IF NOT EXISTS posts_published_idx ON posts (published_at DESC NULLS LAST)
  WHERE deleted_at IS NULL;

-- APPEND-ONLY snapshots
CREATE TABLE IF NOT EXISTS post_stat_snapshots (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  post_id             uuid NOT NULL REFERENCES posts (id) ON DELETE CASCADE,
  captured_at         timestamptz NOT NULL DEFAULT now(),
  hours_since_post    numeric(10,2),
  views               bigint,
  likes               bigint,
  comments            bigint,
  shares              bigint,
  saves               bigint,
  fan_videos          bigint, -- owned-sound fan videos when available
  raw                 jsonb NOT NULL DEFAULT '{}'::jsonb
);

COMMENT ON TABLE post_stat_snapshots IS
  'APPEND-ONLY. Do not UPDATE/DELETE. New snapshot rows only.';

CREATE INDEX IF NOT EXISTS post_stat_snapshots_post_idx
  ON post_stat_snapshots (post_id, captured_at);

CREATE TABLE IF NOT EXISTS post_scores (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  post_id             uuid NOT NULL REFERENCES posts (id) ON DELETE CASCADE,
  scored_at           timestamptz NOT NULL DEFAULT now(),
  -- Phase 1 KPIs: efficiency + owned-sound fan videos (not raw views as primary)
  saves_per_view      numeric(12,6),
  shares_per_view     numeric(12,6),
  efficiency_score    numeric(12,6),
  efficiency_percentile numeric(6,3),
  fan_video_score     numeric(12,6),
  vs_baseline_ratio   numeric(12,6),
  is_pop_candidate    boolean NOT NULL DEFAULT false,
  formula_version     text NOT NULL DEFAULT 'v1_saves_share',
  payload             jsonb NOT NULL DEFAULT '{}'::jsonb
);

CREATE INDEX IF NOT EXISTS post_scores_post_idx ON post_scores (post_id, scored_at DESC);
