> [!NOTE]
> Superseded on conflicts by WFDJ-PRD.md v2.1 and docs/impl-plan.md.

# True RAG — Google multimodal embeddings + where vectors live

**Locked embedding model:** Google **`gemini-embedding-2`** (multimodal)  
**Locked vector home (MVP → Scale until proven otherwise):** **Neon + pgvector** (+ hybrid BM25/RRF in Postgres)  
**Deferred:** Qdrant (only if Neon ANN hits real scale/latency pain, or you add a separate *fingerprint* matcher)

This doc shapes the **Neon vs Qdrant** choice and how knowledge is stored for the music agent. Companion: [`music-brain-spec.md`](music-brain-spec.md), [`progression-pipeline.md`](progression-pipeline.md).

---

## 1. What “true RAG” means here

Not “stuff some text in a prompt.” Every retrieved chunk must:

1. Come from a **registered embedding** (`embedding_registry`).  
2. Cite a **real Neon row** (`source_table` + `source_id`) — song, library_asset, lesson, feedback, doc, etc.  
3. Be filterable by `actor_type` / commercial track / progression when needed.  
4. Support **cross-modal** queries: text ↔ image ↔ audio clip ↔ PDF notes in **one** vector space.

Google **`gemini-embedding-2`** maps text, images, PDFs, audio, and video into that unified space (interleaved inputs allowed). Default dim **3072**; Matryoshka (MRL) lets us store **1536** (or 768) without re-embedding a different model.

---

## 2. Locked model choice — Google multimodal

| Setting | Lock |
| --- | --- |
| Model | `gemini-embedding-2` (GA / current Vertex or Gemini API id) |
| API | Vertex AI **or** Gemini API — same model family; pick one credential path in 1Password |
| Output dims (MVP) | **1536** via `output_dimensionality` (fits current `vector(1536)`; strong MRL quality band) |
| Optional HQ | 3072 later via `halfvec` / new column if recall needs it |
| Task hints | Use model task instructions where useful (`retrieval`, etc.) |

### What we embed (library + brain)

| Modality | Examples | Notes |
| --- | --- | --- |
| **Text** | why_picked, mix notes, lessons, rubric summary, lyrics | Primary planner fuel |
| **Audio** | library_asset clips, short drop/sound excerpts (≤ ~180s per call) | Semantic “what this sounds like”; **not** bit-exact fingerprinting |
| **Image** | cover art, waveform screenshots, moodboards, flyer stills | Cross-search from text |
| **Document** | PDF one-sheets, theory notes (≤6 pages/call; prefer 1 page chunks) | OCR-capable path |
| **Video** | short clip refs (≤ ~80–120s) | Optional Phase 1 |

### Honest limit (music)

Google documents that audio for this model is **stronger on speech** than ambient/music. For WFDJ that still unlocks useful RAG (“find drops like a Texas night-drive energy” from text + clip). If you later need **near-exact audio match**, that is a *different* tool (fingerprint index)—optional, not required for multimodal RAG.

Chunk long tracks into **highlight / library_asset windows** before embed (you already mark those in the rubric).

---

## 3. Neon pgvector vs Qdrant — decision shape

### Your real constraints

- Source of truth is already **Neon** (songs, grades, `library_assets`, jobs).  
- Scale near-term: hundreds → low tens of thousands of vectors (not 100M).  
- ttt-ci should stay simple (no extra always-on vector DB on the VPS).  
- True RAG needs **joins + citations**, not only ANN.

### Comparison

| Concern | Neon + pgvector | Qdrant |
| --- | --- | --- |
| One brain with songs/grades/assets | **Native SQL joins** | Dual-write / sync lag risk |
| True RAG citations | `embedding_registry` FKs stay local | Possible, but second system of record |
| Multimodal Gemini vectors | Store any modality in same `embeddings` table + `modality` tag | Excellent; same unified space |
| Hybrid keyword + vector | `tsvector` + RRF in SQL (already sketched) | Native hybrid/RRF |
| Ops / cost | Already paying Neon; PITR | Extra Cloud or self-host (RAM on GPU box) |
| 3072-d + huge scale | Harder; Neon Lakebase Search later if needed | Stronger ANN/quantization story |
| Exact audio fingerprints | Not the job | Good *if* you add a separate fingerprint pipeline |

### Recommendation (locked)

