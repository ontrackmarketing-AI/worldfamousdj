# PRD Ingestion Audit 01: Sections 1-5

Source: `C:\Users\Owner\Downloads\main_stage_prd.md` (666 lines total). Read in full: lines 1-356 (preamble, sections 1-5). Lines 357-666 were skimmed only to resolve cross-references (sections 6-12). Line numbers below refer to `main_stage_prd.md`.

Cross-reference targets checked on disk:
- All 13 companion docs named at L9 exist under `C:\worldfamousdj\docs\` (ADR.md, agent-daw-manual.md, access-and-cli-profiles.md, jev-decisions.md, learning-and-ledger.md, rag-embeddings.md, progression-pipeline.md, runpod-ops.md, ttt-ci-bootstrap.md, music-brain-spec.md, slack-ops.md, tailscale-acl.md, neon-ai-gateway.md, impl-plan.md), plus `gap-audit-final.md`, `canonical-names.md`, and `agent-manual/`.
- `C:\worldfamousdj\migrations\` contains `0001` through `0012` plus `apply.sh` and `apply.ps1`. There is no `0013`.

---

## 1. Section-by-section summary

### Preamble (L1-9)
- L5 "Self-Contained Blueprint Mandate": claims the PRD alone is enough for an engineering team or coding agent to build the whole system end-to-end.
- L7 "Authoritative Precedence": ADR locks in `docs/ADR.md` win over historical notes. Build blockers: close Phase -1/0.5 specs (`docs/gap-audit-final.md`) and Bryson operational IDs `T1-T11` (`docs/canonical-names.md`) before production cutover.
- L9 lists 13 companion runbooks "mirrored and unified into this master spec". The PRD does not say which content is mirrored, so drift between the PRD and those files is possible (see Section 5).

### Section 1: Goal and Bottom Line (L13-30)
- L15 Goal: studio to a Texas festival stage or a sold-out DFW headline show (300-500 cap) by December 2027. EDC stage in 2028 is the stretch goal.
- L19 Gear 1 ("attention"): mashups, drop reveals, curated requests across country, pop, hip-hop, Latin, rock, EDM. Posted 2-3 times a day with Bryson on camera. Borrowed songs, so not releasable to DSPs.
- L20 Gear 2 ("ownership"): each clip carries one owned element. When a clip pops, that element becomes a full original track within 1-2 weeks, is released, and becomes an owned TikTok sound.
- L22 Key rule: fan videos credit to an owned sound only from the moment the official sound exists (cites FUGA). Indie distributors (SoundOn, DistroKid) need 2-7 business days to ingest, fingerprint, and index an Official Sound.
- L24-26 Three operational laws:
  1. Pre-Release Distribution Gate: owned element is distributed as a 15-30 s official sound before any Gear 1 clip carrying it is queued. Requires `official_sounds.status = 'live_on_tiktok'`.
  2. Acoustic Fingerprint Solo Window: 3.0-5.0 s of the owned element solo, with borrowed stems muted "<= -60 dBFS".
  3. 5-Sound Ready Buffer: at least 5 `live_on_tiktok` owned elements at all times.
- L28 Brain: starts with music theory and genre rules, then learns from Slack grades (Bryson, Grayson) and owned-sound fan video/save/share data.
- L30 "Honest odds": main stage under a year is "possible but rare". Cites Fish56Octagon (no link). Most breakouts take 2-3 years (no source).

### Section 2: End-to-End Flywheel (L34-61)
Nine-step ASCII pipeline (L38-59):
1. Capture: SoundCloud "WFDJ Review" poller OR Slack `/review add`.
2. Ingest metadata: Slack 10-field rubric (score, drops/sounds, mix notes, why). HARD RULE (L42): Accept promotes to library only and never boots GPU.
3. Lossless hydration: attach Beatport/Pool WAV/AIFF, enqueue a dormant deconstruct job that runs on the next GPU boot.
4. Pod deconstruction: BS-RoFormer + HTDemucs v4 stems, allin1 Beat-1 grid, BTC chords, WhisperX.
5. Index: save `library_assets` and `gemini-embedding-2` (1536d) vectors in Neon.
6. On-demand create: `/music make [brief]` boots RunPod RTX PRO 6000 running `wfdj-pod-worker`.
7. Studio loop: RAG + Jev rerank, then `dsh` + Qwen3.8-27B, then hard-rules pre-filter, then headless REAPER with genre `.RPP`, Surge XT/sfizz, sample vault, then Matchering 2.0, then `wfdj-audio-qa` gate.
8. Video and publish gate: verify `official_sounds='live_on_tiktok'`, `wfdj-video-prep` (FFmpeg 9:16 MP4), post to `#wfdj-gen`, Bryson/Grayson grade, TikTok manual tap (IG/YT/Mixcloud APIs "at scale").
9. Scoreboard: Display API + `#wfdj-stats` Vision OCR / Chartmetric, then 72h Pop Detector (">=15-post floor"), then Gear 2 Original Sprint and weekly Claude lessons, then Neon.
- L61 Progression: shared playlist, Slack score, library (assets + mix setup + hydrated stems/beatgrids), then separate `/music make`. Exploration is ~15-20% labeled experiments.

### Section 3: Users, Ownership, Identities and Security (L65-144)
- 3.1 Roles table (L69-76), six rows:
  - Curator (Bryson): Slack grades, WAV hydration, lesson approval, distributor uploads, TikTok tap-to-publish, live sets.
  - Collaborator (Grayson): adds songs via `/review add`, grades, library notes. Slack slash commands only for GPU: `/music start|stop|status|make|extend`. Never touches RunPod UI or `RUNPOD_API_KEY`.
  - Control services `wfdj-bot`, `wfdj-worker`, `wfdj-watchdog` on host `ttt-ci` (OS user `wfdj`).
  - Ops agents: Claude Code and Codex, prose helpers, DB migrations via Neon MCP, learning engineering in tmux. "Never primary DAW music-maker."
  - Music Studio Agent: Qwen3.8-27B inside DeepSeek Harness (`dsh`) on RunPod PRO 6000 (`studio` user). Local vLLM at `127.0.0.1:8000/v1`. Drives REAPER, synths, stem and mastering CLIs through path-jailed, Jev-gated wrappers.
  - Decision model: Jev 1.14 via Neon AI Gateway. Typed probabilities for RAG rerank, answerability, explore/exploit, and destructive tool-call gating. Never generates prose or music.
- L78 Non-goals (MVP): custom chat infra, curator native app, public crowd-judge page, Clerk auth, mixing curator and crowd labels, always-on music GPU, requiring non-technical users to open RunPod UI.
- 3.2 (L80-96): PostgreSQL enum `actor_type` = `('curator','collaborator','crowd','system','agent')` (L85). Process names populate `actor_id TEXT NOT NULL`. Table of actor_id conventions. Only curator and collaborator rows are training-eligible. Crowd is deferred.
- 3.3 (L98-105): two-partner conflict rules. Additive metadata for `song_highlights` and `mix_setup`. State precedence: Bryson accept gives `in_library` regardless; Bryson reject gives `rejected`; Grayson accept first gives `in_library` unless Bryson already rejected; Grayson reject first gives `pending_curator` until Bryson "confirms or overrides".
- 3.4 (L107-144): Tailscale grants JSON (L111-138). Three grants: owners and crew to control on tcp:22; control to studio on tcp:8000; owners to studio on tcp:22 and tcp:8000. Crew to studio denied (L141). Secrets matrix (L142-144):
  - `/etc/wfdj/env` on ttt-ci (0640 root:wfdj) holds `DATABASE_URL` (wfdj_app), Slack tokens, `RUNPOD_API_KEY`, `NEON_AI_GATEWAY_KEY`, `GOOGLE_GENAI_API_KEY`, SoundCloud OAuth, Shared Drive SA and R2 keys.
  - RunPod pod env (`studio` user): only `DATABASE_URL_MUSIC`, `NEON_AI_GATEWAY_KEY`, `HF_TOKEN`, scoped Shared Drive/R2 media credentials. Pod errors go to `ops_incidents`, and `wfdj-watchdog` posts them to `#wfdj-ops` within 15 s.

