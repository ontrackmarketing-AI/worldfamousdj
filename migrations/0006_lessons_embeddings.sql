-- Lessons + RAG Phase 0 (pgvector + embedding_registry)

CREATE TABLE IF NOT EXISTS lessons (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  statement       text NOT NULL,
  scope           text, -- genre | transition | hook | posting | global
  status          lesson_status NOT NULL DEFAULT 'candidate',
  confidence      numeric(4,3) NOT NULL DEFAULT 0.3
    CHECK (confidence >= 0 AND confidence <= 1),
  is_exploration_derived boolean NOT NULL DEFAULT false,
  search_tsv      tsvector GENERATED ALWAYS AS (
    to_tsvector('english', coalesce(statement, '') || ' ' || coalesce(scope, ''))
  ) STORED,
  approved_by     text,
  approved_at     timestamptz,
  retired_at      timestamptz,
  metadata        jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  deleted_at      timestamptz
);

CREATE INDEX IF NOT EXISTS lessons_tsv_idx ON lessons USING gin (search_tsv);
CREATE INDEX IF NOT EXISTS lessons_status_idx ON lessons (status)
  WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS lesson_evidence (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lesson_id       uuid NOT NULL REFERENCES lessons (id) ON DELETE CASCADE,
  evidence_type   text NOT NULL, -- post | feedback | decision_outcome | counter
  ref_type        text NOT NULL,
  ref_id          uuid NOT NULL,
  is_counter      boolean NOT NULL DEFAULT false,
  notes           text,
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS lesson_evidence_lesson_idx ON lesson_evidence (lesson_id);

-- Model registry for embeddings (text Phase 0; audio Phase 1 via Qdrant + registry row)
CREATE TABLE IF NOT EXISTS embedding_models (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code            text NOT NULL UNIQUE,
  provider        text,
  modality        embedding_modality NOT NULL DEFAULT 'text',
  dimensions      int NOT NULL CHECK (dimensions > 0),
  notes           text,
  created_at      timestamptz NOT NULL DEFAULT now()
);

-- embedding_registry: true RAG citations — every vector points at a source row
CREATE TABLE IF NOT EXISTS embedding_registry (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  model_id        uuid NOT NULL REFERENCES embedding_models (id),
  modality        embedding_modality NOT NULL DEFAULT 'text',
  source_table    text NOT NULL,
  source_id       uuid NOT NULL,
  content_hash    text NOT NULL,
  dimensions      int NOT NULL,
  qdrant_point_id text, -- Phase 1 audio fingerprints only; null for Neon-hosted vectors
  superseded_by   uuid REFERENCES embedding_registry (id),
  metadata        jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (model_id, source_table, source_id, content_hash)
);

CREATE INDEX IF NOT EXISTS embedding_registry_source_idx
  ON embedding_registry (source_table, source_id);

COMMENT ON TABLE embedding_registry IS
  'FK-style citations for RAG. No orphan vectors. Phase 1 audio may set qdrant_point_id; Neon remains SoT.';

-- Default text embedding dim 1536 (adjust when model chosen; recreate index if dim changes)
CREATE TABLE IF NOT EXISTS embeddings (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  registry_id     uuid NOT NULL UNIQUE REFERENCES embedding_registry (id) ON DELETE CASCADE,
  embedding       vector(1536) NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS embeddings_vector_idx
  ON embeddings USING hnsw (embedding vector_cosine_ops);

-- Optional BM25-ish document store for hybrid RRF (lessons/cards/notes already have tsv;
-- this holds generic retrievable chunks)
CREATE TABLE IF NOT EXISTS retrieval_documents (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_table    text NOT NULL,
  source_id       uuid NOT NULL,
  title           text,
  body            text NOT NULL,
  search_tsv      tsvector GENERATED ALWAYS AS (
    to_tsvector('english', coalesce(title, '') || ' ' || coalesce(body, ''))
  ) STORED,
  metadata        jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (source_table, source_id)
);

CREATE INDEX IF NOT EXISTS retrieval_documents_tsv_idx
  ON retrieval_documents USING gin (search_tsv);
