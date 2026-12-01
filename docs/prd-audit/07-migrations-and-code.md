# 07 — Migrations and Code Audit (WFDJ ingestion auditor)

Scope read in full:
- `C:\worldfamousdj\migrations\0001`–`0012` `.sql`, `apply.sh`, `apply.ps1`
- `C:\worldfamousdj\src\config.ts`, `src\db\client.ts`, `src\jobs\export-dataset.ts`, `src\rag\retrieve.ts`, `src\slack\bot.ts`, `src\slack\rubric.ts`, `src\workers\queue-worker.ts`
- PRD section 4 at `C:\Users\Owner\Downloads\main_stage_prd.md` lines 148–296 (PRD cited as "PRD:n"). Other PRD lines cited only where section 4 points there.
- Supporting reads: `.env.example` (values not reproduced), `package.json`, `tsconfig.json`, `.gitignore`, `docs/gap-audit-final.md`, `docs/canonical-names.md`, `HANDOFF_CLAUDE.md`.

Verification performed:
- Grepped all migrations for `TRIGGER`, `FUNCTION`, `GRANT`, `ROLE`, `POLICY`, `ROW LEVEL`, `CREATE VIEW`. **None exist.**
- `./node_modules/.bin/tsc -p tsconfig.json --noEmit` run read-only: **exit 0**, no type errors.
- SQL was **not executed** against any Postgres (no DB available in this run). All SQL findings are from reading.

---

## 1. Complete schema inventory (as actually written in SQL)

### 1.1 Extensions

| Extension | Where |
|---|---|
| `pgcrypto` | `0001_extensions_and_enums.sql:5` (gen_random_uuid is built-in on PG13+, so this is belt-and-braces) |
| `vector` | `0001:6` |
| `pg_trgm` | `0001:7` (used by `songs_title_trgm_idx`, `songs_artist_trgm_idx` at `0002:91-92`) |

### 1.2 Functions / triggers / views / roles / grants / RLS

- **None.** No functions, triggers, views, policies, roles, GRANTs or RLS in any of the 12 files.
- Append-only is documented only by `COMMENT ON TABLE` text: `decision_log` (`0003:55-56`), `feedback_events` (`0004:3, 0004:24-25`), `post_stat_snapshots` (`0005:107-108`), `provenance_events` (`0007:103-104`). Nothing prevents UPDATE/DELETE.
- Generated `tsvector` columns: `song_lyrics.search_tsv` (`0002:138-140`), `lessons.search_tsv` (`0006:11-13`), `retrieval_documents.search_tsv` (`0006:92-94`).
- Docs already admit this gap: `docs/gap-audit-final.md:39` (B9) and `HANDOFF_CLAUDE.md:117` say Neon roles are "not in migrations"; `docs/canonical-names.md:7` says roles "may land as `0013` or ops runbook". No `0013` file exists.

### 1.3 Enum types

| Enum | Defined at | Values (exact SQL) |
|---|---|---|
| `actor_type` | 0001:14-20 | curator, collaborator, crowd, system, agent |
| `lesson_status` | 0001:25-33 | candidate, probation, proven, retired, rejected |
| `rule_kind` | 0001:36 | hard, soft |
| `generation_status` | 0001:41-49 | queued, running, succeeded, failed, cancelled |
| `accept_reject` | 0001:52 | accept, reject, abstain |
| `experiment_status` | 0001:57-63 | draft, active, paused, completed, cancelled |
| `release_status` | 0001:68-74 | draft, registered_sound, distributed, live, taken_down |
| `post_platform` | 0001:79-86 | tiktok, instagram_reels, youtube_shorts, mixcloud, soundcloud, other |
| `embedding_modality` | 0001:91 (+ ADD VALUE 0011:6,12,18) | text, audio, multimodal, **image, document, video** (0011) |
| `slack_ingest_status` | 0001:96-103 | received, downloading, linked, rubric_sent, graded, failed |
| `job_status` | 0001:108-115 | pending, claimed, running, succeeded, failed, cancelled |
| `commercial_track` | 0001:120-124 | research_only, commercial_clear, unknown |
| `owned_element_kind` | 0001:129-136 | hook, vocal_chop, bassline, riser, signature, other |
| `gpu_session_status` | 0009:5-11 | starting, on, stopping, off, failed (lowercase) |
| `gpu_stop_reason` | 0009:17-23 | manual, idle, hard_cap, nightly_force, health_fail, error |
| `progression_status` | 0010:5-15 | captured, ingested, awaiting_grades, scored, indexed, in_library, ready_to_create, created_from, rejected |
| `source_kind` | 0010:21-29 | soundcloud_playlist, soundcloud_like, slack_paste, slack_file, review_add, manual, other |
| `reference_use` | 0010:35-40 | learn, cover_inspire, mix_fuel, skip_create |
| `library_asset_kind` | 0010:46-55 | drop, sound, vocal_chop, bass, drum, hook, mix_move, other |
| `goal_horizon` | 0012:5 | north_star, phase, quarter, month, week |
| `goal_status` | 0012:10 | active, paused, achieved, abandoned |
| `work_item_status` | 0012:15-17 | backlog, ready, in_progress, blocked, done, cancelled |
| `learning_event_kind` | 0012:22-32 | lesson_proposed, lesson_approved, lesson_proven, lesson_challenged, lesson_retired, lesson_decayed, taste_snapshot, playbook_updated, other |
| `contradiction_status` | 0012:37 | open, resolved, retired_lesson |
| `open_question_status` | 0012:42 | open, decided, deferred |

Enums defined with `DO $$ … EXCEPTION WHEN duplicate_object` (idempotent) in all files except 0007 (no enum) and 0012 (also DO-guarded). No `CHECK` on enum-like TEXT columns (see 3.4).

### 1.4 Tables per migration

Notation: `PK` = primary key (all are `uuid DEFAULT gen_random_uuid()` unless noted). FK targets in brackets. "no idx" = no index beyond PK/UNIQUE in the migration.

#### 0002_genres_rules_songs.sql
- **genres** (3-13): slug UNIQUE (7); parent_id FK→genres (8, self-ref); discogs_style, name NOT NULL, metadata jsonb, created/updated_at, deleted_at. no idx beyond UNIQUE.
- **genre_cards** (15-36): genre_id FK→genres (17); version int; tempo_bpm_min/max numeric(6,2); meter; swing numeric(4,3); structure_notes; chord_habits/drum_patterns/mix_targets jsonb; instruments jsonb `[]`; vocal_style; hook_placement text; confidence numeric(4,3) CHECK 0–1 (30-31); source text default 'seed'; UNIQUE(genre_id, version) (35).
- **genre_bridges** (38-51): from_genre_id FK (40), to_genre_id FK (41), technique text NOT NULL, description, win_rate numeric(5,4), sample_size int; CHECK from<>to (49); UNIQUE(from, to, technique) (50). No index on to_genre_id.
- **rules** (53-66): code UNIQUE (55), kind rule_kind, title, description, check_fn text, platform_scope text[], payload jsonb, active bool, deleted_at. No FK or link to lessons/decisions.
- **songs** (68-89): primary_genre_id FK→genres (82); commercial_track commercial_track default 'unknown' (83); external_platform/external_id; UNIQUE(external_platform, external_id) (88). **No UNIQUE on source_url / sc_track_id.** Indexes: trigram GIN on title (91), artist (92).
- **song_sections** (94-105): song_id FK cascade (96); start_ms/end_ms int; CHECK end>start (104); confidence CHECK. no idx on song_id.
- **song_chords** (107-118): song_id FK cascade (109); chord_symbol; CHECK end>start (117). no idx on song_id.
- **song_melodies** (120-128): song_id FK cascade (122); notes jsonb. no idx.
- **song_lyrics** (130-142): song_id FK cascade (132); full_text; search_tsv generated (138-140); GIN idx `song_lyrics_tsv_idx` (144).
- **hook_candidates** (146-157): song_id FK cascade (148); start/end ms; CHECK end>start (156). no idx.

#### 0003_generations_planning_decisions.sql
- **planning_sessions** (3-12): goal text NOT NULL; actor_type default 'system' (6); actor_ref; context jsonb; **status is free TEXT default 'open' (9)**; closed_at. No FK, no idx.
- **generations** (14-34): planning_session_id FK (16); parent_song_id FK→songs (17); status generation_status default 'queued' (18); model_name/model_version; commercial_track default 'unknown' (21); prompt; params jsonb; local_path/drive_path; duration_ms; error_message; worker_host; started_at/finished_at; deleted_at. Idx `generations_status_idx` (36-37, partial WHERE deleted_at IS NULL).
- **decision_log** (40-53): APPEND-ONLY by comment only (39, 55-56). planning_session_id FK (42), generation_id FK (43); decision_type text (comment-only values, 44); summary NOT NULL; rules_used/lessons_used/genre_cards_used `uuid[]` default '{}' (46-48, **cannot be FK-enforced**); payload; actor_type; actor_ref. Idx: (planning_session_id, created_at) 58; (generation_id, created_at) 59.
- **decision_outcomes** (61-70): decision_log_id FK NOT NULL (63); outcome_type text; success bool; score numeric(8,4); notes; payload. Idx on decision_log_id (72). Not marked append-only.

#### 0004_feedback_experiments.sql
- **feedback_events** (4-22): APPEND-ONLY by comment (3, 24-25). actor_type NOT NULL (6); actor_ref nullable (7); target_type text (8, comment-only values); target_id uuid NOT NULL **no FK** (9); song_id FK (10); generation_id FK (11); hook_strength/dancefloor_energy/brand_fit/overall smallint CHECK 1–5 (12,13,14,16); release_ready bool; decision accept_reject (17); note; payload. Idx: (target_type,target_id,created_at) 27-28; (actor_type,created_at) 29-30; (generation_id,created_at) 31-32. **No index on song_id.**
- **experiments** (34-49): code UNIQUE (36); status experiment_status; is_exploration bool; min_n_per_variant int default 8 (42); started_at/ended_at; deleted_at.
- **experiment_variants** (51-60): experiment_id FK cascade (53); UNIQUE(experiment_id, code) (59); weight numeric(6,4).
- **experiment_assignments** (62-70): experiment_id FK cascade (64); variant_id FK cascade (65); subject_type text + subject_id uuid **no FK** (66-67); UNIQUE(experiment_id, subject_type, subject_id) (69). Idx (subject_type, subject_id) 72-73.