### Section 4: Database Schema, Neon Postgres `0001`-`0012` (L148-293)
- 4.1 (L152-180):
  - Extensions: pgcrypto, vector (pgvector), pg_trgm (L156-158).
  - Core enums (L161-173): `actor_type`, `progression_status` (discovered, in_review, pending_curator, in_library, rejected, archived), `hydration_status` (metadata_only, awaiting_deconstruct, deconstructing, hydrated, failed), `intended_use_type`, `commercial_track_type` (commercial_clear, research_only, unknown), `gpu_session_status` (STARTING, ON, DRAINING, STOPPING, OFF, ERROR, ORPHAN_KILLED), `job_status` (queued, claimed, running, succeeded, failed, dead_letter, canceled), `official_sound_status` (draft, submitted_to_distro, live_on_tiktok, retired), `lesson_status` (proposed, approved, proven, challenged, retired, rejected).
  - DB roles (L176-180): `neon_owner` (DDL), `wfdj_app` (CRUD, no DROP or TRUNCATE on append-only tables, enforced by "BEFORE UPDATE OR DELETE trigger" per L178), `wfdj_music` (grants listed L179), `wfdj_readonly` (L180).
- 4.2 Table blueprint by layer:
  - Layer 1-2 (L184-187): `rules` (L185, incl. CHECK forbidding lesson updates to hard rules), `genres` and `genre_cards` (L186, 20+ columns incl. `confidence DEFAULT 0.350`), `genre_bridges` (L187).
  - Layer 3 (L189-195): `soundcloud_accounts` and `soundcloud_playlist_tracks` (L190), `songs` (L191), `song_analysis` (L192), `song_stems` (L193), `song_highlights` (L194), `library_assets` (L195).
  - Layer 4 (L197-203): `planning_sessions` (L198, `gear CHECK IN (1,2)`), `generations` (L199, with `qa_report` JSONB), `decision_log` (L200, append-only), `decision_outcomes` (L201), `feedback_events` (L202, 10-field rubric, append-only, `verdict CHECK IN (accept, reject)`), `experiments` / `experiment_variants` / `experiment_assignments` (L203, described only, N >= 8 per variant).
  - Layer 5 (L205-211): `owned_elements` and `owned_element_versions` (L206), `official_sounds` (L207, publish gate rule), `releases` (L208, described only), `posts` (L209), `post_stat_snapshots` (L210, append-only), `post_scores` (L211, 24h/72h/7d rollups, `pop_triggered` default false).
  - Layer 6 (L213-236): `embedding_registry` full DDL (L215-233), with HNSW index `m=16, ef_construction=64` and GIN index on `search_tsv`. `lessons`, `lesson_evidence`, `lesson_applications`, `learning_contradictions` (L235, described only). `playbooks` (L236).
  - Layer 7 (L238-293): `jobs` full DDL (L241-265), `gpu_sessions` full DDL (L269-287) with partial unique index `uniq_single_active_gpu_session ON gpu_sessions ((1)) WHERE status IN ('STARTING','ON','DRAINING')` (L289-291). Work and ops registers (L293, names only): `goals`, `initiatives`, `work_items`, `work_checkins`, `open_questions`, `ship_calendar_entries`, `ops_incidents`, `cost_daily`, `provenance_events`, `collab_events`, `dataset_exports`.

### Section 5: Multimodal RAG, ScaleDown CDM, Jev 1.14 (L297-353)
- 5.1 (L301-306): `gemini-embedding-2` at 1536 dims via Matryoshka, unit-normalized so cosine equals inner product (L303, cites Google docs). Text entities embedded on insert or update by `wfdj-worker` on ttt-ci (L305). Audio entities (`library_assets` slices and `owned_elements`) sliced to <=30 s, 16 kHz mono, embedded with a text descriptor, producing two linked `embedding_registry` rows (`modality='audio'` and `'text'`) (L306).
- 5.2 (L308-340): `retrieve(brief, filters)` in `src/rag/retrieve.ts` (L310). Pre-filter (L312): `is_active`, compatible Camelot keys, `commercial_clear` when gear=2. Hybrid candidate fetch K=40 with RRF k=60 (L313-314). SQL CTEs `vec` and `fts` over `embedding_registry`, final `LIMIT 30` (L316-339).
- 5.3 (L342-353): Jev 1.14 over HTTPS via Neon AI Gateway (`NEON_AI_GATEWAY_BASE_URL` + `NEON_AI_GATEWAY_KEY`). Four call sites (table L346-351):
  1. `jev.rerank_and_answerability`: keep top 8 with relevance >= 0.55. Warn Slack if answerable_prob < 0.35. Outage: fail-open to RRF top 8.
  2. `jev.explore_exploit_route`: target ~15-20% exploration. Outage: deterministic every-6th-generation explore.
  3. `jev.gpu_start_gate`: allow or block automated GPU boots. Outage: fail-closed for automated triggers; explicit human `/music start` allowed if lock clear.
  4. `jev.tool_call_gate`: allow, deny, or ask_human for `delete_track`, `render_overwrite`, `execute_lua`. Outage: fail-closed (deny) on destructive verbs.
- L353 ScaleDown CDM: when Slack threads, DAW Lua error logs, or playbooks exceed 12,000 tokens, ScaleDown Compress/Extract condenses them into cited bullet facts.

---

## 2. Named components, tools, models, services and vendors

Line numbers are within sections 1-5 unless marked (x-ref) for sections 6-12.