```
                    ┌─────────────────────────────┐
  Media / text  →   │  gemini-embedding-2 (1536)  │
                    └──────────────┬──────────────┘
                                   ▼
                    ┌─────────────────────────────┐
                    │  Neon: embeddings (pgvector)│
                    │  + embedding_registry (FK)  │
                    │  + retrieval_documents/BM25 │
                    └──────────────┬──────────────┘
                                   ▼
                         retrieve → cite → agent
```

**Use Neon-only for multimodal RAG.**  
**Do not stand up Qdrant for MVP.**

**Revisit Qdrant only if:**

1. Neon ANN latency/recall breaks at your measured volume, **or**  
2. You explicitly add a **fingerprint** / near-duplicate audio matcher (separate from Gemini semantic space).

That replaces the old “Phase 1 Qdrant for audio fingerprints only” default: fingerprints are optional later; **semantic audio/images/docs live in Neon with Gemini**.

---

## 4. Knowledge storage layout

| Layer | Where | Role |
| --- | --- | --- |
| Entities | Neon tables | songs, library_assets, lessons, feedback… |
| Citation index | `embedding_registry` | model + modality + source_table/id + content_hash |
| Vectors | `embeddings.embedding vector(1536)` | Gemini output |
| Lexical | `retrieval_documents.search_tsv` (+ per-table tsv) | Hybrid RRF |
| Bytes | Drive / `/var/lib/wfdj/media` | Canonical files; embed from paths |
| Registry model row | `embedding_models` | `gemini-embedding-2`, dim 1536 |

**No orphan vectors.** Delete/supersede via registry; never insert a vector without a source row.

### Index job (after library accept)

1. Build text blob (why, mix_setup, labels).  
2. For each `library_asset` with audio/image path → multimodal embed (clip + label text interleaved when useful).  
3. Upsert registry + embeddings.  
4. Upsert `retrieval_documents` for BM25.  
5. Mark song `in_library` / `indexed`.

### Query path (`/music make` or ranking) — **Jev in MVP**

1. Embed the brief (text; optional reference clip).  
2. Vector top-k from `embeddings`.  
3. BM25 top-k from `retrieval_documents`.  
4. Union candidates → **Jev rerank** + **answerability** (enough context?).  
5. Optional Phase 1: **CDM Compress** citation pack before stuffing Qwen’s window.  
6. Load cited Neon rows → planner/Qwen.  
7. If Jev/Gateway down → **RRF fallback**; log incident.

Jev is a **decision model** (probabilities), not a generator. Full bake-in: [`jev-decisions.md`](jev-decisions.md).

---

## 5. Build backlog (E1–E9)

| ID | Component | Done when |
| --- | --- | --- |
| E1 | `embedding_models` row for gemini-embedding-2 @ 1536 | Registry resolves model |
| E2 | Google + Neon AI Gateway creds in 1Password → `/etc/wfdj/env` | Embed + Jev smoke OK |
| E3 | `embed_multimodal()` client | text / image / audio / pdf paths |
| E4 | Index after library accept | Assets + song text embedded |
| E5 | Hybrid retrieve (vector + BM25) | Candidate set built |
| E6 | **Jev rerank + enough-context** | Default retrieve path; RRF fallback |
| E7 | Wire `/music make` to retrieve() | Makes use library RAG |
| E8 | Chunking rules for long audio/PDF | Respect API limits |
| E9 | Eval set (20 queries) | Spot-check cross-modal + Jev order |

---

## 6. Env

```
GOOGLE_EMBEDDING_MODEL=gemini-embedding-2
GOOGLE_EMBEDDING_DIM=1536
# Vertex or Gemini API for embeddings:
# GOOGLE_CLOUD_PROJECT=
# GEMINI_API_KEY=

# Neon AI Gateway — universal cloud gateway; Jev via /typesafe/v1/systemone (see neon-ai-gateway.md)
NEON_AI_GATEWAY_TOKEN=
NEON_AI_GATEWAY_BASE_URL=
JEV_MODEL=typesafeai-jev-1-14-0
JEV_MIN_RELEVANCE=0.35
JEV_ENABLED=true
```

---

## 7. Acceptance

- Text query retrieves relevant **library_assets** and lessons with registry citations.  
- Default path **reranks with Jev**; RRF only as fallback.  
- Audio/image asset embeds land in the **same** Neon vector table/space.  
- No Qdrant required for that path.  
- Training purity filters still apply at retrieve time (`actor_type`).