#### 0005_owned_releases_posts.sql
- **owned_elements** (3-13): name (not "title"); kind owned_element_kind default 'other' (6); is_signature bool (8); metadata; deleted_at. No bpm, camelot, MIDI/stem URI, patch spec, commercial_track.
- **owned_element_versions** (15-26): owned_element_id FK cascade (17); version int; local_path/drive_path; generation_id FK (21); commercial_track default 'unknown' (22, **no CHECK**); UNIQUE(owned_element_id, version) (25).
- **official_sounds** (28-40): owned_element_version_id FK (30); platform post_platform default 'tiktok' (31); external_sound_id; title; registered_at; UNIQUE(platform, external_sound_id) (39). **No status column, no isrc, no distributor, no submitted_at / live_confirmed_at.**
- **releases** (42-57): status release_status default 'draft' (45); upc; isrc; distributor (comment: soundon | distrokid); official_sound_id FK (49); owned_element_id FK (50); generation_id FK (51); released_at. No idx.
- **clip_elements** (59-69): generation_id FK (61); song_id FK (62); owned_element_version_id FK (63); start_ms/end_ms; solo_owned_ms int (66, comment: Gear 2 rule). No idx on any FK.
- **posts** (71-87): platform post_platform NOT NULL (73); external_id; url; caption; generation_id FK (77); clip_element_id FK (78); official_sound_id FK (79); published_at; is_exploration bool default false; deleted_at. UNIQUE(platform, external_id) (86). Idx `posts_published_idx` (89-90). No idx on generation_id / official_sound_id.
- **post_stat_snapshots** (93-105): APPEND-ONLY by comment (92, 107-108). post_id FK cascade (95); captured_at; hours_since_post numeric(10,2); views/likes/comments/shares/saves/fan_videos bigint; raw jsonb. Idx (post_id, captured_at) 110-111.
- **post_scores** (113-127): post_id FK cascade (115); scored_at; saves_per_view, shares_per_view, efficiency_score, efficiency_percentile, fan_video_score, vs_baseline_ratio numeric; is_pop_candidate bool; formula_version default 'v1_saves_share'. **No horizon column (24h/72h/7d).** Idx (post_id, scored_at DESC) 129.

#### 0006_lessons_embeddings.sql
- **lessons** (3-21): statement NOT NULL; scope **text** (6, not FK); status lesson_status default 'candidate' (7); confidence CHECK 0–1 (8-9); is_exploration_derived; search_tsv generated over statement||scope (11-13); approved_by text; approved_at; retired_at; deleted_at. Idx: GIN tsv (23), (status) partial (24-25).
- **lesson_evidence** (27-38): lesson_id FK cascade (29); evidence_type text (comment-only); ref_type text; **ref_id uuid, no FK** (32); is_counter. Idx lesson_id (38).
- **embedding_models** (41-49): code UNIQUE (43); provider; modality embedding_modality default 'text' (45); dimensions int CHECK>0 (46). Not linked to the vector column's dimension.
- **embedding_registry** (52-71): model_id FK→embedding_models (54); modality embedding_modality (55); source_table text + source_id uuid **no FK** (56-57); content_hash (58); dimensions int (59); qdrant_point_id; superseded_by FK self (61); UNIQUE(model_id, source_table, source_id, content_hash) (64). Idx (source_table, source_id) 67-68. COMMENT 70-71 says "No orphan vectors" — enforced only by convention. **No embedding column here; no tsvector here.**
- **embeddings** (74-79): registry_id UNIQUE FK cascade (76); **embedding vector(1536) NOT NULL (77)**; created_at. HNSW `embeddings_vector_idx` (81-82), default params (no m/ef_construction set), vector_cosine_ops.
- **retrieval_documents** (86-98): source_table/source_id (no FK); title; body NOT NULL; search_tsv generated (92-94); UNIQUE(source_table, source_id) (97). GIN idx (100-101).

#### 0007_slack_jobs_exports.sql
- **slack_messages** (3-14): slack_team_id, slack_channel_id, slack_message_ts NOT NULL; UNIQUE(team, channel, ts) (13). No FKs.
- **slack_ingest_items** (16-30): slack_message_id FK cascade (18); status slack_ingest_status default 'received' (19); source_kind **text** (20, comment: file|url|text); song_id FK (25); generation_id FK (26). Idx (status, created_at) 32-33. **No idx on slack_message_id / song_id / generation_id.**
- **rubric_responses** (35-43): slack_ingest_item_id FK cascade (37); channel/ts; prompt_payload jsonb. No idx on FK.
- **rubric_grades** (45-60): rubric_response_id FK cascade (47); feedback_event_id FK (48); slack_user_id NOT NULL; actor_type NOT NULL (50); hook_strength/dancefloor_energy/brand_fit/overall smallint CHECK 1–5 (51-55); release_ready; decision accept_reject NOT NULL (56); note; raw. Idx (rubric_response_id) 62.
- **jobs** (65-82): job_type **text, unconstrained** (67; comment lists 'ingest | analyze | generate | export | stats_pull | …'); status job_status default 'pending' (68); priority int default 100 (69); payload NOT NULL; result; error_message; attempts int default 0 (73); max_attempts default 3 (74); run_on text (76, comment: ttt-ci | runpod); claimed_by; claimed_at; run_after NOT NULL default now() (78); created/updated_at; finished_at. **No queue_name, no lease/heartbeat, no actor_type/actor_id, no slack_channel/ts, no auto_boot_gpu.** Partial idx `jobs_claim_idx` (status, run_after, priority, created_at) WHERE status='pending' (84-86).
- **provenance_events** (89-107): APPEND-ONLY by comment (103-104). entity_type/entity_id no FK (91-92); event_type text (comment-only); commercial_track nullable (94); actor_type NOT NULL default 'system'. Idx (entity_type, entity_id, created_at) 106-107.
- **collab_events** (109-119): actor_type NOT NULL; event_type text; channel; payload. Idx (created_at DESC) 119.
- **learning_metrics_daily** (121-132): day date PK (122); counters; avg_efficiency numeric. No FK, no writer in code.
- **dataset_exports** (134-146): version_label UNIQUE (145); drive_path NOT NULL; actor_filter actor_type[] default {curator,collaborator} (138); manifests jsonb; checksum; row_counts jsonb; created_by. No FK.

#### 0008_stubs_judges_trends.sql
- **judges** (3-16): weight, reputation numeric; deleted_at. Comment 15-16: STUB, "do not mix into curator training extracts". No FK, no link to feedback_events.actor_ref.
- **trend_snapshots** (18-28): platform; captured_at; chart_name; payload. STUB (27-28). No FK.
- **shopping_list_items** (30-45): title; artist; source; fit_score numeric(6,3); status text default 'proposed' (36, comment-only values); song_id FK (37); approved_by. STUB (44-45).

#### 0009_gpu_sessions.sql
- **gpu_sessions** (29-48): provider text default 'runpod'; pod_id text (32, **not UNIQUE**); template_id; gpu_type default 'NVIDIA RTX PRO 6000' (34); status gpu_session_status default 'starting' (35); started_by_slack_user text (**no actor_type**); started_at; last_activity_at; stopped_at; stop_reason gpu_stop_reason (40); idle_minutes default 20; hard_cap_minutes default 240; endpoint_base_url; estimated_cost_usd numeric(10,4); meta jsonb. Idx (status, last_activity_at) 50-51; partial (pod_id) WHERE pod_id IS NOT NULL 53-55. **No single-active unique index.**
- **jobs** ALTER (58-59): `gpu_session_id uuid FK→gpu_sessions`; idx partial 61-63.

#### 0010_progression_pipeline.sql
- **soundcloud_accounts** (61-79): slack_user_id UNIQUE NOT NULL (63); actor_type NOT NULL (64); soundcloud_user_id NOT NULL; is_dj_identity bool (67); **access_token text NOT NULL (69) and refresh_token text (70) stored in plaintext**; token_expires_at; scopes; review_playlist_id; connected_at; last_poll_at; last_error; active. Partial UNIQUE idx `soundcloud_accounts_one_dj_idx` ON (is_dj_identity) WHERE is_dj_identity = true (82-84) — enforces at most one DJ row.
- **soundcloud_playlist_tracks** (87-104): soundcloud_account_id FK cascade (89); playlist_id; track_id; UNIQUE(playlist_id, track_id) (103); permalink_url NOT NULL; added_via source_kind default 'soundcloud_playlist' (97); song_id FK (100); processed_at. Partial idx (created_at) WHERE processed_at IS NULL (106-108).
- **source_events** (111-122): source_kind enum; song_id FK (116); playlist_track_id FK (117); slack_ingest_item_id FK (118). Idx (song_id, created_at) 124-125.
- **song_highlights** (128-140): song_id FK cascade (130); feedback_event_id FK (131); actor_type NOT NULL; start_ms/end_ms int; CHECK end>start (139); label; note. Idx (song_id, created_at) 142-143.
- **library_assets** (146-168): song_id FK cascade **NOT NULL** (148); song_highlight_id FK (149); feedback_event_id FK (150); kind library_asset_kind default 'other' (151); label NOT NULL; why_picked; start_ms/end_ms; CHECK (167); mix_setup jsonb (157); local_path/drive_path; actor_type NOT NULL (161); active bool. Idx (song_id, created_at) 170-171; (kind, active) 172-173. **No commercial_track column.**
- **songs ALTER** (175-185): progression_status progression_status NOT NULL default 'captured' (176); indexed_at (179); last_source_kind source_kind (182); idx (progression_status, updated_at) 184-185.
- **feedback_events ALTER** (187-194): why_picked text; reference_use reference_use; mix_setup jsonb NOT NULL default '{}'.

#### 0011_gemini_embeddings.sql
- ALTER TYPE `embedding_modality` ADD VALUE image/document/video (6, 12, 18), each in DO/EXCEPTION.
- INSERT `embedding_models` row `gemini-embedding-2-1536`, provider google, modality multimodal, dimensions 1536 (23-32), guarded by WHERE NOT EXISTS.
- COMMENT ON TABLE embeddings (34-35).