| Name | Where | Role as specified |
|---|---|---|
| Qwen3.8-27B | L51, L75, L299 | Music studio LLM, driven inside `dsh` on RunPod. ADR (`docs/ADR.md` L73) specifies "official FP8 + MTP + >=256K context". R2 (x-ref L580) specifies `--max-model-len 262144`, `--reasoning-parser qwen3`, `--tool-call-parser qwen3_coder`. |
| DeepSeek Harness (`dsh`) | L51, L75 | Skills and tool loop that runs against local vLLM at `127.0.0.1:8000/v1`. Name implies a DeepSeek relationship; not explained. |
| vLLM | L75, L130 | Local inference server on pod, port 8000, reachable only from `tag:wfdj-control`. |
| RunPod RTX PRO 6000 | L49, L273, L285, L299 | GPU SKU for `wfdj-pod-worker`. Template `wfdj-pro6000-qwen-dsh` (L272). Hourly rate `2.690` (L285), "$2.69/hr" (L299). |
| `wfdj-pod-worker` | L75, L95 | Pod process that claims Neon jobs with `wfdj_music`. |
| RunPod API | L143, L74 | `RUNPOD_API_KEY` held only on ttt-ci. |
| Neon Postgres | L148, L150 | Source-of-truth DB with PITR. Migrations `0001`-`0012`. |
| Neon MCP | L74 | Ops agents' DB access. `wfdj_readonly` profile for Grayson. |
| Neon AI Gateway | L76, L143, L344 | HTTPS entry to Jev 1.14. Env vars `NEON_AI_GATEWAY_BASE_URL`, `NEON_AI_GATEWAY_KEY`. |
| Jev 1.14 | L76, L344-351, L405 | Decision model. Four call sites. Vendor and model id are not named in sections 1-5 (see docs/jev-decisions.md). |
| ScaleDown CDM | L353 | Text compression. "Compress/Extract". CDM acronym not expanded. |
| gemini-embedding-2 | L47, L157, L223, L303 | Multimodal embedding model. 1536d. `model_code` default `'gemini-embedding-2-1536'` (L223). |
| Google Gemini API / `GOOGLE_GENAI_API_KEY` | L143, L303 | Embedding API. Key on ttt-ci only. |
| `wfdj-worker` | L73, L305 | ttt-ci worker that embeds text entities. |
| `wfdj-bot` | L73, L95 | Socket Mode Slack bot. |
| `wfdj-watchdog` | L73, L95, L144 | Posts pod errors to `#wfdj-ops` within 15 s. Orphan and idle GPU guard. |
| `wfdj-video-prep` | L54, L73 | FFmpeg 9:16 MP4 muxer on ttt-ci CPU. |
| `wfdj-audio-qa` | L52 | Deterministic DSP QA gate, final step of studio loop. |
| `wfdj-reaper-proxy` | L405 (x-ref) | Path-jailed Jev-gated front for REAPER MCP/CLI. |
| Headless REAPER | L51 | Digital audio workstation. Genre `.RPP` templates. |
| Surge XT | L51, L186, L195 | Synth plug-in. `instrument_palette` maps to Surge patch tags. Patches indexed in `library_assets` (`asset_kind='surge_preset'`). |
| sfizz | L51, L186 | Sampler plug-in for multi-sampled instruments. |
| Matchering 2.0 | L52 | Reference-matching mastering step. Full spec is x-ref L440. |
| BS-RoFormer | L45 | Stem separation (vocals, instrumental). Model version not stated. |
| HTDemucs v4 | L45, L193 | Stem separation for drums, bass, other. |
| allin1 | L45, L192 | Beat-1 and downbeat grid, segments. |
| BTC Chords | L45, L192 | Chord recognition. Abbreviation not expanded. |
| WhisperX | L45, L192 | Word-level lyric alignment. |
| Essentia | L192 | `essentia_research_tags`. Purpose not stated. |
| CLAP | L192 | `clap_tags`. Purpose not stated. |
| Discogs | L186 | `discogs_style_key` source. |
| Beatport / Pool WAV | L43 | Lossless audio sources for hydration. Acquisition process not specified. |
| SoundCloud Artist Pro / OAuth | L39, L190 | Poller source for "WFDJ Review" playlist. |
| Slack (Socket Mode) | L39, L41, L73, L100, L144, L348, L57 | Grading UX and ops channels: `#wfdj-grades`, `#wfdj-gen`, `#wfdj-ops`, `#wfdj-brain`, `#wfdj-stats`. |
| TikTok SoundOn | L22 | Distributor for Official Sounds. Cited to homepage only. |
| DistroKid | L22, L207 | Distributor. Uncited. |
| TikTok Display API | L57, L210 | Stats capture method `tiktok_display_api`. |
| TikTok manual tap | L55 | Publishing method for TikTok. |
| FUGA | L22, L635 (x-ref) | Distributor documentation cited for Official Sound credit rules. |
| Chartmetric | L57, L210 | Stats source `chartmetric_api`. |
| Instagram Reels / YouTube Shorts / Mixcloud | L55, L209 | Platforms in `posts.platform`. APIs noted "at scale". |
| Tailscale ACL grants | L109-139 | Network access control. |
| 1Password vault `WorldFamousDJ` | L142 | Secret store. |
| Cloudflare R2 | L143, L191 | Media storage (`r2://`). |
| Google Shared Drive | L143, L191 | Media storage (`gdrive://`). |
| Claude Code and Codex | L74 | Ops agents. |
| Clerk | L78 | Explicitly excluded. |
| `ttt-ci` | L73 | Host. Not defined. |
| Matryoshka Representation Learning | L303 | Dimension reduction technique. |
| pgvector HNSW, pg_trgm, pgcrypto | L156-158, L232 | Postgres extensions. |
| Reciprocal Rank Fusion (RRF) | L313-314 | Fusion of vector and BM25-like rankings. |
| `Surge`, `sfizz`, `.RPP` templates | L413, L415-420 (x-ref) | Five genre `.RPP` templates. |

Migrations-side components not named in sections 1-5 but present on disk (see Section 4 cross-checks): `qdrant_point_id` in `embedding_registry` (0006 L60), `embedding_models` (0006 L41, seeded in 0011 L23-31), `judges`, `hook_candidates`, `rubric_grades`, `rubric_responses`, `trend_snapshots`, `taste_snapshots` (0008 and related).

---

## 3. Data flow: origin to sink

Each step notes what is undefined or used before it is created.

**3a. Track intake (SoundCloud or Slack)**
- Origin: SoundCloud poller (L39) writes `soundcloud_playlist_tracks` (L190). Slack `/review add` (L39, L190 `added_via='slack_review_add'`) also originates.
- Sink: `songs` (L191) with `source_url UNIQUE`, `progression_status DEFAULT 'discovered'`.
- Gap: `soundcloud_playlist_tracks` has no FK to `songs`. Which process creates the `songs` row, and when does status move `discovered` to `in_review`? Neither is specified. `in_review` is never assigned in sections 1-5.

**3b. Grading**
- Origin: Slack 10-field rubric (L41, L202).
- Sink: `feedback_events` (L202, append-only), `song_highlights` (L194), `mix_setup`.
- Gap: `feedback_events.target_id UUID NOT NULL` has no FK (polymorphic over `songs` and `generations`).
- Gap: nothing in sections 1-5 says who writes `songs.progression_status` after a grade. Section 3.3 (L103-105) describes state transitions but no trigger, job, or service is named.
- Gap: `verdict` CHECK is `('accept','reject')` (L202). L103-105 introduce `pending_curator` as a state but no way to record it in `feedback_events`.

**3c. Accept to hydration to deconstruction**
- Origin: Accept (L42), Beatport/Pool WAV attached (L43).
- Sink: `songs.master_audio_uri` (L191, `gdrive://` or `r2://`), `songs.hydration_status` (L191), `jobs` row with `job_type='deconstruct_track'` (L245) and `auto_boot_gpu=false` (L249).
- Gap: `jobs.queue_name` for `deconstruct_track` is not stated. The PRD says the job is "dormant" (L43) and runs "on next GPU boot" (L43). If it is on queue `pod`, the pod's `wfdj_music` role can only `SELECT, UPDATE` jobs where `queue_name='pod'` (L179).
- Gap: `songs.bpm`, `musical_key`, `camelot_code`, `duration_sec`, `loudness_lufs` (L191) are required by the pre-filter (L312) but no step populates them. `allin1` outputs beats and downbeats (L192), but BPM and key derivation is not stated.
- Gap: `commercial_track` default is `'unknown'` (L191), and the gear-2 pre-filter requires `commercial_clear` (L312). Who sets it, and when, is not specified.
- Gap: Beatport and Pool acquisition is a manual step with no table or field for the source.

**3d. Deconstruction writes**
- Origin: pod (L45).
- Sink: `song_analysis` (L192), `song_stems` (L193). `wfdj_music` has INSERT on both (L179).
- Break: `wfdj_music` has no UPDATE on `songs` (L179), but the pod must set `songs.hydration_status` to `hydrated` (L191). Either the grant list is incomplete or the status update has no writer.
- Gap: `song_stems.storage_uri` (L193) requires a write to R2 or Drive. The pod holds the scoped media credentials (L144), so this path is consistent, but the upload step is not described.

**3e. Indexing**
- Origin: `songs` metadata, `lessons`, `playbooks`, `genre_cards`, `docs/agent-manual/*.md` (L305). `library_assets` slices and `owned_elements` (L306).
- Sink: `embedding_registry` (L215-233).
- Gap: L306 says two linked rows are produced. The DDL (L215-233) has no link column (no `pair_id` or `sibling_id`). The linkage is not representable.
- Gap: the registry has `entity_type`, `entity_id`, but no FK, so `entity_id` can point at a deleted row.
- Gap: `content_text` (L225) is the BM25 source. For audio entities, the transcript or summary producer is not named. The text descriptor example (L306) is hand-written.
- Gap: `to_tsvector('english', ...)` (L226) is English-only. Latin genres (L186, `latin_tech`; L19) will have Spanish lyrics. The PRD does not address this.

