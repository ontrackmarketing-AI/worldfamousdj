/**
 * Phase 0 hybrid retrieve: BM25/tsvector + pgvector, fused with RRF.
 * TODO: wire embedding model + real queries once Neon is live.
 */

export type RetrieveQuery = {
  text: string;
  limit?: number;
  /** Optional modality filter; Phase 0 is text-only in Neon. */
  modality?: 'text' | 'audio';
};

export type RetrieveHit = {
  sourceTable: string;
  sourceId: string;
  score: number;
  snippet?: string;
  registryId?: string;
};

const RRF_K = 60;

/** Reciprocal Rank Fusion over ranked id lists. */
export function rrfFuse(
  rankedLists: string[][],
  k: number = RRF_K,
): Map<string, number> {
  const scores = new Map<string, number>();
  for (const list of rankedLists) {
    list.forEach((id, index) => {
      const add = 1 / (k + index + 1);
      scores.set(id, (scores.get(id) ?? 0) + add);
    });
  }
  return scores;
}

/**
 * Stub retrieve — returns empty hits until embeddings + retrieval_documents are populated.
 * Intended signature for planner / Claude context assembly.
 */
export async function retrieve(query: RetrieveQuery): Promise<RetrieveHit[]> {
  const limit = query.limit ?? 8;

  // TODO(Phase 0):
  // 1. Embed query.text with registered embedding model
  // 2. Vector search on embeddings JOIN embedding_registry
  // 3. tsvector search on retrieval_documents / lessons
  // 4. RRF fuse → load cited source rows by (source_table, source_id)

  void query;
  void limit;
  return [];
}