#### 0012_learning_and_work_ledger.sql
- **goals** (48-62): horizon goal_horizon default 'phase'; status goal_status default 'active'; target_date date; success_metric; progress jsonb; owner_slack_user; deleted_at. Partial idx (status, horizon) WHERE deleted_at IS NULL (64-66).
- **initiatives** (68-80): goal_id FK (70); status work_item_status default 'ready' (73). No idx on goal_id.
- **work_items** (82-101): goal_id FK (84); initiative_id FK (85); status work_item_status default 'backlog' (88); priority int; assignee_slack_user; blocked_reason; source text default 'manual' (92, comment-only values); source_ref_type text + source_ref_id uuid **no FK** (93-94); due_at; completed_at. Partial idx (status, priority, due_at) (103-105); partial (assignee_slack_user, status) (107-109). No idx on goal_id / initiative_id.
- **work_checkins** (111-124): week_start date; author_slack_user; actor_type NOT NULL; done/blocked/next summary. Idx (week_start, created_at) 123-124. No FKs.
- **learning_events** (128-142): kind learning_event_kind; lesson_id FK (131); summary NOT NULL; actor_type default 'system'. Idx (created_at DESC) 139-140; (lesson_id, created_at) 141-142.
- **lesson_applications** (144-158): lesson_id FK NOT NULL (146); planning_session_id FK (147); generation_id FK (148); decision_log_id FK (149); applied_at; outcome_linked_at; outcome_success bool. Idx (lesson_id, applied_at) 157-158. No idx on generation_id / decision_log_id.
- **learning_contradictions** (160-172): lesson_id FK NOT NULL (162); status contradiction_status default 'open'; claim_summary; counter_summary; **counter_ref_type/counter_ref_id, no FK** (166-167); resolution_notes; resolved_at. **No idx on lesson_id.**
- **playbooks** (174-184): code UNIQUE (176); title; body NOT NULL (178); version int; active. No FK, no writer in code.
- **taste_snapshots** (186-193): dataset_export_id FK (189); drive_path; metadata.
- **open_questions** (197-208): question NOT NULL; status open_question_status default 'open'; owner_slack_user; due_at; decision_notes; decided_at. No FK.
- **ship_calendar_entries** (210-221): planned_at NOT NULL; platform text default 'tiktok'; status text default 'planned' (215, comment-only); post_id FK (216); work_item_id FK (217). No idx on FKs.
- **ops_incidents** (223-236): severity text default 'info' (225, comment-only); source text NOT NULL (226, comment-only); message; payload; work_item_id FK (229); resolved_at. Partial idx (created_at DESC) WHERE resolved_at IS NULL (234-236). **No relayed_to_slack_at column.**
- **cost_daily** (238-246): day date PK (239); gpu_minutes; estimated_usd; session_count. No FK, no writer.
- **Seed** (248-259): north-star goal row, idempotent via WHERE NOT EXISTS. Target date 2027-12-31.

### 1.5 Totals
- 63 `CREATE TABLE` statements (63 distinct names; per-file counts 0002:10, 0003:4, 0004:4, 0005:8, 0006:6, 0007:9, 0008:3, 0009:1, 0010:5, 0012:13).
- 25 enum types created (0001:13, 0009:2, 0010:4, 0012:6) plus 3 values added to `embedding_modality` (0011). `job_status` is created once (0001) and reused by 0007.
- No enum name is created in two files, so there is no conflicting duplicate CREATE TYPE. The DO/EXCEPTION guards would silently keep an existing type with different values (see 3.6).

---

## 2. Schema vs PRD section 4 (`main_stage_prd.md` 148–296)

### 2.1 Tables in SQL but not named in PRD section 4
`embedding_models`, `embeddings`, `hook_candidates`, `judges`, `learning_events`, `learning_metrics_daily`, `retrieval_documents`, `rubric_grades`, `rubric_responses`, `shopping_list_items`, `slack_ingest_items`, `slack_messages`, `song_chords`, `song_lyrics`, `song_melodies`, `song_sections`, `source_events`, `taste_snapshots`, `trend_snapshots`.
(Several of these are named elsewhere in PRD, e.g. `rubric` and `judges` in prose; the table definitions are not in section 4.)

Notable: PRD section 4 names but does not column-specify `clip_elements`, `owned_element_versions` (PRD:206 gives columns for owned_elements only), `cost_daily` (PRD:293 by name only), `lesson_evidence`, `taste_snapshots`, and `experiments` (PRD:203, prose only).

### 2.2 Tables in PRD section 4 but NOT in SQL
- **`song_analysis`** — PRD:192 (allin1_*, btc_chords, whisperx_lyrics, clap_tags, essentia_research_tags, analyzer_versions JSONB). Missing entirely. Also referenced in PRD:179 grants. SQL instead has `song_sections`, `song_chords`, `song_melodies`, `song_lyrics`, `hook_candidates` (no equivalent for allin1 beats/downbeats, clap tags, analyzer versions).
- **`song_stems`** — PRD:193 (stem_type, storage_uri, model_used, sample_rate, bit_depth, lufs). Missing entirely. Also PRD:179 grants.
- **`ALTER` target `wfdj_*` roles** — PRD:176-180 (roles) absent; PRD:178 triggers absent.
- **PRD:207-ish `official_sounds.status`** — column absent (see 2.4).
- **`0013`** referenced at PRD:176 — file does not exist.

### 2.3 Enum mismatches (PRD:161-173 and PRD text)

| Enum | PRD values | SQL values (file:line) | Diff |
|---|---|---|---|
| `actor_type` | curator, collaborator, crowd, system, agent | same (0001:14-20) | match |
| `progression_status` | discovered, in_review, pending_curator, in_library, rejected, archived (PRD:162-164) | captured, ingested, awaiting_grades, scored, indexed, in_library, ready_to_create, created_from, rejected (0010:5-15) | **4 of 6 PRD values absent from SQL** (`discovered`, `in_review`, `pending_curator`, `archived`); `in_library` and `rejected` match; SQL `in_library` and `ready_to_create` are described as aliases (0010:11-12) |
| `hydration_status` | metadata_only, awaiting_deconstruct, deconstructing, hydrated, failed (PRD:165-167) | **absent**; no column on `songs` | missing |
| `intended_use_type` (PRD) | learn, cover_inspire, mix_fuel, skip_create | SQL name `reference_use` (0010:35-40), same values | **name mismatch**, values match |
| `commercial_track_type` (PRD) | commercial_clear, research_only, unknown | SQL name `commercial_track` (0001:120-124) | **name mismatch**, values match |
| `gpu_session_status` | STARTING, ON, DRAINING, STOPPING, OFF, ERROR, ORPHAN_KILLED (uppercase, PRD:170) | starting, on, stopping, off, failed (lowercase, 0009:5-11) | **case, values, and set differ**: DRAINING, ERROR, ORPHAN_KILLED missing; `failed` not in PRD |
| `job_status` | queued, claimed, running, succeeded, failed, dead_letter, canceled (PRD:171) | pending, claimed, running, succeeded, failed, cancelled (0001:108-115) | **`queued`→`pending`; `dead_letter` missing; `canceled` vs `cancelled` spelling** |
| `official_sound_status` | draft, submitted_to_distro, live_on_tiktok, retired (PRD:172) | **absent** | missing; PRD:207 publish gate cannot be enforced |
| `lesson_status` | proposed, approved, proven, challenged, retired, rejected (PRD:173) | candidate, probation, proven, retired, rejected (0001:25-33) | **proposed/approved/challenged missing; candidate/probation extra**. Internal conflict: 0012 `learning_event_kind` uses `lesson_proposed`, `lesson_approved`, `lesson_challenged` (0012:23-26) |
| `gpu_stop_reason` (PRD:284 comment as TEXT) | manual_stop, idle_20m, hard_cap_4h, force_0200_cst, health_timeout, orphan_reconcile | manual, idle, hard_cap, nightly_force, health_fail, error (0009:17-23) | **PRD is free TEXT with 6 specific values; SQL enum has 6 different values; `orphan_reconcile` missing** |
| `embedding_modality` / PRD `modality` CHECK (PRD:222) | text, audio, image, pdf, multimodal | text, audio, multimodal, image, document, video (0001:91 + 0011:6-18) | **PRD `pdf` vs SQL `document`; SQL `video` not in PRD** |
| `post_platform` / PRD `platform` TEXT (PRD:209) | tiktok, ig_reels, yt_shorts, mixcloud | tiktok, instagram_reels, youtube_shorts, mixcloud, soundcloud, other (0001:79-86) | **`ig_reels`/`yt_shorts` vs `instagram_reels`/`youtube_shorts`; SQL adds soundcloud, other; PRD is TEXT not enum** |
| `owned_element` kind (PRD:206 `element_type` TEXT) | synth_hook, vocal_chop, bassline, signature_tag | hook, vocal_chop, bassline, riser, signature, other (0001:129-136) | **only vocal_chop and bassline match; column also renamed** |
| `library_asset_kind` / PRD `asset_kind` TEXT (PRD:195) | vocal_stem_slice, drop_stem_slice, drum_oneshot, riser_fx, impact_fx, surge_preset, owned_element_slice | drop, sound, vocal_chop, bass, drum, hook, mix_move, other (0010:46-55) | **zero overlap** |
| `accept_reject` / PRD `verdict` (PRD:202) | accept, reject (CHECK) | accept, reject, abstain (0001:52) | **PRD excludes abstain; code (`rubric.ts:11`) allows abstain** |
| `release_status` | not in PRD | draft, registered_sound, distributed, live, taken_down | SQL-only |
| `rule_kind` / PRD `is_hard BOOLEAN` (PRD:185) | — | enum hard/soft (0001:36) | shape differs |
| `work_item_status` (PRD:293 says `todo | in_progress | blocked | done`) | todo, in_progress, blocked, done | backlog, ready, in_progress, blocked, done, cancelled (0012:15-17) | **`todo` absent; `backlog`/`ready`/`cancelled` extra** |
| `goal_*`, `learning_event_kind`, `contradiction_status`, `open_question_status`, `experiment_status`, `generation_status`, `slack_ingest_status`, `owned_element_kind`(see above) | — | SQL-only, except `experiment_status` referenced in PRD:203 by concept | not in PRD unless noted |

### 2.4 Column-level and table-level mismatches

**songs** (PRD:191 vs 0002:68-89, 0010:175-185)
- PRD `source_url TEXT UNIQUE` — SQL has **no source_url** column and no UNIQUE on it; SQL uses `external_platform, external_id` UNIQUE (0002:88). Dedupe by URL impossible.
- PRD `sc_track_id BIGINT` — absent.
- PRD `progression_status DEFAULT 'discovered'` — SQL default `captured` (0010:176).
- PRD `hydration_status` — absent.
- PRD `master_audio_uri` — absent (SQL: `local_path`, `drive_path`, 0002:76-77).
- PRD `duration_sec NUMERIC(7,2)` — SQL `duration_ms int` (0002:78).
- PRD `camelot_code` — SQL `camelot` (0002:81).
- PRD `loudness_lufs` — absent.
- PRD `commercial_track commercial_track_type` — SQL `commercial_track` (name only).