**3f. /music make: planning and retrieval**
- Origin: `/music make [brief]` (L49, L51). Creates a `jobs` row with `job_type='music_make'` (L245) and `auto_boot_gpu=true` (L249).
- Sink: `planning_sessions` (L198) with `brief_text`, `gear`, `retrieved_asset_ids UUID[]`, `retrieved_lesson_ids UUID[]`, `jev_route_payload`.
- Break: `retrieve()` (L310) returns rows from `embedding_registry` (`reg_id`, `entity_type`, `entity_id`, L332-336). `planning_sessions.retrieved_asset_ids` expects `library_assets.id`. The mapping from `entity_id` (or `reg_id`) to `library_assets.id` is not stated. The SQL filter `entity_type = ANY($2)` (L320) has no value specified.
- Break: the pre-filter (L312) says `library_assets` is restricted by `is_active`, Camelot compatibility, and `commercial_track`. The SQL (L316-339) queries only `embedding_registry`. It never joins `library_assets`, so those fields are not checked in the SQL.
- Gap: `commercial_track` is not a column of `embedding_registry`, so the gear-2 rule cannot be enforced in the shown SQL.
- Gap: the Camelot compatibility rule is named in `rules.code 'hard.camelot_compat'` (L185) but not cross-referenced here.

**3g. Jev rerank and routing**
- Origin: RRF top 30 (L342-351).
- Input to `jev.rerank_and_answerability`: "Brief + Top 30 RRF chunks" (L348). Output `ranked_ids: [{"id": "...", "relevance": 0.94}]` (L348).
- Break: the id in `ranked_ids` is not defined as `embedding_registry.id`, `entity_id`, or `library_assets.id`.
- Sink: `decision_log` (L200) with `jev_probabilities JSONB`, `candidates_json`, `chosen_option`. `decision_stage` values are defined as TEXT (L200) and do not match the four call sites (see Section 5).
- Gap: `jev.explore_exploit_route` returns `variant_id` (L349). `experiment_variants` has no DDL (L203).

**3h. Generation output**
- Origin: studio loop (L51-52).
- Sink: `generations` (L199) with `rpp_project_uri`, `premaster_wav_uri`, `master_club_wav_uri`, `master_stream_wav_uri`, `video_mp4_uri`, `owned_element_id`, `owned_solo_start_sec`, `owned_solo_end_sec`, `qa_report JSONB`, `commercial_track DEFAULT 'unknown'`.
- Gap: `generations` has no `status` column. Migrations define `generation_status` (0001 L41) and `generations_status_idx`. The PRD does not say which states a generation can be in while it is being built, QA'd, or failed.
- Gap: `owned_solo_start_sec` and `owned_solo_end_sec` (L199) have no CHECK for the 3.0-5.0 s window (L25) and no reference time base (song-relative or generation-relative).
- Gap: `generations.commercial_track` defaults to `'unknown'` (L199). The gear-2 pre-filter (L312) only admits `commercial_clear` library assets, so the output's status is not derived from its inputs.
- Gap: `qa_report` keys (L199) are `passed`, `lufs_club`, `true_peak_dbtp`, `sub_phase_corr`, `max_silence_sec`, `vocal_collision_bars`. The thresholds for these are in x-ref sections 6-7 and not restated here.

**3i. Publish gate and posting**
- Origin: generation with `video_mp4_uri` (L199).
- Gate: `official_sounds.status='live_on_tiktok'` (L207, L24).
- Sink: `posts` (L209) with `official_sound_id UUID NULL FK` (nullable).
- Break: L24 says gear-1 clips with an owned element must not be queued until `live_on_tiktok`. L207 says the gate applies to posts "linked via `clip_elements`". `clip_elements` is not defined in sections 1-4. `posts` has no status column, so "queued" has no representation. The gate cannot be enforced from the PRD's DDL alone.
- Gap: `official_sounds.isrc UNIQUE` (L207) with no defined duplicate-handling path.
- Gap: no record of the 5-sound buffer count (L26). It is computed from `official_sounds` but no view, query, or enforcement is named.

**3j. Stats and scoring**
- Origin: Display API, Vision OCR, Chartmetric (L57). Capture method recorded in `post_stat_snapshots.capture_method` (L210).
- Sink: `post_stat_snapshots` (L210, append-only), `post_scores` (L211).
- Gap: `post_scores.pop_triggered` default false (L211). The pop threshold is not in sections 1-5. The only pop number is the ">=15-post floor" at L58, which is a cold-start floor, not a pop test.
- Gap: `post_scores.baseline_median_ratio` (L211) has no defined baseline (median of what, over what window).
- Gap: `post_stat_snapshots.official_sound_fan_videos INT` (L210) has no stated source. TikTok Display API (L57) may not expose this; the PRD does not say.
- Gap: `posts.borrowed_song_popularity NUMERIC(5,2)` (L209) has no stated source or scale.

**3k. Learning and lessons**
- Origin: `decision_outcomes` (L201) with `outcome_source` of `slack_grade` or `post_72h_score` and `reward_score`.
- Gap: the reward formula is undefined. Nothing says how a grade or a 72h score becomes `reward_score NUMERIC(6,3)`.
- Gap: lesson approval is named as a curator task (L71) but `lessons` (L235) has no `approved_by` or approval audit field.
- Gap: `rules.updated_by_lesson_id` (L185) has no FK to `lessons`.
- Gap: how a soft rule's `parameters` JSON is updated by a lesson is not specified.

**3l. GPU lifecycle and cost**
- Origin: `/music start` and `/music make` (L72), `jev.gpu_start_gate` (L350).
- Sink: `gpu_sessions` (L269-287). Partial unique index (L289-291).
- Gap: `cost_daily` (L293, name only) is the input to `jev.gpu_start_gate` (L350). No DDL.
- Gap: `hard_cap_at` (L282) is computed at insert with `now() + interval '4 hours'`. Changing the cap after insert requires an UPDATE. The PRD does not say whether `gpu_sessions` rows are append-only.
- Gap: `stop_reason` (L284) is a TEXT with a comment list (`manual_stop`, `idle_20m`, `hard_cap_4h`, `force_0200_cst`, `health_timeout`, `orphan_reconcile`). It is not a CHECK or enum, and the values differ from the `gpu_session_status` enum.

**3m. Operational incidents**
- Origin: pod errors (L144) via `wfdj_music` INSERT on `ops_incidents` (L179).
- Sink: `ops_incidents` (L293, name only, with `relayed_to_slack_at` per L293).
- Gap: no DDL for `ops_incidents`. The mechanism by which `wfdj-watchdog` detects new rows within 15 s (L144) is not stated (poll interval, LISTEN/NOTIFY, or other).

**3n. Tool-call gate**
- Origin: `dsh` tool call (L351) through the mandatory proxy (L351).
- Sink: `decision_log` (L200) with stage `jev_tool_gate` (L200).
- Gap: `ask_human` (L351) has no approval record table, no timeout, and no defined behavior when the human never responds.

**3o. Actor identity**
- Origin: Slack user IDs via env vars `SLACK_USER_BRYSON` and `SLACK_USER_GRAYSON` (L92-93).
- Sink: `actor_id` across `feedback_events`, `decision_log`, `provenance_events`, `collab_events`, `gpu_sessions`, `jobs`, `generations`, `song_highlights`.
- Gap: the enum-bearing table list in L82 omits `jobs`, `generations`, and `song_highlights`, which also carry `actor_type` (L261, L199, L194). See Section 5.

---

## 4. Gaps

