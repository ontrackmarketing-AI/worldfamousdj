-- Phase 0: extensions and shared enums (Neon Postgres)
-- Apply with: psql "$DATABASE_URL" -f migrations/0001_extensions_and_enums.sql
-- (or run migrations/apply.sh / npm run db:migrate)

CREATE EXTENSION IF NOT EXISTS "pgcrypto";
CREATE EXTENSION IF NOT EXISTS "vector";
CREATE EXTENSION IF NOT EXISTS "pg_trgm";

-- ---------------------------------------------------------------------------
-- Enums
-- ---------------------------------------------------------------------------

DO $$ BEGIN
  CREATE TYPE actor_type AS ENUM (
    'curator',
    'collaborator',
    'crowd',
    'system',
    'agent'
  );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE lesson_status AS ENUM (
    'candidate',
    'probation',
    'proven',
    'retired',
    'rejected'
  );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE rule_kind AS ENUM ('hard', 'soft');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE generation_status AS ENUM (
    'queued',
    'running',
    'succeeded',
    'failed',
    'cancelled'
  );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE accept_reject AS ENUM ('accept', 'reject', 'abstain');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE experiment_status AS ENUM (
    'draft',
    'active',
    'paused',
    'completed',
    'cancelled'
  );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE release_status AS ENUM (
    'draft',
    'registered_sound',
    'distributed',
    'live',
    'taken_down'
  );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE post_platform AS ENUM (
    'tiktok',
    'instagram_reels',
    'youtube_shorts',
    'mixcloud',
    'soundcloud',
    'other'
  );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE embedding_modality AS ENUM ('text', 'audio', 'multimodal');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE slack_ingest_status AS ENUM (
    'received',
    'downloading',
    'linked',
    'rubric_sent',
    'graded',
    'failed'
  );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE job_status AS ENUM (
    'pending',
    'claimed',
    'running',
    'succeeded',
    'failed',
    'cancelled'
  );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE commercial_track AS ENUM (
    'research_only',
    'commercial_clear',
    'unknown'
  );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE owned_element_kind AS ENUM (
    'hook',
    'vocal_chop',
    'bassline',
    'riser',
    'signature',
    'other'
  );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