**song_highlights** (PRD:194 vs 0010:128-140): PRD `start_sec/end_sec NUMERIC(7,2)`, `actor_id TEXT`, `moment_type TEXT`, `notes` — SQL `start_ms/end_ms int`, `actor_ref`, `label`, `note`, plus `feedback_event_id`.

**library_assets** (PRD:195 vs 0010:146-168): PRD `highlight_id` (SQL `song_highlight_id`); PRD `song_id` **nullable** for standalone samples (SQL `NOT NULL`, 0010:148); PRD `name`, `storage_uri`, `bpm`, `camelot_code`, `bars`, `commercial_track NOT NULL`, `is_active` — SQL has `label`, `local_path/drive_path`, `active`, **no bpm, camelot, bars, storage_uri, commercial_track**.

**official_sounds** (PRD:207 vs 0005:28-40): PRD `distributor`, `isrc UNIQUE`, `status NOT NULL DEFAULT 'draft'`, `tiktok_sound_id`, `tiktok_sound_url`, `submitted_at`, `live_confirmed_at` — SQL has `external_sound_id`, `title`, `registered_at`, `platform`, no status/isrc/distributor/submitted_at/live_confirmed_at, and UNIQUE on (platform, external_sound_id) instead of isrc.

**releases** (PRD:208 vs 0005:42-57): PRD `release_date`, `master_stream_wav_uri`, `cover_art_uri`, `billing_entity` — SQL has `released_at` only; no URIs or billing entity.

**owned_elements / owned_element_versions** (PRD:206 vs 0005:3-26): PRD `title`, `bpm`, `camelot_code`, `midi_uri`, `stem_wav_uri`, `synth_patch_spec`, and `commercial_track CHECK (= 'commercial_clear')`. SQL has `name`, `is_signature`, nothing else; the commercial CHECK is absent (0005:22).

**generations** (PRD:199 vs 0003:14-34): PRD `parent_generation_id`, `template_rpp`, `rpp_project_uri`, `premaster_wav_uri`, `master_club_wav_uri`, `master_stream_wav_uri`, `video_mp4_uri`, `owned_element_id`, `owned_solo_start_sec/end_sec`, `qa_report JSONB NOT NULL`, `actor_type DEFAULT 'agent'`, `actor_id DEFAULT 'qwen_dsh'` — **none present in SQL**. SQL has `parent_song_id` (not in PRD), `prompt`, `params`, `worker_host`, `started_at`, `finished_at`.

**planning_sessions** (PRD:198 vs 0003:3-12): PRD `job_id FK`, `brief_text`, `gear INT CHECK (IN (1,2))`, `is_exploration`, `retrieved_asset_ids UUID[]`, `retrieved_lesson_ids UUID[]`, `active_goal_id`, `jev_route_payload` — none present. SQL `goal`, `context`, `status` (free text).

**decision_log** (PRD:200 vs 0003:40-53): PRD `decision_stage TEXT`, `actor_id TEXT NOT NULL`, `candidates_json`, `chosen_option`, `jev_probabilities`, `rationale`. SQL `decision_type`, `summary NOT NULL`, `actor_ref` nullable, `rules_used/lessons_used/genre_cards_used` (uuid[]), `payload`. **Column names differ for every non-shared field.**

**decision_outcomes** (PRD:201 vs 0003:61-70): PRD `decision_id`, `outcome_source`, `reward_score NUMERIC(6,3)`, `notes`, `recorded_at`. SQL `decision_log_id`, `outcome_type`, `success`, `score numeric(8,4)`, `notes`, `payload`, `created_at`.

**feedback_events** (PRD:202 vs 0004:4-22 + 0010:187-194):
- PRD `actor_id TEXT NOT NULL` — SQL `actor_ref TEXT` **nullable** (0004:7).
- PRD `overall_score` — SQL `overall` (0004:16).
- PRD `verdict TEXT CHECK (accept|reject)` — SQL `decision accept_reject` (0004:17), includes abstain.
- PRD `highlights_raw TEXT` — absent (SQL uses song_highlights).
- PRD `intended_use` — SQL `reference_use` (0010:191).
- PRD `target_type` values `'song','generation'` — SQL comment lists `'song | generation | post | clip | other'` (0004:8), no CHECK.
- SQL has `song_id`, `generation_id`, `payload`, `note` — not in PRD.

**experiments** (PRD:203): PRD is prose only; SQL matches the concept (min_n default 8, 0004:42, consistent with PRD "N >= 8").

**post_stat_snapshots** (PRD:210 vs 0005:93-105): PRD `capture_method TEXT` (enumerated), `official_sound_fan_videos INT`, `raw_evidence_uri TEXT`, `views/likes/...` INT. SQL: `fan_videos` (name), `raw jsonb`; **no capture_method, no raw_evidence_uri**.

**post_scores** (PRD:211 vs 0005:113-127): PRD `save_share_per_view NUMERIC(8,5)`, `baseline_median_ratio NUMERIC(6,2)`, `fan_video_delta_72h INT`, `pop_triggered BOOLEAN`, horizons 24h/72h/7d. SQL: `saves_per_view`, `shares_per_view`, `efficiency_score`, `efficiency_percentile`, `fan_video_score`, `vs_baseline_ratio`, `is_pop_candidate`, `formula_version`. **No horizon column**; the combined save_share metric is not present as a single column.

**posts** (PRD:209 vs 0005:71-87): PRD `generation_id` (FK), `platform_post_id`, `post_url`, `posted_at`, `follower_count_at_post`, `borrowed_song_popularity` — SQL `external_id`, `url`, `published_at`, **no follower_count_at_post, no borrowed_song_popularity**; SQL adds `clip_element_id`, `caption`, `metadata`.

**lessons** (PRD:235 vs 0006:3-21): PRD `scope_genre_id` (FK) — SQL `scope text`; PRD `supporting_post_count`, `distinct_weeks_confirmed`, `last_confirmed_at` — **absent**.

**playbooks** (PRD:236 vs 0012:174-184): PRD `markdown_body` — SQL `body`.

**rules** (PRD:185 vs 0002:53-66): PRD `is_hard BOOLEAN`, `domain`, `parameters JSONB NOT NULL`, `check_fn_name TEXT NOT NULL`, `updated_by_lesson_id` and CHECK `NOT (is_hard AND updated_by_lesson_id IS NOT NULL)`. SQL: `kind`, `title`, `description`, `check_fn` (nullable), `platform_scope`, `payload`, `active`. PRD check constraint absent.

**genres / genre_cards / genre_bridges** (PRD:186-187 vs 0002:3-51):
- `genres`: PRD `discogs_style_key`, bpm fields — SQL `discogs_style`, no bpm (fine, bpm in cards). PRD `slug` UNIQUE matches.
- `genre_cards`: PRD `bpm_min/bpm_typical/bpm_max`, `time_sig`, `swing_pct NUMERIC(4,2)`, `typical_keys TEXT[]`, `chord_vocabulary`, `drum_pattern_dna`, `instrument_palette`, `frequency_targets`, `hook_bar_placement INT`, `template_rpp_name`, `reference_wav_path`, `sample_size INT` — SQL has `tempo_bpm_min/max` only (no typical/max distinction at PRD form), `meter` (≈time_sig), `swing numeric(4,3)` (not pct), `chord_habits`, `drum_patterns`, `instruments`, `mix_targets`, `hook_placement TEXT` (PRD INT), `version`, `source`. **Missing**: typical BPM, typical_keys, frequency targets (as dedicated), template_rpp_name, reference_wav_path, sample_size. PRD's `template_rpp_name` is what generation uses; absent.
- `genre_bridges`: PRD `tempo_ratio TEXT` ('1:1','2:1','3:2','4:3'), `transition_recipe JSONB`, `attempts INT`, `win_rate NUMERIC(4,3)` — SQL `technique TEXT NOT NULL` (no tempo_ratio), `description`, `win_rate numeric(5,4)`, `sample_size`; no transition_recipe, no attempts. Column names `source_genre_id/target_genre_id` vs `from_genre_id/to_genre_id`.

**soundcloud_accounts / soundcloud_playlist_tracks** (PRD:190 vs 0010:61-104):
- PRD: "Stores **encrypted** Artist Pro OAuth refresh token" — SQL stores `access_token` and `refresh_token` **plaintext** (0010:69-70). No encryption column or mention.
- PRD `sc_track_id BIGINT UNIQUE`, `downloadable`, `ingested_at`, `added_via TEXT ('sc_poll'|'slack_review_add')` — SQL has `track_id TEXT`, `added_via source_kind` enum with values `soundcloud_playlist`, `review_add` (no `sc_poll`/`slack_review_add`), no downloadable, no ingested_at (`processed_at` instead).

**jobs** (PRD:241-265 vs 0007:65-82 + 0009:58-59) — largest mismatch set:
- PRD `queue_name TEXT CHECK (control|pod)` — **absent** (PRD:179 grants are keyed on `queue_name='pod'`, impossible).
- PRD `job_type` CHECK list of 7 (sc_poll, deconstruct_track, embed_entity, music_make, video_prep, ocr_stats, export_dataset) — SQL unconstrained text (0007:67); SQL comment lists different names (ingest, analyze, generate, export, stats_pull); code `JobType` lists yet another 4 (queue-worker.ts:10).
- PRD `status` default 'queued' vs SQL 'pending'.
- PRD `auto_boot_gpu BOOLEAN NOT NULL DEFAULT false` (PRD:249, "TRUE only for /music make") — **absent**. The GPU-boot guard has no column.
- PRD `error_text` — SQL `error_message`.
- PRD `lease_expires_at`, `heartbeat_at` — **absent**.
- PRD `slack_channel_id`, `slack_message_ts` — **absent**.
- PRD `actor_type NOT NULL`, `actor_id TEXT NOT NULL` — **absent** (SQL jobs has no actor at all).
- PRD `payload JSONB NOT NULL` (no default) — SQL `payload` default `{}`; minor.
- SQL `run_on`, `run_after`, `gpu_session_id`, `updated_at` — not in PRD (`run_on` comment: ttt-ci|runpod, which is a different routing concept).