### 4a. Referenced but never specified (no DDL or definition in sections 1-5)
- `clip_elements` (L207). Migrations define it (0005 L59). Not in the PRD.
- `experiments`, `experiment_variants`, `experiment_assignments` (L203). Named only.
- `owned_element_versions` (L206). Named only.
- `releases` (L208). Described in prose, no types.
- `lessons` child tables: `lesson_evidence`, `lesson_applications`, `learning_contradictions` (L235). Named only.
- `ops_incidents` (L144, L293). Named only.
- `cost_daily` (L293, L350). Named only.
- `provenance_events`, `collab_events` (L82, L293). Named only. Used as the audit trail in section 3.2 and x-ref L531.
- `dataset_exports` (L293). Named only.
- Work and ops registers (L293): `goals`, `initiatives`, `work_items`, `work_checkins`, `open_questions`, `ship_calendar_entries`. Named only. `work_items.status` values are given (L293).
- `embedding_models` (not in PRD; exists in 0006 and 0011, and in `docs/rag-embeddings.md` L110, L140). The PRD's `model_code` (L223) is TEXT with no FK to such a table.
- The Neon DB role grants in `0013` (L176-180). Migration `0013` does not exist.
- `soundcloud_accounts` (L190): only the columns named in prose.
- `song_stems.stem_type` (L193), `library_assets.asset_kind` (L195), `song_highlights.moment_type` (L194), `posts.platform` (L209), `post_stat_snapshots.capture_method` (L210), `genres.slug` values (L186), `jobs.job_type` (L245) are TEXT with prose lists and no CHECK in several cases.
- `decision_log.decision_stage` (L200) is TEXT. The list is not an enum or CHECK.
- `feedback_events.target_type` (L202) is TEXT with no CHECK.
- `gpu_sessions.stop_reason` (L284) is TEXT with a comment list, not an enum.
- Dependency: `wfdj-theory-check`, `wfdj-reaper-proxy`, `wfdj-audio-qa`, `wfdj-video-prep` are named in section 2 but their inputs and outputs are only partly described. Most are x-ref.
- `src/rag/retrieve.ts` (L310): the file is referenced, but the contract for `filters` (L310) is not specified.

### 4b. Undefined statuses and state transitions
- `progression_status` (L162-164): `in_review` and `discovered` have no transition. `archived` has no trigger. `pending_curator` (L105) has no exit rule for "overrides" (L105).
- `hydration_status` (L165-167): no transition rules. `failed` has no retry or dead-letter path.
- `official_sound_status` (L172): `submitted_to_distro` to `live_on_tiktok` transition is not defined. `retired` has no meaning in sections 1-5.
- `lesson_status` (L173): `proposed` to `approved` is curator-approved per L71, but no field records it. `challenged` and `proven` have no thresholds.
- `gpu_session_status` (L170): the transitions are only partly described (`STARTING` and `ON` in L288-291). `STOPPING`, `OFF`, `ERROR`, `ORPHAN_KILLED` have no transition rules in sections 1-5.
- `job_status` (L171) and `jobs` DDL (L241-265): `dead_letter` is reachable only through `attempts` and `max_attempts` (L253-254), but no rule says when the transition happens. `lease_expires_at` (L257) has no reclaim rule.
- `generations`: no status column (see 3h).
- `posts`: no status column (see 3i).
- `work_items.status` (L293): values given, but `done` and `blocked` transitions are not defined.

### 4c. Undefined thresholds and numbers
- `K = 40` (L313): the rationale is not given. Fine as a parameter, but unsourced.
- RRF `k = 60` (L313-314): standard value, but no statement that it is tuned.
- Jev `relevance >= 0.55` (L348) and `answerable_prob < 0.35` (L348): no calibration method, no evaluation set, no statement of what happens between 0.35 and the relevance cutoff.
- Jev `risk_prob 0.82` (L351): an example only. The PRD does not say what `risk_prob` values map to `allow`, `deny`, or `ask_human`.
- Jev `risk_score 0.04` (L350): no threshold.
- `explore_prob 0.18` (L349) and "~15-20%" (L61, L349): consistent, but the deterministic fallback "every 6th generation" (L349) gives about 16.7%. Acceptable, but no statement that the fallback should match the live target.
- `N >= 8 per variant` (L203): no statistical basis, and the PRD does not say what is counted (posts, generations, days).
- "15-post cold-start floor" (L58): no matching definition in section 4. A second floor appears in x-ref L641 (N >= 8 across two weeks).
- `pop_triggered` threshold (L211): undefined.
- `owned_solo_start_sec` window 3.0-5.0 s (L25, L199): no DDL CHECK.
- "<= -60 dBFS" (L25): see Section 7 for ambiguity.
- "5 live_on_tiktok owned elements" (L26): no enforcement.
- "15-30 s" official sound (L24): no DDL CHECK on length.
- "1-2 weeks" Gear 2 turnaround (L20): unsourced and not measured.
- `hourly_rate_usd DEFAULT 2.690` (L285): unsourced price.
- `hard_cap_at` 4 hours (L282): the cap is in several places. x-ref L515 adds a 01:45-02:00 CT drain window that is not in the DDL.
- `ScaleDown` 12,000-token trigger (L353): no basis.
- `intended_use` values (L168): no stated effect on training extracts.

### 4d. Missing error and failure paths
- Official Sound ISRC duplicate or distributor rejection. `official_sounds.isrc UNIQUE` (L207) has no path.
- TikTok fingerprint misattribution (L25): the PRD says the upload is credited to the borrowed master if the solo window fails. No detection or remediation is described.
- Lease expiry and reclaim for `jobs` (L257, L259-260): not described.
- `deconstruct_track` failure: `hydration_status='failed'` (L167) has no retry policy beyond `max_attempts` (L254).
- Beatport or Pool WAV acquisition failure: not described.
- SoundCloud OAuth refresh failure: not described. `downloadable BOOLEAN` (L190) is recorded but no path for `downloadable=false` is given.
- Grayson accept followed by Bryson reject (L103-104): L104 says Bryson reject gives `rejected`, but L103 says Bryson accept is "regardless". The state after Grayson accepted and Bryson later rejects is not stated as a reversal.
- `abstain` verdict: the migrations include `abstain` (0001 L52, `accept_reject` enum), the PRD does not.
- ScaleDown outage: no fallback stated. Used in the prompt pack path (L353).
- Jev outage for `jev.tool_call_gate` with `ask_human` (L351): fail-closed (deny) is stated, but no path for approval when the human is available but Slack is down.
- Jev outage for `jev.rerank_and_answerability`: fail-open to RRF top 8 (L348). The PRD does not say what happens when RRF returns fewer than 8 rows.
- Empty retrieval: if `retrieve()` returns zero rows (L310-339), no path is defined.
- Pod crash during deconstruction: no rollback or partial-write policy for `song_analysis` and `song_stems` (L192-193).
- `gpu_sessions` stuck in `STARTING` or `DRAINING`: the partial unique index (L289-291) blocks new sessions, but no timeout or reconcile is stated in sections 1-5.
- Slack unavailable: no path for grading or `/music` commands.

### 4e. Missing or unclear authorization
- `/music extend` (L72) is granted to Grayson in the roles table but is not defined anywhere in sections 1-5. Its authorization and effect are unknown.
- Grayson may run `/music make` (L72 lists `make` in the slash command set), but the Jev gate (L350) names only "explicit human `/music start`" for the fallback. Whether Grayson's `/music make` is gated by Jev is not stated.
- Lesson approval (L71, curator only) is not enforced in the schema. `lessons` has no approver field.
- `rules` (L185): no statement of who may create or change a rule. `updated_by_lesson_id` implies lessons can change soft rules, but authority over hard rules (other than "lessons cannot") is not stated.
- Soft rule changes and hard rule changes: the only enforcement is one CHECK (L185).
- `wfdj_music` grants (L179): the list does not include `UPDATE` on `songs` (see 3d). The list also grants `SELECT, UPDATE` on `jobs` where `queue_name='pod'`, with no row-level policy in the PRD.
- `feedback_events` and `decision_log` append-only enforcement (L178): the trigger is described but not defined. Migrations contain comments saying "APPEND-ONLY. Do not UPDATE/DELETE" (0003 L39, 0004 L3, 0005 L92, 0007 L88), with no `CREATE TRIGGER` in any migration (grep confirmed).
- Pod network path to Neon and to `ttt-ci` (L143-144, L109-139): the PRD does not say whether the pod joins the tailnet, uses an auth key, or reaches Neon over the public internet. The Tailscale ACL grants (L111-138) do not cover the pod's outbound paths.
- `HF_TOKEN` (L144) is on the pod. Its scope is not specified.
- The ACL placeholder values `<T2_BRYSON_EMAIL>` and `<T2_GRAYSON_EMAIL>` (L114-115) are unresolved. This is a documented placeholder, not a secret.
- Tailscale tag ownership: `tag:wfdj-studio` owners include `tag:wfdj-control` (L119), so control can grant studio access, which is intended, but the implication for who can create pods is not stated.

