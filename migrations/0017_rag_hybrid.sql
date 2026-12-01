-- Forward migration 0017: hybrid RAG chunking, status, dynamic pg_constraint drops (DB-4),
-- multilingual simple tsvector leg, playbooks hash, and HNSW index rebuild (WFDJ-PRD.md v2.1 §5.6)

-- ---------------------------------------------------------------------------
-- 1. embedding_registry: chunking, lifecycle status, source allowlist, dynamic UNIQUE drop
-- ---------------------------------------------------------------------------

ALTER TABLE embedding_registry
  ADD COLUMN chunk_index smallint NOT NULL DEFAULT 0,
  ADD COLUMN status      text     NOT NULL DEFAULT 'ready'
    CHECK (status IN ('pending', 'ready', 'failed', 'superseded')),
  ADD COLUMN error       text,
  ADD CONSTRAINT embreg_source_chk CHECK (source_table IN (
    'songs',
    'library_assets',
    'lessons',
    'playbooks',
    'genre_cards',
    'owned_element_versions',
    'generations'
  ));

-- Drop old 4-column UNIQUE dynamically via pg_constraint (avoids 63-byte truncation mismatch, DB-4)
DO $$
DECLARE
  cname text;
BEGIN
  FOR cname IN
    SELECT conname
      FROM pg_constraint
     WHERE conrelid = 'embedding_registry'::regclass
       AND contype = 'u'
  LOOP
    EXECUTE format('ALTER TABLE embedding_registry DROP CONSTRAINT %I', cname);
  END LOOP;
END $$;

CREATE UNIQUE INDEX embreg_uq
  ON embedding_registry (model_id, source_table, source_id, modality, chunk_index, content_hash);

CREATE INDEX embreg_live_idx
  ON embedding_registry (source_table, source_id)
  WHERE status = 'ready';

-- ---------------------------------------------------------------------------
-- 2. retrieval_documents: chunk_index, registry_id FK, dynamic UNIQUE drop, simple tsvector
-- ---------------------------------------------------------------------------

ALTER TABLE retrieval_documents
  ADD COLUMN chunk_index smallint NOT NULL DEFAULT 0,
  ADD COLUMN registry_id uuid REFERENCES embedding_registry (id) ON DELETE CASCADE;

DO $$
DECLARE
  cname text;
BEGIN
  FOR cname IN
    SELECT conname
      FROM pg_constraint
     WHERE conrelid = 'retrieval_documents'::regclass
       AND contype = 'u'
  LOOP
    EXECUTE format('ALTER TABLE retrieval_documents DROP CONSTRAINT %I', cname);
  END LOOP;
END $$;

CREATE UNIQUE INDEX retrieval_documents_uq
  ON retrieval_documents (source_table, source_id, chunk_index);

-- Multilingual lexical leg (§7.2)
ALTER TABLE retrieval_documents
  ADD COLUMN search_tsv_simple tsvector
    GENERATED ALWAYS AS (
      to_tsvector('simple', coalesce(title, '') || ' ' || coalesce(body, ''))
    ) STORED;

CREATE INDEX retrieval_documents_tsv_simple_idx
  ON retrieval_documents USING gin (search_tsv_simple);

-- ---------------------------------------------------------------------------
-- 3. playbooks: source_path & content_hash for file -> DB sync
-- ---------------------------------------------------------------------------

ALTER TABLE playbooks
  ADD COLUMN source_path  text,
  ADD COLUMN content_hash text;

-- ---------------------------------------------------------------------------
-- 4. Rebuild pgvector HNSW index with explicit m=16, ef_construction=64
-- ---------------------------------------------------------------------------

DROP INDEX IF EXISTS embeddings_vector_idx;
CREATE INDEX embeddings_vector_idx
  ON embeddings USING hnsw (embedding vector_cosine_ops)
  WITH (m = 16, ef_construction = 64);