**gpu_sessions** (PRD:269-291 vs 0009:29-48):
- PRD `runpod_pod_id TEXT UNIQUE` — SQL `pod_id text` **not unique** (0009:32).
- PRD `template_name`, `gpu_sku` — SQL `template_id`, `gpu_type`.
- PRD `started_by_actor_type` and `started_by_actor_id NOT NULL` (PRD:275-276, and PRD:82 says gpu_sessions enforces actor_type) — SQL has only `started_by_slack_user TEXT` (0009:36).
- PRD `boot_requested_at`, `vllm_ready_at`, `reaper_ready_at`, `idle_snooze_until`, `hard_cap_at` (default now()+4h), `hourly_rate_usd NUMERIC(6,3) default 2.690` — **absent**. SQL has `started_at`, `idle_minutes`, `hard_cap_minutes`, `endpoint_base_url`, `meta`.
- PRD `status` default 'STARTING' (uppercase) — SQL lowercase (see enum).
- PRD `stop_reason TEXT` with 6 specific strings — SQL typed enum (0009:40).
- **PRD B1 single-active lock** `CREATE UNIQUE INDEX uniq_single_active_gpu_session ON gpu_sessions ((1)) WHERE status IN ('STARTING','ON','DRAINING')` (PRD:289-291) — **absent from SQL**; two active sessions can coexist.

**PRD:199-ish `owned_element_id` and `generations` status** — see generations above.

**Work & ops registers** (PRD:293 vs 0012):
- PRD `work_items.status` `todo|in_progress|blocked|done` — SQL enum differs (2.3).
- PRD `ops_incidents.relayed_to_slack_at TIMESTAMPTZ NULL` — **absent**.
- PRD `cost_daily`, `provenance_events`, `collab_events`, `dataset_exports`, `goals`, `initiatives`, `work_checkins`, `open_questions`, `ship_calendar_entries` — present by name; column-level PRD spec is absent (PRD gives no columns for them).

**embedding_registry** (PRD:214-234 vs 0006:52-71 + 0006:74-79 + 0011):
- PRD: single table with `entity_type` CHECK (song, library_asset, lesson, playbook, genre_card, owned_element, manual_chapter), `entity_id`, `modality` CHECK (text, audio, image, pdf, multimodal), `model_code TEXT DEFAULT 'gemini-embedding-2-1536'`, `chunk_index SMALLINT`, `content_text TEXT NOT NULL`, `search_tsv` generated, **`embedding VECTOR(1536) NOT NULL`**, `metadata`, UNIQUE(entity_type, entity_id, modality, chunk_index, model_code), HNSW `idx_embed_hnsw … WITH (m = 16, ef_construction = 64)` and GIN `idx_embed_tsv`.
- SQL: **vector is in a separate `embeddings` table** (0006:74-79) linked by `registry_id` UNIQUE; `embedding_registry` has **no embedding, no content_text, no search_tsv, no chunk_index, no entity_type/entity_id** — it uses `model_id` FK + `source_table/source_id` + `content_hash` (0006:52-65). Entity-type CHECK absent. `entity_type` vs `source_table` naming differs.
- The 1536 dimension itself matches in both (see section 2.5).

**PRD 5.2 hybrid SQL** (PRD:313-330): queries `FROM embedding_registry` for `embedding` and `search_tsv` (PRD:319, 327). In SQL those columns are in `embeddings` (vector) and nowhere for tsv (no tsv on embedding_registry or embeddings). **The PRD query cannot run against the migrated schema.**

**Roles / triggers** (PRD:176-180): see 2.2. Not in migrations, documented as gap B9 in `docs/gap-audit-final.md:39`.

**Actor identity** (PRD:80-96 says "Process names never expand enum; populate `actor_id TEXT NOT NULL`"): SQL uses `actor_ref` (nullable) in feedback_events (0004:7), decision_log (0003:51), provenance_events (0007:93+97-98), collab_events (0007:112), learning_events (0012:134), playbooks n/a. Name and nullability differ everywhere.

### 2.5 Vector dimension
- SQL: `embeddings.embedding vector(1536)` (0006:77). `embedding_models.dimensions` CHECK>0 (0006:46) and the seeded row `gemini-embedding-2-1536` dimensions 1536 (0011:28). PRD: `VECTOR(1536)` (PRD:227), PRD 5.2 `vector(1536)` (PRD:318-321). `GOOGLE_EMBEDDING_DIM=1536` (.env.example:98).
- **No mismatch between 0006 and 0011 or PRD on dimension.** The inconsistency is structural: `embedding_models.dimensions` is not enforced against the `vector(1536)` column type (nothing ties them). Changing dimension means ALTER column + rebuild HNSW (acknowledged only in the 0006 comment, line 73).
- 0006 comment says "Default text embedding dim 1536 (adjust when model chosen...)" — stale framing since 0011 locked the model; not a bug.
- HNSW on `vector(1536)` is within pgvector's documented HNSW limit (2000 dims) — from knowledge, not executed.

### 2.6 PRD claims in section 4 that are absent from SQL or code (summary)
1. Append-only triggers (PRD:178) — absent.
2. Neon roles and grants (PRD:176-180) — absent (docs say 0013 or runbook).
3. `official_sound_status` enum and `official_sounds.status` (PRD:172, 207) — absent; publish gate (PRD:207) unenforceable.
4. `hydration_status` enum and `songs.hydration_status` (PRD:165, 191) — absent; PRD:198 `deconstruct` lifecycle has no column.
5. Single-active GPU unique index (PRD:289-291) — absent.
6. `jobs.queue_name`, `auto_boot_gpu`, `lease_expires_at`, `heartbeat_at`, `actor_type/actor_id` (PRD:243-263) — absent.
7. `song_analysis`, `song_stems` (PRD:192-193) — absent.
8. `embedding_registry.embedding`, `content_text`, `search_tsv`, HNSW m/ef (PRD:214-233) — absent; vector lives in `embeddings`.
9. `post_scores` horizons (PRD:211) — absent.
10. `ops_incidents.relayed_to_slack_at` (PRD:293) — absent.

---

## 3. Schema logic issues

### 3.1 Enforcement gaps (PRD-stated invariants not enforced)
- **Append-only** (decision_log 0003:39, feedback_events 0004:3, post_stat_snapshots 0005:92, provenance_events 0007:88): comment-only; no trigger/REVOKE. Any role with UPDATE/DELETE can mutate. (PRD:178 says trigger exists.)
- **Single active GPU session**: no unique constraint; `gpu_sessions.pod_id` not unique (0009:32). Two `on` rows are possible. Race-prone with the `jobs` claim path (queue-worker is not the GPU controller, but PRD:289 names this as B1 guard).
- **GPU boot guard**: no `auto_boot_gpu` column; `jobs.run_on` (0007:76) is a free-text routing hint only. The rule "accept never starts GPU" (`.env.example:4`, PRD:651) has no schema hook.
- **Publish gate**: `posts` has `clip_element_id` (0005:78) and `official_sound_id` (0005:79), but `official_sounds` has no status (0005:28-40). Gear-1 "must be live_on_tiktok" cannot be checked in SQL.
- **Commercial dual-track**: `library_assets` has no `commercial_track` (0010:146-168) — library drops, the most commercially sensitive samples, have no track marker. `owned_element_versions.commercial_track` (0005:22) has no CHECK; PRD:206 wants `commercial_clear` only for owned elements.
- **Training-data purity**: `feedback_events.actor_type` is NOT NULL (0004:6) and comment says filter by actor_type (0004:25). `judges` (0008:3-16) has no FK or constraint preventing its rows from being joined into training. `dataset_exports.actor_filter` default excludes crowd (0007:138) — good.
- **Lesson evidence**: `lesson_evidence.ref_id` (0006:32) and `learning_contradictions.counter_ref_id` (0012:167) have no FK; `lesson_evidence.evidence_type` is comment-only.
- **Lesson proof**: `experiments.min_n_per_variant` default 8 (0004:42) is present; enforcement of "exploration excluded from proof" is only the `is_exploration_derived` / `is_exploration` flags (0006:10, 0005:81); no check.
- **Hard rules immutability**: PRD:185 requires `CHECK (NOT (is_hard AND updated_by_lesson_id IS NOT NULL))`; absent (`rules` 0002:53-66 has no link column at all).
- **Playbooks sync**: PRD:236 says synced with `docs/agent-manual/00–09`; no version pointer besides `version int` (0012:179).

### 3.2 Missing foreign keys
- Genre and song FKs are present (e.g. `genre_bridges.to_genre_id`, 0002:41). The gaps are the following:
- `rules_used`, `lessons_used`, `genre_cards_used` `uuid[]` (0003:46-48): **cannot have FK**; orphan IDs possible.
- `feedback_events.target_id` (0004:9), polymorphic — no FK. Likewise `experiment_assignments.subject_id` (0004:67), `provenance_events.entity_id` (0007:92), `embedding_registry.source_id` (0006:57), `retrieval_documents.source_id` (0006:89), `lesson_evidence.ref_id` (0006:32), `learning_contradictions.counter_ref_id` (0012:167), `work_items.source_ref_id` (0012:94), `ops_incidents`. These are polymorphic; acceptable only with a registry-level trigger that does not exist.
- `songs.source_url` — no column; but `posts.url`/`external_id` ok.
- `soundcloud_playlist_tracks.song_id` FK exists (0010:100) — ok.
- `library_assets.song_id` FK present (0010:148) but PRD:195 says nullable standalone samples: SQL forbids standalone samples.
- `embedding_registry.superseded_by` FK self (0006:61) — ok.
- `rubric_grades.feedback_event_id` FK (0007:48) ok.
- `slack_ingest_items.song_id`/`generation_id` FK ok.
- `learning_events.lesson_id` FK ok.