### 4f. Unexplained acronyms and terms (first use in sections 1-5)
- MTP (L75, not in 1-5 text; ADR L73) - multi-token prediction. Not expanded.
- FP8 (ADR L73 and x-ref L580) - not expanded.
- LUFS (L186, L199) - not expanded. Also "dBTP" (L199), "dBFS" (L25) - not expanded.
- PITR (L148) - point-in-time recovery. Not expanded.
- HNSW (L232) - not expanded.
- BM25 (L226, L233) - not expanded (ts_rank_cd is used, which is not BM25).
- RRF (L313) - expanded inside the same line ("Reciprocal Rank Fusion"). OK.
- MRL (L303) - expanded in text ("Matryoshka Representation Learning"). OK.
- `dsh` (L51, L75) - "DeepSeek Harness" expanded once at L75. OK.
- CDM (L297, L353) - "ScaleDown CDM": not expanded.
- ISRC (L207) - International Standard Recording Code. Not expanded.
- UPC (L208) - not expanded.
- DSP / DSPs (L19) - digital service providers. Not expanded.
- ACL (L109) - not expanded.
- OCR (L57, L210) - not expanded.
- SA (L143) - service account. Not expanded.
- BTC (L45) - not expanded.
- RPP / `.RPP` (L413) - REAPER project file. Not expanded.
- ADR (L7) - not expanded.
- CT (L515 x-ref) - Central Time, not expanded.
- `ttt-ci` (L73) - host name, not explained.
- Jev (L76) - not explained; the model is named "Jev 1.14" with no vendor.
- "Gear 1" and "Gear 2" - defined in L19-20. OK.
- Labels `B1`-`B4`, `S1`, `S2`, `T1-T11`, `R1-R7`, `M4a-M4c`, `B13`: used in x-ref sections and in ops docs. Not defined in sections 1-5. `B13` appears in the heading of 5.3 (L342), undefined there.
- `Golden Paths` (x-ref L593), `T10` (x-ref L400) - not expanded.
- "Camelot" (L312, L193) - key notation (Camelot wheel) not explained.
- SFZ (x-ref L409) - sample format. Not expanded.
- "Beat-1" (L45) - not explained.
- "vocal hook" (L379 x-ref), "owned element" (L20) - "owned element" defined only by example.

### 4g. Cross-reference gaps: migrations versus PRD (spot-checked)
These are checks against files on disk. They do not reflect whether the PRD is wrong.
- `0013` role runbook: referenced (L176, L150 "0001 through 0012") but no `0013` migration exists. No `CREATE ROLE` or `GRANT` appears in any migration.
- Single-active GPU lock: L288-291 describes `uniq_single_active_gpu_session`. No `CREATE UNIQUE INDEX` for it appears in any migration. `0009_gpu_sessions.sql` defines `gpu_stop_reason` (L17) and `hard_cap_minutes int` (L42), not `hard_cap_at` (L282).
- Append-only enforcement: the PRD (L178) specifies a `BEFORE UPDATE OR DELETE` trigger. No `CREATE TRIGGER` or `CREATE FUNCTION` exists in any migration. `RAISE EXCEPTION` does not appear either.
- `embedding_registry`: PRD DDL (L215-233) has `entity_type`, `content_text`, `search_tsv`, `embedding VECTOR(1536)`, `model_code`. Migration 0006 L52-65 defines a different table: `model_id` FK to `embedding_models`, `source_table`, `source_id`, `content_hash`, `dimensions int`, `qdrant_point_id`, `superseded_by`. The migrations contain no `vector(1536)` column on this table. Migration 0006 L81-82 defines a separate `embeddings` table with an HNSW index. Migration 0011 contains only an INSERT into `embedding_models` (L23-31) and no ALTER to `embedding_registry`.
- `qdrant_point_id` (0006 L60) indicates Qdrant is used for Phase 1 audio fingerprints. The PRD has no Qdrant reference in sections 1-5.
- `commercial_track` enum: PRD names `commercial_track_type` (L169), migration 0001 L120 names `commercial_track`.
- `accept_reject` enum (0001 L52) includes `abstain`. PRD `verdict` (L202) does not.
- `jobs.job_type` (0007 L67) is `text` with a comment, no CHECK. PRD (L244-246) has a CHECK constraint.
- `gpu_sessions` and `jobs` columns in migrations include `jobs_gpu_session_idx` and `gpu_sessions_pod_idx` (indexes in the migration listing). PRD DDL differs from migrations in column set.
- Tables present in migrations but absent from the PRD: `embeddings`, `retrieval_documents`, `judges`, `hook_candidates`, `rubric_grades`, `rubric_responses`, `source_events`, `slack_messages`, `slack_ingest_items`, `song_chords`, `song_lyrics`, `song_melodies`, `song_sections`, `taste_snapshots`, `trend_snapshots`, `learning_events`, `learning_metrics_daily`, `shopping_list_items`, `embedding_models`. The PRD's "Complete Table Blueprint" (L182) does not list them. Migration `0008_stubs_judges_trends.sql` is not mentioned by number anywhere in sections 1-5.
- Enum `generation_status` (0001 L41) exists in migrations. PRD `generations` has no status column (L199).
- Enum `post_platform` (0001 L79) and `release_status` (0001 L68) exist. PRD `posts.platform` is TEXT (L209).

Caveat: these checks used `grep` against the migration files. I did not run the migrations or diff full DDL. `0011` could contain statements that grep did not match.

---

## 5. Internal contradictions

1. **Club master loudness.** L199 (`generations.master_club_wav_uri`) says `-8.5 LUFS`. L186 `rules.parameters` example says `"target_lufs": -8.8`. Section 6 (x-ref L442) and L593 say `-8.8 LUFS`, with a tolerance band of [-9.5, -8.2] at L442 and a drift band of [-10.5, -7.5] at x-ref L448. The `-8.5` comment in L199 is the outlier.

2. **Decision stage names versus Jev call sites.** L200 `decision_stage` lists `'rag_rerank'`, `'explore_route'`, `'midi_harmony_check'`, `'jev_tool_gate'`, `'qa_verdict'`. Section 5.3 (L346-351) defines four call sites named `jev.rerank_and_answerability`, `jev.explore_exploit_route`, `jev.gpu_start_gate`, `jev.tool_call_gate`. There is no `gpu_start_gate` stage. `midi_harmony_check` and `qa_verdict` are not Jev call sites. The naming differs (`jev_tool_gate` versus `jev.tool_call_gate`, `explore_route` versus `explore_exploit_route`).

3. **Tool-call gate verbs.** L351 names `delete_track`, `render_overwrite`, `execute_lua`. L405 (x-ref) names `track.delete`, `render.overwrite`, `lua.execute`, and `project.clear`. `project.clear` is not in L351. The PRD says `jev.tool_call_gate` fail-closes on "all destructive verbs" (L351) without a closed list.

4. **Who writes `in_library`.** L42 says Accept promotes to library and "never boots GPU". L61 defines "library" as "assets + mix setup + hydrated stems/beatgrids in Neon". L103 says Bryson accept sets `in_library` "immediately" regardless of other state. L43 says hydration (which produces stems and beatgrids) is deferred until the next GPU boot. So `in_library` can be set before its own definition (hydrated stems) is satisfied.

5. **Single-active GPU lock.** L288-291 says a partial unique index "guarantees at most ONE active session". The index is on expression `((1))`, which indexes a constant. The PRD does not say whether Postgres accepts this for a partial unique index as written. Separately, the migrations do not contain this index (see 4g). The contradiction is between the PRD's claim of an existing guarantee and the absence of the index in the migrations.

6. **Migration count.** L150 says migrations `0001` through `0012` are "the single source of truth". L176 says server-side roles are in `0013`. `0013` does not exist.

