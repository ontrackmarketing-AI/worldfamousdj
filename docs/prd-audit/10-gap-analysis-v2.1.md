# WFDJ Full Workspace & PRD v2.0 — Deep Gap Analysis & Depth Opportunities

**Date:** 2026-12-01 · **Baseline Audited:** [WFDJ-PRD.md](file:///c:/worldfamousdj/WFDJ-PRD.md) v2.0 (2,356 lines), [09-open-questions.md](file:///c:/worldfamousdj/docs/prd-audit/09-open-questions.md), [08-fable-audit.md](file:///c:/worldfamousdj/docs/prd-audit/08-fable-audit.md), all 16 `docs/*.md`, `docs/agent-manual/*`, `migrations/0001`–`0012`, `src/**`, `.env.example`, `package.json`, `HANDOFF_CLAUDE.md`, `README.md`.

---

## Executive Verdict

`WFDJ-PRD.md` v2.0 is a massive leap over the Nov 29 baseline—the prior audit (`08-fable-audit.md`, 98 findings) fixed external API myths, unified the schema around `0013`–`0018`, introduced five-layer GPU billing guards, and tightened Tailscale/env security.

**However, starting implementation directly from `WFDJ-PRD.md` v2.0 today will hit deterministic P0 failures**—including forward migrations that crash on existing `0001`–`0012` columns, missing grants that lock out all three services immediately after `REVOKE ALL`, an active RunPod provision-timeout race condition, broken RAG audio retrieval, and an Audio QA rule that hard-fails every track with a kick drum. Beyond those fixes, Bryson's 2026-12-01 pivot to **bass music (bass house / dubstep / riddim)** plus several **storage, Slack, cost, and pod-security blind spots** create major opportunities to make both the architecture and the upcoming Implementation Plan far deeper and more resilient.

---

## 1. P0 — Hard Breakages Inside `WFDJ-PRD.md` v2.0 (Fix Before Building)

These are verified bugs in the v2.0 spec itself (not repeats of `08-fable-audit.md`).

### 1.1 Forward Migrations (`0013`–`0018`) Will Crash or Lock Out Services
Verified line-by-line against committed `migrations/0001`–`0012`:

| # | Location | Exact Bug | Fix Required |
| --- | --- | --- | --- |
| **DB-1** | [WFDJ-PRD.md](file:///c:/worldfamousdj/WFDJ-PRD.md#L655-L656) (`0015`) vs [0002_genres_rules_songs.sql](file:///c:/worldfamousdj/migrations/0002_genres_rules_songs.sql#L133-L135) | `0015` runs `ALTER TABLE song_lyrics ADD COLUMN words jsonb, ADD COLUMN language text`, but **both columns already exist in `0002`**. Migration crashes. | Remove or use `ADD COLUMN IF NOT EXISTS`. |
| **DB-2** | [WFDJ-PRD.md](file:///c:/worldfamousdj/WFDJ-PRD.md#L884) (`0018`) vs [0004_feedback_experiments.sql](file:///c:/worldfamousdj/migrations/0004_feedback_experiments.sql#L38) | `0018` runs `ADD COLUMN hypothesis text` on `experiments`, which **already exists in `0004`**. Also `control_variant_id uuid` lacks a `REFERENCES experiment_variants(id)` FK. | Omit `hypothesis` (or `IF NOT EXISTS`) and add explicit FK on `control_variant_id`. |
| **DB-3** | [WFDJ-PRD.md](file:///c:/worldfamousdj/WFDJ-PRD.md#L498-L503) (`0014`) vs [0010_progression_pipeline.sql](file:///c:/worldfamousdj/migrations/0010_progression_pipeline.sql#L115) | `actor_ref → actor_id` rename lists 8 tables and **misses `source_events.actor_ref`** (table #9). | Add `source_events` to the `0014` rename + `NOT NULL` backfill. |
| **DB-4** | [WFDJ-PRD.md](file:///c:/worldfamousdj/WFDJ-PRD.md#L853) (`0017`) vs [0006_lessons_embeddings.sql](file:///c:/worldfamousdj/migrations/0006_lessons_embeddings.sql#L68) | `DROP CONSTRAINT IF EXISTS embedding_registry_model_id_source_table_source_id_content_h_key` uses a **64-char name that Postgres never created** (Postgres truncates to 63 bytes: `...content__key`). `IF EXISTS` silently no-ops, leaving the old 4-col UNIQUE constraint active and breaking multi-chunk/multi-modality embeddings. | Drop dynamically via `pg_constraint` lookup on `conrelid = 'embedding_registry'::regclass AND contype = 'u'`. |
| **DB-5** | [WFDJ-PRD.md](file:///c:/worldfamousdj/WFDJ-PRD.md#L905-L930) (`0018` Grants Matrix) | `0018` executes `REVOKE ALL ON ALL TABLES`, then **omits 7 tables** from grants: **`service_heartbeats`** (written by all 4 services!), `source_events`, `soundcloud_playlist_tracks`, `experiment_assignments`, `ship_calendar_entries`, `learning_metrics_daily`, `open_questions`. Plus `wfdj_music` lacks `UPDATE` on `jobs.run_after` (breaks retry backoff), `songs.metadata` (`analysis_gaps`), `library_assets.mix_setup` (`snap='beat'`), and `UPDATE/DELETE` on `clip_elements`. | Complete the grants matrix for all 71+ tables and add the missing column grants for `wfdj_music`. |
| **DB-6** | [WFDJ-PRD.md](file:///c:/worldfamousdj/WFDJ-PRD.md#L528) (`0014`) vs [WFDJ-PRD.md](file:///c:/worldfamousdj/WFDJ-PRD.md#L979) | `jobs_idem_uq` is `UNIQUE (job_type, idempotency_key)` with no `WHERE` clause. Clicking **Retry** on a failed hydration (`song_id:sha256`) or failed make (`planning_session_id`) hits a permanent unique violation. | Scope partial unique index: `WHERE status NOT IN ('failed', 'cancelled', 'dead_letter')`. |
| **DB-7** | [WFDJ-PRD.md](file:///c:/worldfamousdj/WFDJ-PRD.md#L690-L703) (`0015`) vs [WFDJ-PRD.md](file:///c:/worldfamousdj/WFDJ-PRD.md#L1524) | §9.3 `video_prep` reads `media_objects.metadata` (`duration`, `action_ms`) and picks "least-recently-used" b-roll, but `0015` defines neither `metadata jsonb` nor `last_used_at timestamptz` on `media_objects`. | Add `metadata jsonb NOT NULL DEFAULT '{}'::jsonb` and `last_used_at timestamptz` to `media_objects`. |
| **DB-8** | [WFDJ-PRD.md](file:///c:/worldfamousdj/WFDJ-PRD.md#L641) (`0015`) vs [WFDJ-PRD.md](file:///c:/worldfamousdj/WFDJ-PRD.md#L1287-L1291) | §8.2 cuts **two files** per non-vocal slice (full mix + `_inst.flac`) and says "store both" BPMs on 2:1 half/double-time mismatch, but `library_assets` has one `storage_uri` and `songs`/`song_beatgrids` have scalar `bpm`. Also `songs.primary_genre_id` is never populated prior to deconstruct. | Add `inst_storage_uri text` (or second asset row with `stem_type='instrumental'`), `alt_bpm numeric(6,2)` on `song_beatgrids`, and capture genre lane in rubric/ingest. |

### 1.2 Control Plane, Queue & GPU Lifecycle Deadlocks and Race Conditions
1. **Stock-Out Retry Backoff (`210s+`) Exceeds `provision_timeout` (`180s`) ([WFDJ-PRD.md](file:///c:/worldfamousdj/WFDJ-PRD.md#L1650-L1651)):**
   `RUNPOD_STOCK_BACKOFF_SEC=30,60,120` sleeps **210 s** (plus HTTP timeouts) while `pod_id IS NULL`. At **180 s**, `wfdj-watchdog` marks `starting → failed` (`provision_timeout`) and releases `uniq_single_active_gpu_session` *while `wfdj-worker` is mid-retry*. When the worker wakes up, it spawns a pod for a dead session—creating an orphan or colliding with a new session.
   *Fix:* Raise `RUNPOD_PROVISION_TIMEOUT_SEC` to `420` (or drive stock-out retries via requeued jobs) and guard every `POST /pods` + `pod_id` write with an atomic `WHERE status = 'starting'` check.
2. **Missing Job Types for Three Core Flows ([WFDJ-PRD.md](file:///c:/worldfamousdj/WFDJ-PRD.md#L523-L527)):**
   `jobs_job_type_chk` defines 18 job types, but **three flows have no job type** even though `wfdj-bot` is forbidden from calling RunPod or touching MediaStore:
   - `/music start` → needs **`gpu_start`** (`wfdj-bot` has no RunPod key).
   - Hydration file download (`url_private` → Drive) → needs **`hydrate_track`** (`wfdj-bot` has no Drive SA).
   - Publish-gate release (`/sound live` / curator override → deliver held MP4/WAV to Slack) → needs **`deliver_generation`** (`wfdj-bot` has no Drive SA, and `generations` needs a `publish_gate_status` column).
   - Plus **nothing triggers `video_prep`** or updates `#wfdj-gen` when `wfdj-pod-worker` finishes a generation (`wfdj_music` cannot insert `jobs` and holds no Slack token). Watchdog needs a `generation_finalize` sweep!
3. **Single-Threaded `wfdj-worker` Starves Interactive Flows & Tool Gates ([WFDJ-PRD.md](file:///c:/worldfamousdj/WFDJ-PRD.md#L1609)):**
   Running 1 job at a time means a 60-min `backup_dump`, 30-min `lesson_synthesis`, 15-min `video_prep`, or 3.5-min stock-out retry blocks `make_plan`, `ingest_track`, `ocr_stats`, and the 1 s `tool_gate_requests` poll (causing spurious 30 s `gate_denied` failures and false `Queue stuck > 10 min` alerts).
   *Fix:* Split `wfdj-worker` into **lane-bounded concurrency** (e.g., 2 interactive slots + 1 heavy batch slot for `video_prep`/`backup_dump`/`lesson_synthesis`) and run `tool_gate_requests` polling in an independent async loop.
4. **`backup_dump` Fails Against PgBouncer + RLS ([WFDJ-PRD.md](file:///c:/worldfamousdj/WFDJ-PRD.md#L1868)):**
   `wfdj-worker` connects via `DATABASE_URL` (PgBouncer transaction pool) as `wfdj_app`. `pg_dump` requires a **direct** connection and fails on RLS-enabled tables (`jobs`, `generations`) without ownership, `BYPASSRLS`, or `--enable-row-security`. Also `age` is missing from §10.1 packages and `BACKUP_AGE_PUBLIC_KEY` is missing from §18.
5. **`jobs_claim_idx` Drops `run_after` ([WFDJ-PRD.md](file:///c:/worldfamousdj/WFDJ-PRD.md#L529-L530) vs [L1602](file:///c:/worldfamousdj/WFDJ-PRD.md#L1602)):**
   Every 2 s claim query scans past all future `T+24h`/`T+72h`/`T+7d` `stats_pull` rows. Keep `(run_on, priority, run_after, created_at) WHERE status = 'pending'`.

### 1.3 Broken Hybrid RAG SQL ([WFDJ-PRD.md](file:///c:/worldfamousdj/WFDJ-PRD.md#L1168-L1212))
- **Audio leg will almost always return 0 rows:** A single `LIMIT $5 * 2` (80) across both `modality='text'` and `modality='audio'` lets smaller text-to-text cosine distances crowd out all cross-modal text-to-audio rows. Must run **two separate `LIMIT $5` subqueries** (one per modality).
- **`owned_element_versions` omitted from Assets SQL:** L1158 includes them in the Assets corpus, but L1172–1203 hardcode `source_table = 'library_assets'` only.
- **Uncertain-key contradiction:** §8.2 says `key_confidence < 0.15` is "compatible with nothing", yet §7.2 L1180 has `OR la.camelot IS NULL` (matching *everything*) and never filters `key_confidence >= 0.15`. Fix: exempt unpitched assets (`drum`, `fx`), strictly filter pitched assets on non-null `camelot` + `key_confidence >= 0.15`.
- **Multi-chunk Cartesian join + missing Knowledge corpus SQL:** Multiple chunks per `source_id` duplicate rows across `LEFT JOIN`s; and §7.2 never defines the Knowledge corpus query (`lessons`, `genre_cards`, `playbooks`, `rules`) or its token budget.

### 1.4 Broken Audio QA & DAW Execution ([WFDJ-PRD.md](file:///c:/worldfamousdj/WFDJ-PRD.md#L1360-L1442))
- **`Single bass (audio)` QA fails EVERY track with a kick drum (L1441):** Requiring *"no other bus's solo render exceeds −30 dBFS RMS below 150 Hz"* fails `DRUMS_BUS` (the kick sits at 45–100 Hz at −6 to −10 dBFS!). Must exclude `DRUMS_BUS` and check `SYNTH_INST_BUS`, `VOX_BUS`, `BORROWED_BUS`, and sends only.
- **`Owned solo window` QA cannot isolate `Vocal_Chop_Owned` from `VOX_BUS` (L1442):** `render.premaster` doesn't export per-bus stems, and `VOX_BUS` mixes `Lead_Vocal_Stem` + `Vocal_Chop_Owned` together. Must solo/render `Lead_Vocal_Stem` separately for QA.
- **REAPER default 1000 ms render tail breaks Duration QA (L1439):** At 140 BPM, 1 beat = 428 ms, so REAPER's default tail violates `±1 beat` on every render unless `RENDER_TAILFLAG=0` is forced.
- **Surge XT & `sfizz` VST3 preset loading (`fx.load-preset`, L1360):** Neither exposes `.fxp`/`.sfz` files via standard REAPER `TrackFX_SetPreset`. Must solve state-chunk / `.RPL` loading during spike `SP-REAPER` or GP1 fails.

---

## 2. P1 — Security, Concurrency, Learning-Loop & Ops Gaps

### 2.1 Security & Privilege-Separation Holes
1. **Pod UID Collapse (`studio` owns both untrusted agent/plugins AND REAPER, [WFDJ-PRD.md](file:///c:/worldfamousdj/WFDJ-PRD.md#L417)):**
   Because `dsh`, `vllm`, `.ckpt` PyTorch pickle loaders (RoFormer), and `reaper` all run as UID `studio`, a compromised tool call, model pickle, or plugin can `ptrace` REAPER, modify `__startup.lua`, drop arbitrary Lua scripts, talk directly to a vendored MCP bridge on `127.0.0.1`, or persistently backdoor `/workspace/studio` templates across future pods.
   *Fix:* Introduce a **third pod UID (`reaperd`)** for REAPER + Xvfb, lock `/studio/scratch/bridge` to `0770 wfdjsvc:reaperd`, mount templates/manuals read-only, and explicitly verify **all `dsh` built-in bash/shell/filesystem tools are disabled** (currently unmentioned in PRD!).
2. **Root Privilege Escalation in `ops/deploy.sh` ([WFDJ-PRD.md](file:///c:/worldfamousdj/WFDJ-PRD.md#L1858)):**
   Allowing `bryson` to run `sudo /opt/wfdj/app/ops/render-env.sh` from a git-checked-out directory lets any git commit to `render-env.sh` execute as `root` with access to `/root/.config/op/token`.
   *Fix:* Install `wfdj-render-env` at `/usr/local/sbin/wfdj-render-env` (`root:root 0755`), outside `/opt/wfdj/releases`, and pin `sudoers` strictly to that static path.
3. **Broken `generations` RLS & `clip_elements` Orphan Accumulation ([WFDJ-PRD.md](file:///c:/worldfamousdj/WFDJ-PRD.md#L920-L921)):**
   `jobs.claimed_by` stores `'pod-{session}'` (not SQL role `wfdj_music`), so the RLS wording is invalid; plus `wfdj_music` shouldn't have `INSERT` on `generations` or unrestricted `UPDATE` on `generations.status` (could set `'approved'`). For `clip_elements`, writing rows on every `item.place` with no `DELETE` causes deleted/undone items and job retries to leave phantom rows that break `gear2_clear_only` and the publish gate. Write `clip_elements` once from final project state at `render.premaster`.
4. **Separate Service UIDs on `ttt-ci` (Amendment #7 / OQ-19):**
   With all 3 services sharing UID `wfdj`, a bug in `wfdj-bot` can read `wfdj-worker`'s RunPod/Drive secrets via `/proc`. Creating `wfdj-bot`, `wfdj-worker`, `wfdj-watchdog` UIDs takes 10 lines at `CP2` vs painful migration at `SC12`.
5. **RunPod `env` Secret Exposure:** Passing `GDRIVE_POD_SA_JSON`, `DATABASE_URL_MUSIC`, and `TAILSCALE_AUTHKEY_STUDIO` via RunPod `POST /pods` stores them in RunPod's pod metadata API. Moving to **Cloudflare R2 presigned URLs** + **Tailscale OAuth single-use keys** eliminates 2 of 3 standing pod secrets.

### 2.2 State-Machine, Transaction & Concurrency Bugs
- **Jev J1+J2 "same HTTP call" impossibility ([WFDJ-PRD.md](file:///c:/worldfamousdj/WFDJ-PRD.md#L1225-L1236)):** §7.3 states questions in one call cannot see each other's answers, yet puts J2 ("kept candidates' texts") in the same call as J1. Must be 2 sequential calls (J1 rerank → top 8 → J2 answerability) or evaluate all 40 candidates.
- **Holding Neon TX open across Gemini HTTP calls ([WFDJ-PRD.md](file:///c:/worldfamousdj/WFDJ-PRD.md#L1077)):** Under PgBouncer transaction pooling, external HTTP inside a transaction exhausts connections. Split into TX1 (`pending`) → HTTP → TX2 (`ready`).
- **10-min human tool-gate wait vs `music_make` stall watchdog ([WFDJ-PRD.md](file:///c:/worldfamousdj/WFDJ-PRD.md#L1369)):** While awaiting Bryson's Slack click on a Jev gate, pod-worker must explicitly heartbeat `progress_at` (with `progress_note='awaiting_tool_gate'`) so watchdog doesn't kill the job mid-wait.
- **Two-partner grading race & missing generation reversal ([WFDJ-PRD.md](file:///c:/worldfamousdj/WFDJ-PRD.md#L299-L312), [L992](file:///c:/worldfamousdj/WFDJ-PRD.md#L992)):** Concurrent Bryson/Grayson grades need `SELECT ... FOR UPDATE`; and §5.8 L992 omits `approved ↔ rejected` transitions required by §3.4 L311.
- **AuthZ matrix gaps ([WFDJ-PRD.md](file:///c:/worldfamousdj/WFDJ-PRD.md#L271-L293)):** Missing `/ops soundcloud-auth`, `/ops tiktok-auth`, `/review archive`, `/sound takedown`, and **all interactive buttons** (e.g., can Grayson click "Make anyway" during a Jev outage and spend GPU money?).

### 2.3 Statistical & Schema Bugs in §11 Learning Loop
1. **Division-by-zero & `log2(0)` crash (L1730, L1769):** On a new account (`v1_shares_only`), `baseline_median = 0` or `E = 0` crashes `vs_baseline_ratio` and `r_post`. Add Laplace smoothing or explicit zero-handling (`E = 0 → r_post = -1.0`).
2. **Multi-platform `decision_outcomes_uq` collision (L773 vs L1555):** `UNIQUE (decision_log_id, outcome_type)` collides when one generation is posted to TikTok + IG + YT. Add `post_id` (nullable or platform) to the unique key.
3. **Dual snapshot provenance (L843 vs L1723):** `post_scores` merges Display API views/shares with OCR saves, but only has a single `snapshot_id` FK. Split into `api_snapshot_id` + `ocr_snapshot_id`.
4. **Double-counting `lesson_applications` (L1807):** `nightly_rollup` updates `lessons.confidence` for "each new row" without a `confidence_applied_at` watermark column.
5. **Unreversible soft-rule patches (L775, L1788, L1811):** `rules` has no `previous_payload` / `rule_versions` history for `challenged → retired` reversion, and `lesson_synthesis` doesn't validate that patches target `soft` rules within hard ceilings.
6. **J4 outage contradiction (L1237 vs L1756):** §7.3 says J4 outage → `none`; §11.3 says → `oldest eligible`. Pick `none` (safer).
7. **Experiment validity (L1752–1800):**
   - *Survivorship bias:* Assigning variants before QA/grading lets a variant with 80% human rejections "win" on its few survivors. Gate proof on non-regression in accept rate / `r_grade`.
   - *Multi-arm nightly peeking:* Testing up to 3 arms every night at `p < 0.10` inflates real false-positive rate to ~25–35%. Evaluate only once N ≥ 8 + 2 weeks are reached (or apply Holm–Bonferroni).
   - *Song-selection confounder:* Each Gear 1 clip uses a *different* borrowed hit song whose viral pull dwarfs subtle production tweaks. Track/stratify by lane and consider paired-brief experiments when testing structural hypotheses.
   - *Pop trigger blind spots:* Sound-scope screenshots have no reminder cadence (so `sound_velocity_ok` rarely fires), and evaluating pop only at 72 h misses Day 5–14 slow-burn virality (also evaluate at 7 d).

### 2.4 Observability, Pod-Guard & Env Registry Gaps
- **Missing/mismatched env vars across services (§18 vs §4.3/§10):**
  - `SLACK_USER_BRYSON` missing from `D` (`watchdog` needs it to DM Bryson on `critical` incidents).
  - `RUNPOD_HARD_CAP_MINUTES`, `NIGHTLY_STOP_LOCAL_TIME`, `NIGHTLY_DRAIN_MINUTES` missing from `W` & `B`; `NIGHTLY_BOUNDARY_AT` (UTC ISO) missing from `W→P` for `wfdj-pod-guard`; `BUDGET_*` missing from `B` (`/music status`).
  - Missing entirely from §18: `DATABASE_URL_APP_DIRECT`, `BACKUP_AGE_PUBLIC_KEY`, `VLLM_CACHE_ROOT`, `TORCHINDUCTOR_CACHE_DIR`, `VIDEO_SAFE_ZONE_BOX`, `RUNPOD_FALLBACK_HOURLY_RATES_USD`, `RUNPOD_REGISTRY_AUTH_ID`, `TAILSCALE_OAUTH_CLIENT_ID/_SECRET` (or authkey expiry date).
- **`wfdj-pod-guard` gaps:** `runpodctl` is never installed in §8.1's pod image; root entrypoint `unset` must preserve RunPod's pod-scoped token for `wfdj-pod-guard` only; and **A-14's fallback ("kill vLLM so pod idles at minimum power") saves $0.00/hr** on RunPod (GPU is billed by allocation, not wattage).
- **Observability gaps:** No stale-heartbeat alert for `wfdj-bot`/`wfdj-worker` (if they crash-loop, watchdog keeps pinging healthchecks.io); no Neon-down direct webhook fallback in watchdog; pod `supervisord` logs lost on hard OOM unless written to `/workspace/studio/logs/{session_id}/`; `Lease TTL = 900 s` is 30× the 30 s heartbeat (lowering to `120 s` detects crashed workers 7.5× faster); `SIGTERM` graceful drain missing on `systemctl restart`.

---

## 3. High-Leverage Opportunities to Make WFDJ Significantly Deeper

### 3.1 Bass-Music Production Reality on Headless Linux (Post-OQ-08 Pivot)
The 2026-12-01 pivot to **bass house / dubstep / riddim** happened *after* `08-fable-audit.md`, leaving major musical gaps:

1. **Synthesis & Sound-Design Stack:** Competitive dubstep/riddim lives on wavetable/FM growls, heavy OTT multiband compression, comb/disperser/clipper chains, and rhythmic LFO/filter modulation. Driving only Surge XT + stock ReaEQ/ReaComp/ReaLimit via text JSON parameters is a severe musical ceiling.
   - *Opportunity:* Evaluate **Vital Linux VST3** (or pre-built curated Surge XT bass-house/dubstep macro patches with named macro parameters exposed cleanly to the agent) + **open-source Linux OTT / soft-clipper** (e.g., **LSP Multiband Compressor / Limiter**, **Airwindows** Linux VST3/LV2 clippers & saturation, or custom JSFX OTT/clipper) inside the templates!
2. **Bass-Music Loudness & Clipping:** Bass house/dubstep/riddim clubs & TikTok cuts routinely hit **−6 to −4 LUFS** via bus soft-clipping before limiting. Matchering (`use_limiter=False`) → REAPER `RENDER_NORMALIZE` has **no clipper stage**, and `wfdj-audio-qa` (`−8.8 ± 1.0 LUFS`, zero 3-sample full-scale runs) can either sound thin next to modern bass music or fail hard-clipped club masters.
   - *Opportunity:* Add a tuned mastering chain in `Master_Finalize.rpp` (soft-clipper + LSP Limiter / ReaLimit + per-lane loudness targets in `genre_cards`, e.g., `−7.5 ± 1.0` for bass house / `−6.5 ± 1.0` for dubstep) plus **Crest Factor / PSR** and **per-active-track non-silence** checks in `wfdj-audio-qa`.
3. **Theory Rules & Half-Time Bass Specifics:**
   - **`hard.midi_scale` (L1314):** Allow genre-configured scales (`phrygian`, `harmonic_minor`, `dorian`, `minor_pentatonic`—Phrygian b2 is the backbone of club bass!), lower `Sub_Bass` floor from `E1` (41.2 Hz) to **`C#1/D1` (36.7 Hz)**, and allow ≤ 1/16-bar legato overlap for 808/sub glides.
   - **`Dubstep_140` Template:** Sidechain `BASS_BUS` + `SYNTH_INST_BUS` to **BOTH `Kick` AND `Clap_Snare`** (snare on beat 3!), add a 120 Hz LPF on `Sub_Bass` triangle wave, clarify half-time bar semantics (16 half-time bars at 140 BPM = 27.4 s) + triplet (`1/8T`, `1/16T`) grid notation in Manual 09, and flag `4/3`/`3/4` tempo ratios for rhythmic chopping rather than straight polyrhythmic stretch.
   - **Missing High-Leverage DAW Verbs:** Add `item.duplicate` / `item.loop` (essential so 88-bar Gear 2 doesn't blow the 120-call cap), `item.set-gain`, `item.reverse` (reverse vocal swells/risers), `track.freeze` / `item.bounce` (for resampled dubstep growls), and `meter.measure` (fast pre-render peak/LUFS/sub-energy readout so the agent isn't gain-staging blind).
   - **Deconstruct Tuning for Bass Music:** Subprocess-isolate CUDA analysis models (100% VRAM reclamation next to vLLM); improve drop heuristic for 140 BPM half-time & loud-build fakeouts using sub-bass (<120 Hz) RMS + kick onset density; preserve both `bass` + `other` (or full instrumental) for distorted mid-bass slices; use 2–5 ms pre-transient fade-ins instead of 10 ms on downbeat.
4. **Closing the "Deaf Agent" Loop (Audio-Critic & Agent Evals):**
   Qwen3.8-27B cannot hear audio—it edits REAPER blind from JSON metadata, and GP1–GP6 only test technical sanity.
   - *Opportunity:* Build a **deterministic musical feature report** returned to the agent after a fast draft render (per-section LUFS curve, buildup-to-drop sub-bass jump in dB, vocal-vs-drop spectral masking ratio, stereo width below 150 Hz, rhythmic onset alignment to grid) so the agent gets 1–2 quantitative "listening" revision turns before final master! Plus add an offline **agent-trajectory eval harness** tracking tool-call validity, turn count, and QA pass rate across prompt/manual/vLLM updates.

### 3.2 Storage, Slack & Cost Reality Checks
1. **Google Workspace Business Starter Trap → Recommend Cloudflare R2 Now (Amendment #1):**
   - §13 budgets Google Workspace Business Starter at `$7–9/mo`—but Business Starter historically **does not include Shared Drives** (requires Business Standard ~$14–17/mo) AND caps at **30 GB** total storage (which fills up in ~30 days of lossless masters + 5 FLAC stems/song + b-roll + nightly dumps).
   - **Cloudflare R2** costs **~$3/mo** for 200 GB (zero egress), eliminates `GDRIVE_POD_SA_JSON` from RunPod pod metadata via short-lived presigned URLs, removes Drive's concurrent duplicate-folder & 30-day trash quirks, and still lets Bryson optionally sync approved renders locally via `rclone`.
2. **Slack Free-Plan 5 GB File Storage Cap (Missed in `08-fable-audit.md`):**
   - PRD §10.7 checked Slack Free's 90-day message limit, but **missed Slack Free's 5 GB workspace file cap**. Uploading 50–100 MB lossless hydration masters + 20–50 MB `clip.mp4` + `club.wav` for 15–25 clips/week will exhaust 5 GB in **1–2 weeks**, causing Slack to rollingly delete files from active `#wfdj-gen` cards!
   - *Fix:* For hydration, support a **pre-signed upload URL** (or R2/Drive drop folder watch) instead of routing 100 MB WAVs through Slack; for `#wfdj-gen`, upload a compact preview MP4 (~5–8 MB) to Slack and attach a signed download link for lossless WAV/high-bitrate MP4!
3. **True Cost Model Transparency (§13):**
   Add the omitted real-world items to §13 so there are zero surprises:
   - Beatport/Bandcamp lossless track purchases ("hydration"): **$50–$200/mo** (200+ tracks needed to populate empirical genre cards across L1–L4).
   - 1Password plan supporting Service Accounts + Environments: **$3–$20+/mo**.
   - DistroKid Musician Plus + Social Media Pack add-ons: **$4–$13/mo**.
   - Realistic MVP + tuning GPU burn (2.0–3.5 h/day incl. retries/debugging): **$160–$280/mo**.
   - One-time entertainment lawyer review (OQ-13): **$500–$2,000**.
   - **Realistic steady-state total:** **~$280–$450/mo** (vs PRD's $190–$240).

### 3.3 Distribution, Gear 2 Attribution & Visual Packaging Depth
1. **DistroKid Gear 2 Transfer & Catalog Hygiene:**
   - Upload Workflow C (62–90 s Sound Edits) as **TikTok / Instagram / Meta-only** on DistroKid so rough 60 s sound hooks don't pollute Bryson's Spotify/Apple Music artist profile or get rejected as snippets.
   - Resolve the **FUGA vs DistroKid mismatch** (PRD §9.1 L1501 cites FUGA manual matching, but OQ-06 chose DistroKid): because a 62 s sound edit and a 2:45 Gear 2 full track have different ISRCs and DistroKid lacks FUGA-style sound re-mapping, plan explicitly for either (a) releasing the initial sound edit with the exact drop hook as an intro/edit whose TikTok sound drives bio/profile discovery, or (b) switching to a distributor with TikTok sound-linking support once a sound clears 1,000+ fan videos.
2. **Strengthen A-01 & Close Silent-Mute Blindness:**
   - Test **A-01 with a realistic major-label borrowed vocal** (not just clean original audio) to confirm TikTok ACR doesn't hijack or mute the clip when the Official Sound is attached at 1–5% volume.
   - Because TikTok Display API **does not flag muted videos**, add a "Report mute/removal" button on post cards + an automated anomaly alert when a post gets views with `0` shares/likes/comments at 24 h, plus an **artist/label risk denylist** (preventing a batch of 5 clips from one aggressive label from triggering simultaneous strikes).
3. **Visual Packaging & Creator UX:**
   - Reusing the same small b-roll pool across 15–25 clips/week risks TikTok "unoriginal/reused content" throttling, and basic FFmpeg `drawtext` underperforms native kinetic captions. Add **word-level WhisperX kinetic captions** (ASS subtitles rendered cleanly via `libass`—already using WhisperX word timings in §8.2!), safe `textfile=` escaping, automatic b-roll crop/mirror/color-grade jitter, and safe `action_ms` boundary clamping.
   - Fix OCR validation (`K`/`M` rounding tolerance + small downward drift on unlikes/unsaves) and add a weekly **sound-count screenshot prompt** so `sound_velocity_ok` can actually trigger.

### 3.4 Polyglot Engineering Delivery, Pod Cold-Start & MVP CI
1. **Solve Pod Image Size & Cold-Boot Time Before M4:**
   CUDA + vLLM + REAPER + Surge XT + sfizz + PyTorch + BS-RoFormer + HTDemucs + `allin1` + BTC + WhisperX yields a **15–30 GB Docker image**. Pulling uncached layers can blow `RUNPOD_PROVISION_TIMEOUT_SEC=180`, and cold Triton/CUDA graph compilation can blow `RUNPOD_HEALTH_TIMEOUT_SEC=300`.
   - *Fix:* Put **only runtime binaries** in the Docker image, keep all ML checkpoints + Python wheels/venvs + **`VLLM_CACHE_ROOT` / `TORCHINDUCTOR_CACHE_DIR`** on the `/workspace` network volume, define container registry hosting (GHCR) + `pod/build.sh` build host, and benchmark cold start as new assumption **A-21**.
2. **Move Minimal CI From `SC12` Into MVP (Amendment #11):**
   §8.4 already mandates a CI check confirming zero banned code/script/path tools exist in `pod/vendor/`. A lightweight GitHub Actions workflow (`typecheck` + `vitest` + Postgres 16/`pgvector` `0001`–`0018` migration & AC7/AC11–AC14 role/RLS tests + Python `pytest`/`ruff` + shared `contracts/` JSON Schema & `DAW7` TS/Python theory parity fixtures) prevents subtle drift across the 6-language repo.
3. **Offline Local Dev Harness:**
   Add `docker-compose.dev.yml` (`pgvector/pgvector:pg16` + 3 roles) and dependency-injected external clients (`MediaStore`, `RunPodClient`, `JevClient`, `GeminiClient`, `SoundCloudClient`, `TikTokClient`) with deterministic stubs under `WFDJ_STUB=1` so the entire queue, billing state machine, RAG pipeline, and Slack modals can be tested locally with zero cloud spend.

---

## 4. Workspace Drift That Must Be Reconciled in Wave 0

Every older file in the repo still reflects the **Nov 29** design and directly contradicts `WFDJ-PRD.md` v2.0 + Bryson's 2026-12-01 decisions:

- **Internal `WFDJ-PRD.md` v2.0 & `09-open-questions.md` leftovers:**
  - `DAW6` ([WFDJ-PRD.md](file:///c:/worldfamousdj/WFDJ-PRD.md#L2038)) says "Five templates" instead of four; §8.9/§8.6 still mention dropped `128`/`130` BPM templates; §11.3 mentions melodic-bass; §0.3 has two items numbered `21.`; §15.5/§10.7 list 6 channels (omit `#wfdj-alerts`); `A-18` is misordered in §17; `E1–E8` are referenced in §15.1 without definitions.
  - [09-open-questions.md](file:///c:/worldfamousdj/docs/prd-audit/09-open-questions.md) Details for **OQ-04**, **OQ-08**, and **OQ-21** still show the pre-decision defaults (SMS, Country/Pop 5 templates, build-from-scratch bridge) instead of the 2026-12-01 Summary decisions.
- **Root & Handoff files:** [README.md](file:///c:/worldfamousdj/README.md), [HANDOFF_CLAUDE.md](file:///c:/worldfamousdj/HANDOFF_CLAUDE.md), [docs/ADR.md](file:///c:/worldfamousdj/docs/ADR.md) still point to `Main Stage PRD.md` and `wfdj-claude-handoff.zip`.
- **Supporting `docs/*.md`:** `tailscale-acl.md`, `ttt-ci-bootstrap.md`, `runpod-ops.md`, `access-and-cli-profiles.md`, `agent-daw-manual.md`, `agent-manual/*`, `jev-decisions.md`, `rag-embeddings.md`, `progression-pipeline.md`, `slack-ops.md`, `canonical-names.md`, `gap-audit-final.md`, `impl-plan.md` all still contain retired patterns (`:8000` Tailscale grant, `QWEN_BASE_URL_CONTROL`, single `/etc/wfdj/env`, `bryson` in `wfdj` group, `lua.execute`, `dsh-reaper-mcp`/`cli-anything-reaper`, Community Cloud, stop-not-terminate, migration ceiling `0012` only, old ID prefixes `S/T/R/A`).
- **Existing `src/**` & config bugs:**
  - [src/config.ts](file:///c:/worldfamousdj/src/config.ts#L32-L37) maps unknown Slack users to `'system'` instead of denying; defaults `WORKER_POLL_MS=5000` (PRD: `2000`); misses ~75 env vars.
  - [src/slack/bot.ts](file:///c:/worldfamousdj/src/slack/bot.ts#L50) still has `TODO: enqueue generate on accept` (violates B5); uses removed `PORT`; lacks `SLACK_TEAM_ID` & authZ checks.
  - [src/workers/queue-worker.ts](file:///c:/worldfamousdj/src/workers/queue-worker.ts#L84-L115) leaks errored jobs in `claimed`/`running` forever, has overlapping `setInterval` ticks, lacks `run_on='ttt-ci'` filter, and only recognizes 4 legacy job types.
  - [src/db/client.ts](file:///c:/worldfamousdj/src/db/client.ts) has no `pool.on('error')` handler (crashes on Neon idle disconnect).
  - [migrations/apply.sh](file:///c:/worldfamousdj/migrations/apply.sh) / [apply.ps1](file:///c:/worldfamousdj/migrations/apply.ps1) have no `schema_migrations` ledger, no checksums, no `--single-transaction` / `-- wfdj:no-transaction` handling, and use `DATABASE_URL` instead of `DATABASE_URL_DIRECT`.
  - `.env.example` keeps 6 retired vars and lacks ~50+ v2.0 vars; `.gitignore` misses Python, REAPER, key/SA JSON, and `.mp4` artifacts.

---

## 5. Proposed Wave-Based Implementation Plan Architecture (Preview)

Instead of trying to ship all of M0–M7 monolithically in 2 months (which risks delaying real TikTok posts & Official Sounds), we recommend structuring the Implementation Plan into **8 sequential-plus-parallel Waves** with two clean delivery cut lines (**MVP-Alpha** and **MVP-Beta**) and an explicit **Wave 0.5 De-Risking Spike Gate**:

```mermaid
flowchart TD
    W0["Wave 0: PRD Patches, Repo Hygiene & Monorepo Foundation"] --> W05["Wave 0.5: De-Risking Spikes (A-01, A-06, A-08/09, A-11/11b, A-14, A-19/20)"]
    W05 --> W1["Wave 1: Schema 0001-0018, Roles/RLS, Runner & Local Harness (M1)"]
    W1 --> W2["Wave 2: Control Plane, Security Hardening, MediaStore & Slack Core (M2)"]
    W2 --> W3["Wave 3: Progression, Rubric, Hydration & Text RAG (M3) — MVP-ALPHA"]
    W3 --> W4["Wave 4: RunPod v2 Lifecycle, 5-Layer Billing Guards & Watchdog (M4a)"]
    W05 --> W5["Wave 5: Pod Image, 3-UID Isolation, Deconstruct & REAPER Proxy/Templates (M4b)"]
    W4 --> W6["Wave 6: Hybrid RAG, Jev Gates, Make Plan & Bass-Music Golden Paths (M5)"]
    W5 --> W6
    W6 --> W7["Wave 7: Official Sounds, Publish Gate, Video Prep & Measurement (M6)"]
    W7 --> W8["Wave 8: Learning Loop, Experiments, Backup/DR & Prod Acceptance (M7) — MVP-BETA"]
```

| Wave | Scope | Unlocks / Why This Order Matters |
| --- | --- | --- |
| **Wave 0** | Patch `WFDJ-PRD.md` v2.1 (P0/P1 fixes above), update `ADR.md` amendments, archive `Main Stage PRD.md` + zip, establish polyglot monorepo (`src/`, `pod/`, `ops/`, `contracts/`, `tests/`), `.env.example`, `.gitignore`, Vitest/Pytest + MVP GitHub Actions CI. | Eliminates all spec contradictions and broken stubs before real code is written. |
| **Wave 0.5** | **De-Risking Spike Gate** (parallel): Test `A-01` (with borrowed vocal), `A-02` (first hand-made DistroKid sound edit), `A-06` (Jev on Neon Gateway), `A-08/A-09` (Qwen3.8-27B FP8+MTP+262K on PRO 6000), `A-11/A-11b` (`SP-REAPER` Linux MCP + Surge XT/Vital/sfizz preset loading), `A-14` (pod self-terminate), `A-19/A-20` (R2 vs Shared Drive + RunPod v2 endpoints). | Converts existential unknowns into facts *before* investing weeks in the wrong abstraction—and gets Official Sounds submitted in Week 1! |
| **Wave 1** | Migrations `0001`–`0018` (with DB-1..DB-8 fixes), checksummed `schema_migrations` runner, roles/grants/RLS/append-only triggers, `docker-compose.dev.yml`, automated AC7/AC11–AC14 SQL tests. | Solid, verified database foundation testable locally and on Neon Launch. |
| **Wave 2** | `ttt-ci` bootstrap (`ops/bootstrap.sh`, static `/usr/local/sbin/wfdj-render-env`, separate service UIDs, Tailscale grants), `MediaStore` (R2 or Shared Drive), lane-bounded `wfdj-worker`, `wfdj-watchdog`, `wfdj-bot` (Socket Mode + full authZ matrix + heartbeats), `ops/deploy.sh` with auto-rollback. | Production-hardened always-on control plane with zero GPU risk. |
| **Wave 3** *(MVP-Alpha)* | SoundCloud PKCE + poller + `/review add`, 10-field Block Kit rubric + two-partner `FOR UPDATE` rules, lossless hydration (bypassing Slack 5 GB cap), Gemini text embeddings + search. | **Bryson & Grayson start building the real bass-music library immediately while posting hand-made clips/sounds.** |
| **Wave 4** | RunPod REST v2 client (`gpu_start` job, adopt-by-name, fixed `provision_timeout`), single-active lock, orphan reconciler, DST-safe nightly drain, `$25/$300` live caps + `/budget`, `wfdj-pod-guard`, `#wfdj-alerts` dead-man verification. | 100% bulletproof billing safety proven before heavy studio runs. |
| **Wave 5** | Lean pod Docker image + `/workspace` cache layout, **3-UID pod isolation** (`wfdjsvc`/`studio`/`reaperd`), subprocess-isolated CUDA deconstruct pipeline, vendored/stripped REAPER MCP + `wfdj-reaper-proxy` + extended DAW verbs, 4 bass-music templates + JSFX + clipper/limiter `Master_Finalize`, dual TS/Py `wfdj-theory-check`, fixed `wfdj-audio-qa`, Manual 00–09. | Reproducible headless bass-music studio with verified security boundary and DSP quality. |
| **Wave 6** | Fixed dual-subquery Hybrid RAG + Knowledge corpus SQL, Jev J1/J2/J4/J8 (2-call J1→J2, outage overrides), `make_plan` + audio-critic feedback turn, Workflows A/B/C, GP1–GP6 + E9 recall@8 ≥ 0.70 + agent trajectory evals. | First real automated Gear 1 & Gear 2 bass-music renders landing in `#wfdj-gen`. |
| **Wave 7** | Official Sounds lifecycle (`/sound`), `deliver_generation` + publish gate, FFmpeg `video_prep` (safe `textfile=` + WhisperX kinetic captions + b-roll jitter), "Mark posted", Display API + OCR (with `K`/`M` tolerance & silent-mute anomaly alerts), 72 h/7 d scoring & Pop Trigger, Strike Governor + label denylist. | Full attention-to-ownership flywheel live with compliance guardrails. |
| **Wave 8** *(MVP-Beta)* | Experiment engine (fixed survivorship/peeking/zero-div bugs), Proof Law + reversible `rule_versions`, weekly `lesson_synthesis` + Sunday scoreboard, work ledger commands, direct-connection `backup_dump` + restore drill, secret rotation rehearsal, full §15.2 production acceptance sign-off. | Complete self-learning production system ready for Stage 1 scale. |