### 3.3 Missing indexes for stated or obvious queries
- **Hybrid RAG (PRD:313-330 / embeddings join)**: no tsvector index on any table that holds vectors (`embeddings` has only HNSW, 0006:81-82). PRD:233 `idx_embed_tsv` missing. `retrieval_documents` has GIN (0006:100-101) but it is not joined to `embeddings`.
- **Queue claim (0007:84-86)**: partial index only on `status='pending'`. No index for the reaper (`status, claimed_at`) — and reaper is not in SQL anyway.
- **songs dedupe by URL**: none (no column). Only (external_platform, external_id).
- **FK columns without index** (not exhaustive; query-path relevant): `songs.primary_genre_id` (0002:82); `genre_bridges.to_genre_id` (0002:41); `generations.parent_song_id` (0003:17); `feedback_events.song_id` (0004:10); `clip_elements.*` (0005:61-63); `posts.generation_id`, `posts.official_sound_id` (0005:77,79); `official_sounds.owned_element_version_id` (0005:30); `releases.official_sound_id/owned_element_id/generation_id` (0005:49-51); `slack_ingest_items.song_id/generation_id` (0007:25-26); `rubric_responses.slack_ingest_item_id` (0007:37); `initiatives.goal_id` (0012:70); `work_items.goal_id/initiative_id` (0012:84-85); `lesson_applications.generation_id/decision_log_id` (0012:148-149); `learning_contradictions.lesson_id` (0012:162); `ship_calendar_entries.post_id/work_item_id` (0012:216-217); `ops_incidents.work_item_id` (0012:229); `taste_snapshots.dataset_export_id` (0012:189); `song_highlights.feedback_event_id` (0010:131); `library_assets.song_highlight_id/feedback_event_id` (0010:149-150); `source_events.playlist_track_id/slack_ingest_item_id` (0010:117-118); `soundcloud_playlist_tracks.song_id` (0010:100); `song_sections/song_chords/song_melodies/song_lyrics/hook_candidates.song_id` (all FK cascade, no idx).
- `song_*` child tables are all keyed by `song_id` with no index — lookups by song fan out to seq scans once populated.
- `embeddings` HNSW exists; `embedding_registry` lookups by `(model_id)` covered by UNIQUE prefix; by `entity` not applicable.
- `gpu_sessions`: status+last_activity idx (0009:50-51) supports watchdog. Good.
- `experiment_variants` UNIQUE covers experiment_id. Good.

### 3.4 Free-text enums (comment-only allowed values, no CHECK)
Free TEXT with comment-listed values (risk: typos, drift between code and PRD):
- `decision_log.decision_type` (0003:44), `outcome_type` (0003:64), `feedback_events.target_type` (0004:8), `experiment` subject_type (0004:66), `lesson_evidence.evidence_type` (0006:31), `embedding_registry.source_table` (0006:56) — free text, should be FK-ish or enum.
- `jobs.job_type` (0007:67), `jobs.run_on` (0007:76), `slack_ingest_items.source_kind` (0007:20), `provenance_events.event_type` (0007:93), `collab_events.event_type` / `channel` (0007:113-114), `ops_incidents.severity`/`source` (0012:225-226), `work_items.source` (0012:92), `ship_calendar_entries.status` (0012:215), `shopping_list_items.status` (0008:36), `planning_sessions.status` (0003:9), `generations`? (enum), `gpu_sessions.provider` default 'runpod' (0009:31).
- `playbooks.code` UNIQUE only.

### 3.5 Enum values the flow needs but don't exist
- `job_status`: no `dead_letter` (PRD:171), so exhausted-retry jobs have nowhere to go; `attempts`/`max_attempts` exist (0007:73-74) but nothing transitions to a terminal failure state.
- `gpu_session_status`: no `draining` (PRD:170; needed for graceful stop), no `orphan_killed` (needed for orphan reconcile), no `error` (only `failed`).
- `gpu_stop_reason`: no `orphan_reconcile`, `manual_stop` vs `manual`, `idle_20m` vs `idle`, etc. (PRD:284 uses different strings).
- `lesson_status`: no `challenged` (PRD:173) though 0012 has `lesson_challenged` event and a `learning_contradictions` table — the status the contradiction flow sets does not exist. `candidate/probation` vs PRD `proposed/approved` mismatch is an internal inconsistency with 0012:23-26.
- `progression_status`: 0010 has no `discovered`, `in_review`, `pending_curator`, `archived`; `in_library` and `ready_to_create` are aliases (0010:11-12) — an enum with duplicate semantics. `hydration_status` absent altogether.
- `official_sound_status`: absent (blocks publish gate).
- `work_item_status`: no `todo` (PRD:293). `backlog` default (0012:88).
- `accept_reject`: contains `abstain` (0001:52) which PRD:202 forbids for `verdict`; rubric code allows it (`rubric.ts:11`). Decide which is correct.
- `embedding_modality`: `document` vs PRD `pdf` (PRD:222).
- `post_platform`: `ig_reels`/`yt_shorts` in PRD vs `instagram_reels`/`youtube_shorts` (0001:81-82). PRD says `TEXT`, SQL uses enum — pick one.

### 3.6 Migration-order and dependency checks
- Forward references: none found. Each `REFERENCES` target is created in an earlier file or earlier in the same file (e.g., `work_items` 0012:82 before `ship_calendar_entries` 0012:210; `lessons` 0006 before `learning_events` 0012:128; `dataset_exports` 0007 before `taste_snapshots` 0012:186; `slack_ingest_items` 0007 before `source_events` 0010:111). OK.
- ALTERs to earlier tables: `jobs` (0009:58), `songs` (0010:175-185), `feedback_events` (0010:187-194) — all after creation. OK.
- `0001` defines `job_status` and 0007 reuses it, and `job_status` is not redefined in 0009/0010. OK.
- `0011` uses `ALTER TYPE ... ADD VALUE` inside `DO` blocks: PG12+ allows this in a transaction but newly added values cannot be used in that same transaction. 0011 does not use the new values in the same transaction (INSERT at 0011:23-32 uses `'multimodal'` which already exists). Safe on PG12+; **unverified on the actual Neon version**.
- Re-runnability: most statements are `IF NOT EXISTS` / DO-guarded / `WHERE NOT EXISTS`. Non-idempotent items: none found in DDL; COMMENTs and ALTER ... ADD COLUMN IF NOT EXISTS are fine. However there is **no `schema_migrations` ledger**, so `apply.sh`/`apply.ps1` re-run every file every time (0*.sql).
- **No transaction wrapping**: each file is run with `psql -f` with `ON_ERROR_STOP=1`; a failure mid-file leaves partial DDL (e.g., 0010 would leave some tables created). `--single-transaction` is not used (apply.sh:15, apply.ps1:13).
- **Unsafe DO-guard pattern**: 0009 and 0010 `CREATE TYPE` inside `DO ... EXCEPTION WHEN duplicate_object` silently keeps an existing type with **different** values. If PRD-style uppercase `gpu_session_status` or PRD `progression_status` was ever created in Neon by hand (PRD:162, 170 literally show those types), 0009/0010 would silently no-op and the schema would diverge without error. Not hypothetical: the PRD block at PRD:161-173 is shaped like a migration.

### 3.7 Orphan / vestigial tables
- No writer in code and no FK in/out: `learning_metrics_daily` (0007:121-132), `cost_daily` (0012:238-246), `trend_snapshots` (0008:18-28, STUB), `judges` (0008:3-16, STUB), `shopping_list_items` (0008:30-45, STUB), `playbooks` (0012:174-184, PRD:236 says synced from docs — no sync code), `taste_snapshots` (only FK out to dataset_exports), `open_questions` (0012:197-208), `work_checkins` (0012:111-124), `collab_events` (0007:109-119; no writer), `provenance_events` (0007:89-107; no writer; PRD says required for dual-track).
- `retrieval_documents` (0006:86-98): no FK, no writer; `retrieve.ts` TODO says "tsvector search on retrieval_documents / lessons" (src/rag/retrieve.ts:47-48), so it is intended but unpopulated.
- `song_sections`, `song_chords`, `song_melodies`, `song_lyrics`, `hook_candidates` (0002:94-157): not in PRD; no writer; may duplicate PRD's `song_analysis` JSONB (2.2). Two parallel models of the same analysis.
- `rules` (0002:53-66): no FK/link from `decision_log.rules_used` (uuid[] unenforceable); no writer; `check_fn` text is "application-level validator name" (0002:59) and no code references it.
- `genre_cards.source`, `lessons` vs `playbooks` — no link.
- `embedding_models` and `embeddings`: `embeddings` is the only vector store; `embedding_models` has no FK to `embeddings`.

### 3.8 Other schema-level bugs / risks
- `songs`: `UNIQUE (external_platform, external_id)` (0002:88) — NULLs allow duplicate songs for manual/Slack uploads (external_platform NULL). Use NULLS NOT DISTINCT (PG15+) or partial unique.
- `soundcloud_playlist_tracks` UNIQUE(playlist_id, track_id) (0010:103) — ok.
- `posts` UNIQUE(platform, external_id) (0005:86) — NULL external_id allowed repeatedly; if drafts are inserted before URL exists, duplicates are fine but the constraint then does nothing. Acceptable but note.
- `official_sounds` UNIQUE(platform, external_sound_id) (0005:39) — same NULL caveat.
- `decision_log` has no `UNIQUE` on a natural key; fine for append-only.
- `goals` seed (0012:249-259): `WHERE NOT EXISTS (horizon='north_star' AND deleted_at IS NULL)` — correct idempotency. But a soft-deleted north-star followed by a new one gets reseeded on re-run; minor.
- `soundcloud_accounts`: `access_token` plaintext (0010:69), `refresh_token` plaintext (0010:70). PRD:190 says encrypted. Security mismatch. `.gitignore` covers `.env` but DB holds tokens in clear; any `wfdj_readonly` grant that includes `soundcloud_accounts` would leak them (PRD:180 says readonly is non-secret tables only — no grant enforces this).
- `jobs.payload NOT NULL default {}` (0007:70) — PRD payload NOT NULL no default; trivial.
- `gpu_sessions.hourly_rate_usd` absent; `estimated_cost_usd` (0009:44) has no formula or trigger.
- `post_scores` — no horizon; multiple scores per post not distinguishable (3.1 above).
- `clip_elements` has no FK index on `owned_element_version_id` and no `posts` linkage index; minor.
- `planning_sessions.status` free text default 'open' (0003:9) vs `closed_at` — no check.

---

## 4. Code (`src/`)

### 4.0 Typecheck
- `tsc -p tsconfig.json --noEmit` (run read-only): **passes**, exit 0. `strict`, `noUnusedLocals`, `noUnusedParameters` are on and still pass.
- No test script in `package.json`; no test files. `npm run` scripts: build, typecheck, dev:bot, dev:worker, job:export, db:migrate (`package.json`).