7. **Actor-bearing tables.** L82 lists five tables that "record human, system, or AI actions": `feedback_events`, `decision_log`, `provenance_events`, `collab_events`, `gpu_sessions`. Other tables also carry `actor_type` or `actor_id`: `jobs` (L261-262), `generations` (L199), `song_highlights` (L194). `gpu_sessions` uses `started_by_actor_type` and `started_by_actor_id` (L275-276), not `actor_type` and `actor_id`.

8. **Pod writes to `songs`.** L179 grants `wfdj_music` no UPDATE on `songs`. L191 defines `songs.hydration_status` as written by deconstruction (implied by L43 and L45). One of these is wrong.

9. **Publish gate location.** L24 requires `live_on_tiktok` before a gear-1 clip is "queued". L207 says the gate applies to posts "linked via `clip_elements`". L209 makes `posts.official_sound_id` nullable. There is no single enforcement point, and `clip_elements` is not in the PRD.

10. **Cold-start floors.** L58 says "72h Pop Detector (>=15-post floor)". L203 says experiments need "N >= 8 per variant". Section 12 (x-ref L641) says "15-post cold-start floor" and "N >= 8 posts across 2 separate weeks". Two different N >= 8 concepts and two floors are not reconciled. The 60-post kill/pivot rule (x-ref L541) is a third number.

11. **Owned solo window.** L25 says 3.0 to 5.0 s. L199 has no CHECK. The PRD states a hard rule but the DDL does not enforce it. (This is a gap, but it also contradicts the "hard" framing at L24-25.)

12. **Embedding dimension and model names.** L157 and L303 say 1536 dimensions. `docs/rag-embeddings.md` L20 says the model default is 3072 with MRL to 1536, and L155 sets `GOOGLE_EMBEDDING_MODEL=gemini-embedding-2`. The PRD uses `model_code='gemini-embedding-2-1536'` (L223). Three naming conventions are in use.

13. **Qdrant.** The migrations (0006 L60) reference Qdrant for Phase 1 audio fingerprints. The PRD states Neon is the store for vectors (L47, L157) and does not mention Qdrant.

14. **Gear 2 timeline.** L20 says owned element becomes a full track within 1-2 weeks. L22 says distributor ingestion takes 2-7 business days. L26 requires a 5-sound buffer for that reason. Not contradictory, but the 1-2 week total is not reconciled with the gate chain in sections 2 and 8.

15. **`verdict` versus `abstain`.** L202 `verdict` is accept or reject only. The migration `accept_reject` enum (0001 L52) includes `abstain`. The PRD does not say whether a grader can abstain.

16. **Jev fail-open versus fail-closed for the same resource.** L348 fails open for rerank. L350 fails closed for GPU starts. L351 fails closed for destructive tools. The rule for choosing is not stated.

17. **Curator-only actions without enforcement.** L71 lists "lesson approval" as a curator (Bryson) action. The `lessons` schema (L235) has no approver field, so the rule is stated in prose only. Not a textual contradiction, but nothing enforces it.

---

## 6. Unverified claims (external systems, models, pricing, hardware)

Citation status is given for each claim.

| # | Claim | Where | Citation | What to verify |
|---|---|---|---|---|
| 1 | Fan videos credit to an owned sound only from the moment the official sound exists; earlier views do not transfer. | L22 | Cited: FUGA support article | Confirm the article says this, not just that TikTok manual matching exists. |
| 2 | TikTok SoundOn and DistroKid provide no public indie upload API. | L22 | Cited: `soundon.global` homepage only. DistroKid uncited. | Confirm current API status for both. The homepage does not support the claim. |
| 3 | Distributors need 2-7 business days to ingest, fingerprint, and index. | L22 | Cited to SoundOn homepage in the same sentence. The 2-7 days figure is credited to FUGA in section 12 (x-ref L635). | Find the source of the 2-7 business days figure. |
| 4 | TikTok's acoustic fingerprinter credits the upload to the borrowed commercial master when the owned element is not solo. | L25 | Uncited. | Verify the mechanism. The whole Gear 2 design depends on it. |
| 5 | Official Sounds must be 15-30 s. | L24 | Uncited. | Verify TikTok and distributor length limits. |
| 6 | Borrowed-song mashups cannot be commercially released to DSPs. | L19 | Uncited. | Legal claim. Needs counsel or a source, not just a statement. |
| 7 | Fish56Octagon went from hobby clips in 2023 to Glastonbury and Creamfields in 2024. | L30 | Uncited. | Verify the timeline and festival bookings. |
| 8 | Most breakouts take 2-3 years. | L30 | Uncited. | Source needed. |
| 9 | Targets: Texas festival stage and 300-500 cap DFW headline by December 2027; EDC 2028. | L15 | Not applicable (goal). | Not a factual claim, but a timeline. Treat as an assumption. |
| 10 | Qwen3.8-27B exists, with FP8, MTP, and 256K context. | L75, L299; ADR L73, L115 | Uncited in sections 1-5. | Verify the model name, release status, license, and context length against the official model card. |
| 11 | "DeepSeek Harness" is the name of `dsh`. | L51, L75 | Uncited. | Confirm whether this is a DeepSeek product or an internal name. The name implies a relationship that may not exist. |
| 12 | RunPod RTX PRO 6000 with a 4-hour hard cap and $2.69/hr rate. | L273, L285, L299 | Uncited. | Verify SKU name, hourly price, and availability. |
| 13 | Neon has PITR. | L148 | Uncited. | Verify on Neon pricing and feature docs. |
| 14 | Neon AI Gateway exposes the endpoint and key used as `NEON_AI_GATEWAY_BASE_URL` and `NEON_AI_GATEWAY_KEY`. | L76, L143, L344 | Uncited in sections 1-5. | Verify the product exists and the env var names match its docs. |
| 15 | Jev 1.14 produces "calibrated structured JSON decisions" with probabilities. | L344, L346-351 | Uncited in sections 1-5. `docs/jev-decisions.md` cites a model id `typesafeai-jev-1-14-0`. | Verify vendor, model id, calibration claims, and JSON schema enforcement. No benchmark is cited. |
| 16 | Jev never generates prose or music. | L76 | Design rule, not a claim. | Verify model capability if relied on. |
| 17 | `gemini-embedding-2` maps text, audio, images, and PDFs into one space at 1536 dims with MRL. | L47, L303 | Cited: Google Gemini embeddings docs (L303). | Verify the model id, GA status, supported audio length (<=30 s), 16 kHz mono input, MRL truncation to 1536, and whether vectors must be re-normalized after truncation. |
| 18 | `gemini-embedding-2` supports multimodal audio input. | L303, L306 | Cited to the same page. | Confirm the audio modality is available in the API used. |
| 19 | Tailscale grants syntax: `ip` field, tag owners, group membership. | L109-139 | Cited: tailscale.com/kb/1324/grants | Confirm syntax against the current grants docs. |
| 20 | Slack Socket Mode bot (`wfdj-bot`). | L73 | Uncited, but a documented Slack feature. | Low risk. |
| 21 | BS-RoFormer, HTDemucs v4, allin1, BTC Chords, WhisperX produce stems, beat grid, chords, and word timings as described. | L45, L192-193 | Uncited. | Verify model names, versions, outputs, and licenses. Confirm allin1 provides a Beat-1 downbeat grid. |
| 22 | Essentia and CLAP produce `essentia_research_tags` and `clap_tags`. | L192 | Uncited. | Purpose and outputs not stated. |
| 23 | ScaleDown CDM "Compress/Extract" condenses text into cited bullet facts and preserves Qwen's reasoning accuracy. | L353 | Uncited. | Verify the product exists and the claim about accuracy. |
| 24 | TikTok Display API can supply views, likes, comments, shares, saves, and official-sound fan-video counts. | L57, L210 | Uncited. | High risk. Verify the endpoint and whether fan-video counts for an official sound are exposed at all. |
| 25 | TikTok manual tap is the publishing mechanism. | L55 | Design choice. | Confirm no API publishing path is intended in MVP. |
| 26 | Chartmetric API provides official sound UGC counts and Spotify listeners. | L57, L210 (x-ref L464) | Cited in x-ref section only. | Verify the endpoint and fields. |
| 27 | Pop detector "72h" window and thresholds. | L58, L211 | Uncited. | Design parameter. Validate against data. |
| 28 | "15-post cold-start floor" based on small-sample luck. | L58 (x-ref L641) | Uncited. | Statistical basis not given. |
| 29 | Postgres partial unique index `ON gpu_sessions ((1)) WHERE ...` enforces at most one active row. | L289-291 | Uncited. | Verify that Postgres accepts a constant expression index here, and that the behavior is as described. |
| 30 | Matryoshka truncation to 1536 gives unit-length vectors so cosine equals inner product. | L303 | Cited to Google docs (general) | Verify that vectors must be normalized after truncation for the stated equivalence. |
| 31 | `gpu_session` hourly rate and capacity planning (for example, "$2.69/hr"). | L285, L299 | Uncited. | Duplicate of row 12. |

