-- Genres, rules, songs + analysis children

CREATE TABLE IF NOT EXISTS genres (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  discogs_style   text,
  name            text NOT NULL,
  slug            text NOT NULL UNIQUE,
  parent_id       uuid REFERENCES genres (id),
  metadata        jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  deleted_at      timestamptz
);

CREATE TABLE IF NOT EXISTS genre_cards (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  genre_id        uuid NOT NULL REFERENCES genres (id),
  version         int NOT NULL DEFAULT 1,
  tempo_bpm_min   numeric(6,2),
  tempo_bpm_max   numeric(6,2),
  meter           text,
  swing           numeric(4,3),
  structure_notes text,
  chord_habits    jsonb NOT NULL DEFAULT '{}'::jsonb,
  drum_patterns   jsonb NOT NULL DEFAULT '{}'::jsonb,
  instruments     jsonb NOT NULL DEFAULT '[]'::jsonb,
  vocal_style     text,
  mix_targets     jsonb NOT NULL DEFAULT '{}'::jsonb,
  hook_placement  text,
  confidence      numeric(4,3) NOT NULL DEFAULT 0.2
    CHECK (confidence >= 0 AND confidence <= 1),
  source          text NOT NULL DEFAULT 'seed', -- seed | library | lesson
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (genre_id, version)
);

CREATE TABLE IF NOT EXISTS genre_bridges (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  from_genre_id     uuid NOT NULL REFERENCES genres (id),
  to_genre_id       uuid NOT NULL REFERENCES genres (id),
  technique         text NOT NULL, -- e.g. 3:2 tempo, halftime
  description       text,
  win_rate          numeric(5,4),
  sample_size       int NOT NULL DEFAULT 0,
  metadata          jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CHECK (from_genre_id <> to_genre_id),
  UNIQUE (from_genre_id, to_genre_id, technique)
);

CREATE TABLE IF NOT EXISTS rules (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code            text NOT NULL UNIQUE,
  kind            rule_kind NOT NULL,
  title           text NOT NULL,
  description     text,
  check_fn        text, -- application-level validator name
  platform_scope  text[], -- e.g. {spotify,tiktok}
  payload         jsonb NOT NULL DEFAULT '{}'::jsonb,
  active          boolean NOT NULL DEFAULT true,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  deleted_at      timestamptz
);

CREATE TABLE IF NOT EXISTS songs (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title             text,
  artist            text,
  isrc              text,
  external_platform text,
  external_id       text,
  source_url        text,
  local_path        text,
  drive_path        text,
  duration_ms       int,
  bpm               numeric(6,2),
  musical_key       text,
  camelot           text,
  primary_genre_id  uuid REFERENCES genres (id),
  commercial_track  commercial_track NOT NULL DEFAULT 'unknown',
  metadata          jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  deleted_at        timestamptz,
  UNIQUE (external_platform, external_id)
);

CREATE INDEX IF NOT EXISTS songs_title_trgm_idx ON songs USING gin (title gin_trgm_ops);
CREATE INDEX IF NOT EXISTS songs_artist_trgm_idx ON songs USING gin (artist gin_trgm_ops);

CREATE TABLE IF NOT EXISTS song_sections (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  song_id         uuid NOT NULL REFERENCES songs (id) ON DELETE CASCADE,
  label           text NOT NULL, -- intro, verse, chorus, drop, …
  start_ms        int NOT NULL,
  end_ms          int NOT NULL,
  confidence      numeric(4,3) NOT NULL DEFAULT 0.5
    CHECK (confidence >= 0 AND confidence <= 1),
  metadata        jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (end_ms > start_ms)
);

CREATE TABLE IF NOT EXISTS song_chords (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  song_id         uuid NOT NULL REFERENCES songs (id) ON DELETE CASCADE,
  start_ms        int NOT NULL,
  end_ms          int NOT NULL,
  chord_symbol    text NOT NULL,
  roman           text,
  confidence      numeric(4,3) NOT NULL DEFAULT 0.5
    CHECK (confidence >= 0 AND confidence <= 1),
  created_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (end_ms > start_ms)
);

CREATE TABLE IF NOT EXISTS song_melodies (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  song_id         uuid NOT NULL REFERENCES songs (id) ON DELETE CASCADE,
  stem            text NOT NULL DEFAULT 'vocal',
  notes           jsonb NOT NULL DEFAULT '[]'::jsonb, -- [{t_ms, midi, dur_ms}]
  confidence      numeric(4,3) NOT NULL DEFAULT 0.5
    CHECK (confidence >= 0 AND confidence <= 1),
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS song_lyrics (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  song_id         uuid NOT NULL REFERENCES songs (id) ON DELETE CASCADE,
  language        text,
  full_text       text,
  words           jsonb NOT NULL DEFAULT '[]'::jsonb, -- [{t_ms, word, conf}]
  confidence      numeric(4,3) NOT NULL DEFAULT 0.5
    CHECK (confidence >= 0 AND confidence <= 1),
  search_tsv      tsvector GENERATED ALWAYS AS (
    to_tsvector('english', coalesce(full_text, ''))
  ) STORED,
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS song_lyrics_tsv_idx ON song_lyrics USING gin (search_tsv);

CREATE TABLE IF NOT EXISTS hook_candidates (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  song_id         uuid NOT NULL REFERENCES songs (id) ON DELETE CASCADE,
  start_ms        int NOT NULL,
  end_ms          int NOT NULL,
  score           numeric(6,3),
  rationale       text,
  confidence      numeric(4,3) NOT NULL DEFAULT 0.5
    CHECK (confidence >= 0 AND confidence <= 1),
  created_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (end_ms > start_ms)
);