### 4.1 `src/config.ts` (37 lines) — implemented
- Loads `.env` via dotenv (L4), validates `process.env` with zod (L6-23, parse at L27). Exports `config`, `ActorType`, `actorTypeForSlackUser` (L29-37).
- Declared vars (L7-21): DATABASE_URL, SLACK_BOT_TOKEN, SLACK_APP_TOKEN, SLACK_SIGNING_SECRET, SLACK_CHANNEL_INGEST/GRADES/GEN/STATS/OPS, SLACK_USER_BRYSON, SLACK_USER_GRAYSON, LOCAL_MEDIA_ROOT (default ./media), GDRIVE_MEDIA_PATH, GDRIVE_DATASETS_PATH, WORKER_ID (default local-dev), WORKER_POLL_MS (default 5000).
- **Bug (L7)**: `DATABASE_URL: z.string().min(1).optional()`. If `.env` contains a blank `DATABASE_URL=` line (the `.env.example` pattern), `envSchema.parse` **throws at import** with a ZodError rather than reaching the friendly "DATABASE_URL is not set" path in `db/client.ts:11`. Same for any non-optional-empty string. Fix: `.optional().transform(v => v || undefined)` or `.min(1).or(z.literal(''))`.
- Env names vs `.env.example`: all declared names exist in `.env.example`. `SLACK_CHANNEL_GRADES` and `SLACK_CHANNEL_GEN`, `SLACK_CHANNEL_STATS`, `SLACK_CHANNEL_OPS` are declared but **never read** by any code path (only `SLACK_CHANNEL_INGEST` is used, `bot.ts:66`).
- `.env.example` names **not read by any `src` file** (partial list, from grep): SLACK_TEAM_ID, SLACK_CHANNEL_BRAIN, GDRIVE_ROOT, CACHE_ROOT, CACHE_SLACK_FILES_TTL_DAYS, CACHE_EXPORTS_TTL_DAYS, LOG_LEVEL, TZ, WFDJ_ENV_FILE, TAILSCALE_*, RUNPOD_* (all), QWEN_*, SOUNDCLOUD_* (all), GOOGLE_EMBEDDING_MODEL, GOOGLE_EMBEDDING_DIM, GOOGLE_APPLICATION_CREDENTIALS, GOOGLE_CLOUD_PROJECT/LOCATION, GEMINI_API_KEY, NEON_AI_GATEWAY_*, JEV_*, CDM_*, SCALEDOWN_API_KEY, ANTHROPIC_API_KEY, OPENAI_API_KEY, HF_TOKEN, WORKER_LEASE_TTL_SEC, DATABASE_URL_MUSIC, DATABASE_URL_READONLY, DSH_REAPER_PLUGIN. Most belong to unbuilt components (expected), but `WORKER_LEASE_TTL_SEC` implies a lease the worker does not implement.
- Env read outside config: `process.env.PORT` (`bot.ts:97`), `process.env.WORKER_ONCE` (`queue-worker.ts:110`). `WORKER_ONCE` is not in `.env.example` or config.
- `DATABASE_URL_MUSIC` / `DATABASE_URL_READONLY` (PRD:179-180): not in config; the pod agent role separation is not representable in code.

### 4.2 `src/db/client.ts` (24 lines) — implemented, minimal
- Lazy `pg.Pool` (L9-17), `max: 5`, `connectionString: config.DATABASE_URL`. `query` helper (L19-24).
- **Risk**: no `pool.on('error', …)` handler; an idle-client error on Neon (connection drop, idle timeout) emits an unhandled `error` event and will crash the process. Add a handler.
- **Risk**: no `ssl` option. Works only if the connection string carries `sslmode=require`. Neon requires TLS; unverified against the actual `.env` value.
- Message at L11 references `.env.example` correctly.
- Does not set `search_path` or role; PRD:179 role separation (wfdj_app vs wfdj_music) is not implemented here; all consumers use one DATABASE_URL.

### 4.3 `src/jobs/export-dataset.ts` (46 lines) — stub (plan only)
- `buildExportPlan` (L23-31) produces plan. Implemented correctly for pure logic.
- **Bug (L27)**: `drivePath: \`${config.GDRIVE_DATASETS_PATH}/v${safe}\``. The SQL comment shows `version_label` as `v0.1.0` (0007:136), so `safe` is `v0.1.0` and the path becomes `.../vv0.1.0`. Double `v`.
- `actorFilter` hard-coded `['curator','collaborator']` (L28) — matches SQL default (0007:138) and PRD "never crowd" — good; not configurable, which is fine.
- `runExport` (L33-43): **stub**. The TODOs (L36-39) are: query feedback_events by actor_type; write JSONL; INSERT dataset_exports with checksum/row_counts. None implemented; logs "stub — no DB write yet" (L41). Does not touch Neon at all (no `query` import).
- **Side effect on import (L45-46)**: top-level `await runExport(version)` runs on any `import` of this module. Only `npm run job:export` should run it. Move under a main-module guard.
- Default version `0.0.0-dev-${Date.now()}` (L45) — every run is a new label; dataset_exports.version_label is UNIQUE (0007:145), so re-runs with the same label would fail once implemented.
- `manifests` names (L11-14, L29) match the SQL comment (0007:140) — consistent.
- `buildExportPlan` `replace(/[^a-zA-Z0-9._-]/g,'_')` lets `..` through (dot is allowed): a label `..` yields `v..`; harmless since it is prefixed, but note.

### 4.4 `src/rag/retrieve.ts` (54 lines) — partial (pure function implemented, retrieval stubbed)
- `rrfFuse` (L24-36): **correct** Reciprocal Rank Fusion; rank is 1-based (`index + 1`, L31), k default 60 (L21, L26) — matches PRD:313 (k=60). Good.
- `retrieve` (L42-54): **returns `[]` always** (L53). All four TODO steps (L45-49) unimplemented. Silent empty result makes "no results" indistinguishable from "not wired".
- Type mismatch: `RetrieveQuery.modality?: 'text' | 'audio'` (L10) vs SQL enum (text, audio, multimodal, image, document, video) and PRD:222 (text, audio, image, pdf, multimodal). Image/PDF/video queries cannot be expressed.
- Intended join (TODO L47-48): "Vector search on embeddings JOIN embedding_registry; tsvector search on retrieval_documents / lessons". This matches the SQL (vector in `embeddings`) but **not PRD 5.2** (`FROM embedding_registry` with `embedding` and `search_tsv`, PRD:319-327). Code and PRD disagree on where vectors live.
- The BM25 leg per TODO targets `retrieval_documents` / `lessons` but PRD 5.2 targets `embedding_registry.search_tsv`. Three-way disagreement (code, PRD, SQL) on which table holds BM25.
- `RetrieveHit.registryId` (L18) fits the SQL design; the PRD design has no separate registry id.

### 4.5 `src/slack/rubric.ts` (34 lines) — implemented schema, prompt text only
- `rubricSchema` (L4-12): 7 fields: hook_strength, dancefloor_energy, brand_fit (int 1–5), release_ready (bool), overall (int 1–5), note (optional, default ''), decision enum `accept|reject|abstain` (L11).
- **Gap vs PRD**: PRD:202 defines a 10-field rubric (hook_strength, dancefloor_energy, brand_fit, release_ready, overall, why_picked, highlights_raw, mix_setup, intended_use, verdict). Code covers 6 of those 10 (`decision` ≈ `verdict`); **missing: why_picked, highlights_raw, mix_setup, intended_use**. PRD:651 lists "10-field rubric live" as an MVP exit criterion.
- `decision` includes `abstain` (L11) — PRD:202 `verdict CHECK (accept|reject)` excludes it. SQL `accept_reject` enum (0001:52) includes `abstain`. Code and SQL agree; PRD disagrees.
- `formatRubricPrompt` (L16-33): builds Slack mrkdwn text; the prompt tells the user to "Reply with a grade (modal/slash TBD)" (L25) — there is **no reply parser**, so the rubric cannot be answered (see bot.ts below). Fields listed (L26-32) do not include the four PRD fields.
- Mrkdwn injection: `title` interpolated into `*${title}*` (L28-29) unescaped; a `*` or `_` in a track title breaks formatting. Minor.
- `opts.title ?? 'untitled'` (L20): `??` does not replace `''`. `bot.ts:37` passes `input.text`, which is `''` for file-only messages, so the prompt says `Track: **`. Bug.

### 4.6 `src/slack/bot.ts` (102 lines) — skeleton with socket-mode wiring
- Starts only when `SLACK_BOT_TOKEN`, `SLACK_APP_TOKEN`, `SLACK_SIGNING_SECRET` are all set (L11-13, L55). Env names match `.env.example` (lines 15-17). Good.
- `handleIngestMessage` (L23-39): **no persistence**. TODO L31 (INSERT slack_messages + slack_ingest_items; download file). Returns `ingestItemId = 'pending-${messageTs}'` (L32). That is **not a UUID** and cannot be stored in `slack_ingest_items.id` or `rubric_responses.slack_ingest_item_id` (uuid, 0007:17,37). Once persistence lands, this must change.
- `hasFile` (L29) is accepted and never used in the function body (only passed through).
- `handleRubricGrade` (L41-53): validates via `rubricSchema.safeParse` (L46) — good; **no persistence** (TODO L50, which also says "enqueue generate on accept"). The PRD:651 rule "accept never starts GPU" is therefore not implemented anywhere; there is no enqueue at all.
- **Not wired**: `handleRubricGrade` is not called from any Bolt listener. Only `app.message` (L63-86) and `app.command('/wfdj-grade')` (L89-95, placeholder TODO text) exist. There is no `app.action`/`app.view` handler, so grades cannot be submitted through Slack.
- Channel filter (L66): applies only when `SLACK_CHANNEL_INGEST` is set; if unset, the bot ingests from every channel it is in. `SLACK_CHANNEL_GRADES` and `SLACK_CHANNEL_GEN` are unused.
- `teamId` comes from `message.team` (L70-73) with fallback `'unknown'`. `SLACK_TEAM_ID` (.env.example:18) is never read; `slack_messages` UNIQUE(team, channel, ts) (0007:13) will get `'unknown'` when the field is absent.
- `messageTs: message.ts ?? String(Date.now())` (L77) — fallback creates a synthetic ts that will not match Slack's ts format; would break UNIQUE dedupe semantics once persisted. Minor.
- `say({ text, thread_ts })` (L82-85) posts the rubric in-thread. Fine.
- `process.env.PORT` (L97) — not in config; in Socket Mode, `app.start(port)` does not need a port; the value is misleading.
- `console.log('[ingest]', {... text ...})` (L34) and `console.log('[grade]', { ... grade })` (L51) log user text and grade notes to stdout. Acceptable for dev; note for prod logging.
- Bot-message filter (L64): ignores `subtype === 'bot_message'` and messages without `user`. The bot's own rubric posts are excluded — good.

