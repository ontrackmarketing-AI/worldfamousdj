-- Lock Google gemini-embedding-2 multimodal RAG on Neon pgvector (dim 1536)
-- See docs/rag-embeddings.md

-- Expand modalities for true multimodal registry
DO $$ BEGIN
  ALTER TYPE embedding_modality ADD VALUE IF NOT EXISTS 'image';
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TYPE embedding_modality ADD VALUE IF NOT EXISTS 'document';
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TYPE embedding_modality ADD VALUE IF NOT EXISTS 'video';
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

INSERT INTO embedding_models (code, provider, modality, dimensions, notes)
SELECT
  'gemini-embedding-2-1536',
  'google',
  'multimodal',
  1536,
  'gemini-embedding-2 via output_dimensionality=1536 (MRL). Native max 3072. Text/image/audio/PDF/video. Music/ambient may trail speech quality — chunk via library_assets.'
WHERE NOT EXISTS (
  SELECT 1 FROM embedding_models WHERE code = 'gemini-embedding-2-1536'
);

COMMENT ON TABLE embeddings IS
  'Neon pgvector store for gemini-embedding-2 (1536). Qdrant not required for multimodal RAG MVP.';
