# Music brain — schema, RAG, learning loop

Companion to [`ADR.md`](ADR.md) and Phase 0 SQL in `migrations/`.

---

## 1. Layers (source of truth = Neon)

| Layer | Tables | Notes |
| --- | --- | --- |
| Theory | `rules` | Hard vs soft; check fn name; never auto-mutate hard rules |
| Genre | `genres`, `genre_cards`, `genre_bridges` | Cards update nightly; bridges store win rates |
| Song | `songs` (+ `progression_status`), analysis children, `hook_candidates`, **`song_highlights`** | Progression → library |
| Library | **`library_assets`** (drops/sounds/mix_setup from rubrics) | What the agent reuses; separate from owned Gear‑2 elements |
| Taste | `feedback_events` (+ `why_picked`, `reference_use`, `mix_setup`) | Append-only; `actor_type` purity |
| Capture | `source_events`, `soundcloud_accounts`, `soundcloud_playlist_tracks` | `WFDJ Review` poll + `/review add` |
| Performance | `posts`, `post_stat_snapshots`, `post_scores` | Snapshots append-only |
| Lessons | `lessons`, `lesson_evidence`, `learning_events`, `lesson_applications`, `learning_contradictions` | Evidence + apply + challenge |
| Decisions | `planning_sessions`, `decision_log`, `decision_outcomes` | Append-only; outcomes must be written |
| Work | `goals`, `initiatives`, `work_items`, `work_checkins` | What we’re doing; agent-readable |
| Ops memory | `playbooks`, `open_questions`, `ops_incidents`, `cost_daily`, `ship_calendar_entries` | Cadence + spend + how-tos |

Supporting: `generations`, `owned_elements`, `owned_element_versions`, `official_sounds`, `clip_elements`, `releases`, `experiments` / variants/assignments, `taste_snapshots`, `provenance_events`, `collab_events`, `learning_metrics_daily`, `dataset_exports`, Slack ingest tables.

Work + learning gap fill: [`learning-and-ledger.md`](learning-and-ledger.md).

Stubs / deferred product: `judges`, trend/shopping tables (minimal stubs in migrations).

---

## 2. RAG (Neon + Google multimodal)

Full decision write-up: [`rag-embeddings.md`](rag-embeddings.md).

1. Embed with Google **`gemini-embedding-2`** (text, image, audio clip, PDF, optional video) → **1536-d** vectors.  
2. Store vectors in Neon `embeddings` (pgvector).  
3. Register each vector in `embedding_registry` with **FK citation** (`source_table`, `source_id`) — no orphan vectors.  
4. Retrieve hybrid **BM25 (`tsvector`) + vector**, then **Jev rerank** (RRF fallback).  
5. Planner / Qwen / Claude only see cited Neon rows; Jev probabilities go to `decision_log`.  

Decision model detail: [`jev-decisions.md`](jev-decisions.md).

### `embedding_registry` (design)

- One registry row per embedding artifact.  
- Fields: model id, dim, modality (`text` \| `image` \| `audio` \| `document` \| `video` \| `multimodal`), source table/id, content hash, optional `superseded_by`.  
- `qdrant_point_id` reserved/null — **Qdrant not used for default multimodal RAG**.

### Qdrant

Deferred. Revisit only for scale pain or a dedicated fingerprint matcher—not for Gemini semantic multimodal search.

---

## 3. Learning loop

```
playlist or /review add → ingest → Slack grade (why + drops/sounds + mix notes)
    → library_assets + index_song (embeddings + citations)
    → song state in_library  (library build complete)
    → /music make (separate) retrieves library_assets
    → append feedback_events | decision_log | snapshots
    → nightly: post_scores; weekly: lesson proposals → Slack approve
```

Progression detail: [`progression-pipeline.md`](progression-pipeline.md).

**Proof gate:** ≥N posts/variant (default 8) and consistent result across two weeks.  
**Training extracts:** filter by `actor_type`; never mix curator and crowd.

---

## 4. Fine-tune export packages

Job writes versioned Drive folders `WorldFamousDJ/datasets/v{semver}/` with manifests:

| Manifest | Contents |
| --- | --- |
| `preferences` | Paired / ranked preference grades |
| `accept_reject` | Binary accept/reject with context |
| `audio_pairs` | Paths to media + ids (local + Drive) |
| `lesson_outcomes` | Lessons + evidence + decision outcomes |

Each export row recorded in `dataset_exports` with checksum, actor filter, and git/repo revision if available.

---

## 5. Append-only policy

Do **not** UPDATE/DELETE business rows in:

- `feedback_events`  
- `decision_log`  
- `post_stat_snapshots`  
- `provenance_events`  

Corrections = new events. Soft-delete (`deleted_at`) is for mutable entities (`songs`, `posts`, etc.), not for append-only streams.

---

## 6. KPI scoring (Phase 1)

Primary signals for `post_scores` and pop triggers:

- Saves per view / shares per view (efficiency)  
- Owned-sound fan video counts (once `official_sounds` exist)  

Raw views are contextual only.