### 4.7 `src/workers/queue-worker.ts` (116 lines) — partially implemented, **bugs**
- Claim query (L36-54): `UPDATE jobs ... WHERE id = (SELECT id FROM jobs WHERE status='pending' AND run_after <= now() ORDER BY priority, created_at LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING ...`. **The SKIP LOCKED pattern is in place** (L49), despite the stale TODO at L35 ("use SKIP LOCKED ... once live"). The pattern is correct.
- `attempts = attempts + 1` (L42) on claim, but **`attempts` is never compared to `max_attempts`** anywhere (grep: no read). A failing job is never retried or dead-lettered.
- **Bug — jobs stuck forever on failure**: `tick()` (L84-104) sets `running` (L92-95), runs `runJob`, then `succeeded` (L97-100). The `catch` (L101-103) only logs. On any throw, the row stays `claimed` or `running` permanently: no failed status, no error_message, no finished_at, no lease expiry (the schema has no lease columns, 0007:65-82). There is no reaper.
- **Bug — unknown job types wedge the queue**: `asJobType` (L21-32) throws for any value outside `ingest|generate|stats_pull|export`. The claim has already set `claimed` and incremented `attempts` (L38-42), so the row is orphaned. The SQL comment (0007:67) lists `analyze`, and PRD:244-245 lists seven different types (`sc_poll`, `deconstruct_track`, `embed_entity`, `music_make`, `video_prep`, `ocr_stats`, `export_dataset`). Any PRD-type job will wedge.
- `runJob` (L58-82): all branches are `console.log` stubs (L63, 67, 71, 75). `generate` (L65-68) and `export` (L73-76) do not call anything; `export` does not call `jobs/export-dataset.ts`.
- `JobType` (L10) and `JobRow` (L12-19) are hand-typed; `JobRow.run_on` (L18) is nullable text (SQL `run_on` text, 0007:76). No runtime validation of `payload`.
- `tick()` (L84-104): not awaited by `setInterval` (L113-115) — **ticks can overlap** when a job runs longer than `WORKER_POLL_MS` (default 5000, config.ts:22). Each tick claims a new job, so one process can run unbounded concurrent jobs. Add an in-flight flag.
- `UPDATE jobs SET status='running'` (L93) runs as a separate statement after the claim, with no `WHERE status='claimed' AND claimed_by=$2` guard. Minor race-free only by accident.
- Status values written by code: `claimed`, `running`, `succeeded` — all exist in SQL `job_status` (0001:108-115). `pending` is what it selects. Consistent with SQL, inconsistent with PRD (`queued`, `dead_letter`).
- `WORKER_ONCE` (L110) read via `process.env` (not config) — not in `.env.example`.
- Top-level `await tick()` (L111) is valid under `"type":"module"` (`package.json`) with NodeNext.
- The claim does set `updated_at` (L43).
- No `finished_at` on failure; `error_message` is never written (column exists at 0007:72).
- The `payload` passed to `runJob` is not validated (`Record<string, unknown>`, L15).

### 4.8 Code vs schema — table and column references
| Code reference | Where | Exists in SQL? |
|---|---|---|
| `jobs` (status, claimed_by, claimed_at, attempts, run_after, priority, created_at, updated_at, run_on, finished_at, payload, result?) | queue-worker.ts:36-100 | Yes (0007:65-82). `result` not read by code. |
| `jobs.error_message` | not written by code | Yes (0007:72) — unused, see bug above |
| status `'claimed'`, `'running'`, `'succeeded'`, `'pending'` | queue-worker.ts:39,93,98,47 | Yes, in `job_status` (0001:108-115) |
| `export_dataset` manifest names | export-dataset.ts:11-14 | Matches SQL comment 0007:140 |
| `dataset_exports.version_label`, `actor_filter` defaults | export-dataset.ts:26-29 | Matches 0007:134-146 (not written) |
| `feedback_events` (actor_type filter) | export-dataset.ts:37 (TODO) | Yes; column `actor_type` exists (0004:6) |
| `embeddings JOIN embedding_registry`; `retrieval_documents`; `lessons` | retrieve.ts:47-48 (TODO) | Yes (0006); conflicts with PRD 5.2 |
| `rubric_grades`, `rubric_responses`, `feedback_events`, `slack_messages`, `slack_ingest_items` | bot.ts:31,50 (TODO) | Yes (0007, 0004); code persists none |
| `generate` job for "accept" | bot.ts:50, queue-worker.ts:65 | No link: `accept` does not insert a job. |
| `decision_log`, `generations`, `songs`, `library_assets` | none in code | Yes in SQL; no code uses them |

No code references `gpu_sessions`, `soundcloud_*`, `official_sounds`, `posts`, `post_stat_snapshots`, `post_scores`, `lessons` (writes), `embedding_registry` (writes), `playbooks`, `goals`, `ops_incidents`, `cost_daily`. All PRD pipelines beyond Slack ingest and the job loop are unbuilt.

### 4.9 Components named in PRD sec 9.2 (progression) with no code
- SoundCloud playlist poller (`sc_poll`) — no `soundcloud` code anywhere in src (PRD:563-575 backlog).
- `/review add` (PRD:651) — absent.
- Rubric grade persistence, feedback_events writes — absent (bot.ts:50).
- Embedding writer, hydration, deconstruct_track, GPU lifecycle (PRD §7.3), RunPod client — absent.

### 4.10 Migration runners
- `apply.sh` (18 lines): `set -euo pipefail`, requires DATABASE_URL, iterates `"$ROOT"/0*.sql` in glob order (lexicographic; 0001…0012 sort correctly), `psql -v ON_ERROR_STOP=1 -f`. **No ledger, no single transaction** (see 3.6).
- `apply.ps1` (17 lines): same loop via `Get-ChildItem -Filter '0*.sql' | Sort-Object Name`; `$ErrorActionPreference='Stop'`; checks `$LASTEXITCODE`. Equivalent behaviour. Invoked by `npm run db:migrate` (package.json: `powershell -ExecutionPolicy Bypass -File ./migrations/apply.ps1`).
- Both scripts pass the connection string as a positional/`$DATABASE_URL` argument; secrets come from env, not from the file. OK.
- Neither script applies roles or triggers (PRD:176-178) and there is no `0013`.
- `apply.sh` line `ROOT="$(cd "$(dirname "$0")" && pwd)"` — fine on bash.

---

## 5. Gaps and unverified claims

### 5.1 Not verified in this run
- **SQL not executed.** No Postgres/Neon was available; every DDL statement is verified by reading only. Syntax errors could exist (none spotted). Recommend `psql` dry-run against a scratch Neon branch or PG16 container: `psql -v ON_ERROR_STOP=1 -f` each file in order.
- **Neon PG version** unknown; findings that depend on version: `gen_random_uuid()` (built-in PG13+; pgcrypto also loaded), `ALTER TYPE ... ADD VALUE` inside DO (PG12+ safe here), `NULLS NOT DISTINCT` (not used, would need PG15+).
- **pgvector HNSW dim limit (2000)** — from knowledge, not checked against installed pgvector version.
- **PRD 4.1 `CREATE UNIQUE INDEX ... ((1)) WHERE status IN (...)`** — singleton-expression unique index; valid PG idiom from knowledge, not executed.
- **PRD 5.2 SQL** — not executed; the FROM/column mismatch (2.4) is by reading.
- **Append-only enforcement, roles, GRANTs** — absent from repo; cannot be verified from migrations. `docs/gap-audit-final.md:39` (B9) says the same. Whether any were applied manually to Neon is **unknown**; the repo cannot tell.
- **Neon-side state**: no way to see whether live Neon has any table/enum that differs from these files (e.g., PRD-shaped `gpu_session_status` or `progression_status` created by hand). Recommend `\dT+` and `\d` on the live DB before trusting this audit's column list.
- **`.env` values** not read (only `.env.example`, with values redacted). `DATABASE_URL` SSL mode unknown.
- **Runtime behavior** of bot.ts (Socket Mode, Bolt event shapes) not run; no Slack tokens. `tsc` pass does not prove runtime correctness.
- **Worker** not run against a DB; the stuck-job behaviour (4.7) is by reading.
- **`docs/progression-pipeline.md`, `docs/rag-embeddings.md`, `docs/learning-and-ledger.md`** referenced by migrations (0010:2, 0011:2, 0012:2) — not read in this pass (out of scope). Those docs may define enum values differently; the progression enum mismatch (2.3) may be intentional drift vs PRD — needs the senior auditor to decide which is canonical.
- **`docs/canonical-names.md`** (names lock) not read in full; it may pin the enum/column names that differ from PRD. Check before reporting names as wrong.

### 5.2 Claims in PRD section 4 I could not map to any file
- "`0013` / Ops Runbook" roles (PRD:176) — runbook not found under docs by the grep for `wfdj_music|wfdj_app|0013`. Docs only mention the gap (B9).
- PRD:178 "`BEFORE UPDATE OR DELETE` trigger" — no trigger in any file.
- PRD:190 "encrypted" OAuth refresh token — no encryption code or column.
- PRD:198 "`planning_sessions.job_id`" — no `jobs` link exists in SQL.
- PRD:209 "`posts.generation_id UUID FK`" — exists in SQL but nullable (0005:77), PRD implies required.

### 5.3 Open questions for the senior auditor
1. Which is canonical for `job_status`/`jobs` columns: SQL 0001/0007/0009 or PRD:241-265? The PRD block is a full rewrite; SQL is the running source.
2. Which is canonical for `lesson_status` (SQL candidate/probation vs PRD proposed/approved/challenged) given 0012's `lesson_*` event kinds already use proposed/approved/challenged?
3. Where do vectors live: `embeddings` (SQL, 0006) or `embedding_registry.embedding` (PRD:214-227)? PRD 5.2 and retrieve.ts TODO disagree.
4. Does `abstain` belong in `verdict`/`accept_reject` (SQL, code) or not (PRD:202)?
5. `progression_status`: PRD vs 0010 values; `docs/progression-pipeline.md` may settle it.
6. Should `song_analysis`/`song_stems` (PRD) be added, or are `song_sections`/`song_chords`/`song_melodies`/`song_lyrics`/`hook_candidates` (SQL) the replacement? Both exist in different forms.

### 5.4 Summary counts
- Migrations: 12 files, 63 CREATE TABLE, 25 CREATE TYPE (+3 ADD VALUE), 0 functions, 0 triggers, 0 roles/grants, 0 views, 0 RLS policies.
- Schema vs PRD section 4: ~19 SQL tables not in PRD sec 4; 2 PRD tables missing (`song_analysis`, `song_stems`); ~12 enums with value/name mismatches; ~10 PRD invariants unenforced (see 2.6).
- Code: 7 src files; 2 fully stubbed (`retrieve.ts` retrieve(), `export-dataset.ts` runExport); bot.ts persists nothing and grades are unwired; queue-worker.ts has a stuck-job bug on any failure or unknown job_type; config.ts DATABASE_URL empty-string crash; tsc passes.