---

## 7. Unclear passages needing more depth

1. **L25, "-60 dBFS" mute.** "Borrowed stems muted <= -60 dBFS." A muted stem is normally silence (negative infinity). The PRD does not say how the level is measured (peak or RMS), over what window (the full 3-5 s, or each sample), or what counts as passing. Needs a precise definition, since `wfdj-audio-qa` enforces it (x-ref L444-448).

2. **L25, solo window ownership.** "Un-layered against the borrowed song." It is not clear whether the owned element must be the only audible sound, or only the dominant one, in the solo window, and whether drums or reverb tails from other elements are allowed.

3. **L24, "queued."** The PRD says a clip must not be "queued" before the gate passes. No queue or status exists on `posts`, and "queued" is not defined.

4. **L26, "5-Sound Ready Buffer."** It is not stated whether the buffer counts `live_on_tiktok` only, or includes `submitted_to_distro`. It is not stated what happens below five (stop posting Gear 1, or continue with other elements).

5. **L20, "within 1 to 2 weeks."** The clock start is not defined (when the clip pops, or when the decision is made). The distributor's 2-7 business days (L22) is part of the same window and is not reconciled.

6. **L30, honest odds.** The example and timeline are presented as evidence, but nothing says whether they are used as planning assumptions or as a risk note.

7. **L41, Slack 10-field rubric.** The text lists four elements (score, drops/sounds, mix notes, why). L202 lists ten fields. The mapping between the two is not given.

8. **L43, "Enqueue dormant deconstruct job."** "Dormant" is not defined. Presumably it means queued but not claimed until a pod boots, but the queue assignment is not stated (see 3c).

9. **L45, "BTC Chords."** Not expanded. Also not stated whether BTC chord output is the same format as `btc_chords` (L192).

10. **L49-52, studio loop.** Seven or more steps are listed as a chain. Who owns each step, and which steps are deterministic versus LLM-driven, is not stated in sections 1-5.

11. **L71, "Curator... lesson approval."** The approval is not defined as a Slack action, a DB write, or both.

12. **L72, `/music extend`.** Not defined anywhere in the PRD.

13. **L105, "unless ... confirms or overrides."** "Overrides" is not defined. Is an override a new grade row, a status update, or a Slack command?

14. **L144, "within 15 seconds."** Mechanism not stated (poll interval, trigger, or notification).

15. **L178, "status columns explicitly whitelisted."** Which columns? `feedback_events` has no status column in the DDL (L202), so the whitelist cannot apply there.

16. **L185, hard-rule CHECK.** The CHECK prevents a lesson from updating a hard rule. It does not say how hard rules are created or edited at all.

17. **L186-187, genre fields.** `chord_vocabulary`, `drum_pattern_dna`, `instrument_palette`, `frequency_targets` are JSONB with no schema. `instrument_palette` must "map directly to Surge XT/sfizz patch tags", but no mapping table or tag list is given.

18. **L192, `analyzer_versions JSONB`.** Shape not stated. It is needed to reproduce analysis but is not used anywhere in sections 1-5.

19. **L195, `library_assets.mix_setup`.** Listed as "entry bar, HPF Hz, formant bounds" with no JSON schema. The same name appears in `feedback_events.mix_setup` (L202) with no shared definition.

20. **L199, `owned_solo_start_sec` time base.** Relative to the song, the generation, or the owned element's own stem?

21. **L203, "required N >= 8 per variant."** It is not stated what is counted (posts, generations, or days), and whether the count is per week or cumulative.

22. **L209, `borrowed_song_popularity`.** Source, scale, and timing (at post time or later) are not given.

23. **L211, `baseline_median_ratio`.** The baseline population is not defined.

24. **L214-234, `content_text` for audio entities.** The PRD says `content_text` is the BM25 source and that audio entities get a text descriptor. It does not say who writes the descriptor or whether it is LLM-generated, template-generated, or human-written. The example at L306 looks hand-written.

25. **L226, English-only tsvector.** Not addressed for Spanish or other non-English lyrics in Latin genres (L19, L186).

26. **L236, playbook sync.** "Canonical procedural chapters synced with `docs/agent-manual/00-09`." Direction of sync (file to DB or DB to file) and trigger are not stated.

27. **L245-249, `jobs.auto_boot_gpu`.** Comment says TRUE only for `/music make` and FALSE for `deconstruct_track`. It is not stated what enforces this (CHECK, application code, or trigger).

28. **L282 and L284, `hard_cap_at` and `stop_reason`.** The cap is 4 hours from insert (L282). The stop-reason list includes `force_0200_cst` (L284), which is a 02:00 Central time force-stop. The schedule is described in x-ref L515 with a 01:45-02:00 drain window. Those two are not reconciled.

29. **L303, normalization.** "Normalized to unit length" is stated as part of the embedding setup. Who normalizes (the API, the wrapper, or the DB) is not stated.

30. **L306, "16 kHz mono AAC/WAV."** The PRD does not explain why AAC (lossy) is used for an embedding staging buffer, or whether the staging buffer can be discarded after embedding.

31. **L312, "compatible Camelot keys (if target key is locked)."** "Compatible" is not defined in the PRD. The rule exists as `rules.code 'hard.camelot_compat'` (L185) but is not referenced here.

32. **L313-339, retrieve SQL.** Parameters `$1` (embedding), `$2` (entity_type array), `$3` (brief text) are described only by usage. `filters` (L310) is not mapped to any SQL. The `vec` CTE ranks by distance, the `fts` CTE ranks by `ts_rank_cd`, and the `LIMIT 40` on each side gives K=40 candidates, but the final `LIMIT 30` (L339) is not explained against "Top 30 RRF chunks" (L348).

33. **L348, "warn Slack before booting GPU."** It is not stated whether this blocks the boot, warns and continues, or requires a human to confirm.

34. **L350, "automated triggers."** "Automated" is not defined. Is `/music make` from a schedule automated? A Slack user typing it is human.

35. **L351, `ask_human` path.** The PRD says "post approval button to `#wfdj-ops`". It does not say where the decision is stored, how long the tool call waits, or what happens on timeout.

36. **L353, ScaleDown "preserving Qwen's reasoning accuracy over long REAPER tool traces."** A quality claim with no metric.

37. **B13 (L342).** The heading cites "Outage Matrix `B13`" without defining the ID in sections 1-5.

38. **Enum-vs-TEXT mixing.** `gpu_session_status` is an enum (L170) and `stop_reason` is TEXT (L284). `job_status` is an enum (L171) and `jobs.job_type` is TEXT with a CHECK (L243-246). The rule for choosing is not stated.

39. **`wfdj_readonly` for Grayson (L180).** L72 says Grayson uses "Slack slash commands only" for GPU and "Never touches RunPod UI". The Neon MCP profile for Grayson (L180) implies DB access. The PRD should state whether that is read-only Neon MCP access and nothing else.

40. **L143 secrets and L144 pod env.** The pod has `NEON_AI_GATEWAY_KEY` (L144) and the ttt-ci env file also has it (L143). Two copies of the same key, with different holders, are not described as separately rotatable.
