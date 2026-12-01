# World Famous DJ (WFDJ) — Master Implementation Plan (v2.1)

**Date:** 2026-12-01 · **PRD of Record:** [`WFDJ-PRD.md`](../WFDJ-PRD.md) v2.1 · **Decisions:** [`docs/prd-audit/09-open-questions.md`](prd-audit/09-open-questions.md) · **Prior Audit:** [`docs/prd-audit/08-fable-audit.md`](prd-audit/08-fable-audit.md)
**Supersedes:** `docs/impl-plan.md` v0 (Nov 29 2026) and all Phase `−1..10` references in legacy docs.

---

## 1. Execution Strategy & Cut Lines

This plan organizes `WFDJ-PRD.md` v2.1 (milestones **M0–M7**) into **9 gated waves** (`Wave 0`, `Wave 0.5`, `Waves 1–8`) with **two hard delivery cut lines** so WFDJ builds real momentum (Official Sounds + bass-music library + TikTok posts) while the automated GPU studio is engineered in parallel:

- **Cut Line 1 — MVP-Alpha (End of Wave 3):** Database (`0001`–`0018`), hardened `ttt-ci` control plane, Cloudflare R2 `MediaStore`, Slack bot/worker/watchdog, SoundCloud capture, 10-field rubric, R2 presigned lossless hydration, and Gemini text search are **live in production**. Bryson & Grayson build the real bass-music library (`L1–L4`) immediately while submitting the first 5 hand-made Official Sounds on DistroKid (TikTok/IG-only) and posting manual clips.
- **Cut Line 2 — MVP-Beta (End of Wave 8):** Full RunPod RTX PRO 6000 lifecycle with 5-layer billing guards, 3-UID isolated headless bass-music REAPER studio (`BassHouse_126`, `Dubstep_140`, `TechHouse_126`, `OpenFormat_Mashup`, clipper/limiter `Master_Finalize`), Hybrid RAG + Jev + Quantitative Audio Critic, `video_prep` with WhisperX kinetic captions, Publish Gate, Display API + OCR measurement, and the self-learning experiment/lesson loop passing every item of `WFDJ-PRD.md` §15.2.

### Locked Architecture Upgrades Baked Into This Plan (2026-12-01)
1. **Cloudflare R2 + Presigned URLs (Amendment #1):** Primary `MediaStore` (`wfdj-media` + `wfdj-private`). Eliminates Google Workspace Starter's 30 GB / no-Shared-Drive trap, removes standing media credentials from RunPod, and protects Slack Free's 5 GB workspace file cap (presigned hydration uploads + compact preview MP4s in `#wfdj-gen`).
2. **Bass-Music Production Depth (Amendment #12):** Four MVP lanes (`L1` rap × bass house, `L2` rap × dubstep/riddim, `L3` pop × dubstep, `L4` country × tech house); Vital/LSP/Airwindows evaluation in `SP-REAPER`; per-lane club LUFS targets (`−7.5` / `−6.5` / `−8.8`); `Dubstep_140` kick+snare sidechain + `Sub_Bass` 120 Hz LPF; Phrygian/D1/legato theory rules; extended DAW verbs (`duplicate`/`loop`/`bounce`/`reverse`/`meter`); fixed `Single bass` (`DRUMS_BUS` excluded) & `Owned solo` QA; quantitative draft audio-critic loop.
3. **Security, Concurrency & MVP CI (Amendments #7, #10, #11, #12):**
   - Separate `ttt-ci` service UIDs (`wfdj-bot`, `wfdj-worker`, `wfdj-watchdog`) + static `/usr/local/sbin/wfdj-render-env`.
   - **3-UID pod isolation** (`wfdjsvc`, `reaperd`, `studio`) + `dsh` built-in bash/fs tools disabled.
   - Lane-bounded `wfdj-worker` concurrency (2 interactive + 1 batch + independent 1 s tool-gate loop) + `gpu_start`, `hydrate_track`, `deliver_generation` jobs.
   - Minimal GitHub Actions CI in MVP (typecheck, Vitest, PG16/`pgvector` `0001`–`0018` + role/RLS tests, Python `pytest`/`ruff`, `DAW7` TS/Python parity, F-016 vendored MCP tool audit).

### Ownership Split
| Owner | Primary Responsibility |
| --- | --- |
| **Bryson (Ops / Curator)** | `T1–T11` real IDs, SaaS account creation, 1Password secrets, RunPod prepaid setup, REAPER license, hand-made Week-1 Official Sounds, A-01/A-02 live tests, ear sign-off (A-18), legal review (OQ-13). |
| **Claude (Control, Data Ops & Flywheel)** | Wave 0 housekeeping/CI, `ttt-ci` bootstrap/systemd/Tailscale, Cloudflare R2 `MediaStore`, Slack Bot + AuthZ + Modals, lane-bounded Worker + Watchdog, RunPod v2 lifecycle + 5-layer billing guards, Packaging (`video_prep`, Publish Gate, Display API, OCR), Learning Loop, Backup/DR. |
| **Codex (Schema, RAG/Jev & Bass-Music Studio)** | Forward migrations `0013`–`0018` + checksummed runner, shared `contracts/`, Hybrid RAG + Jev client + E9 eval, Pod Dockerfile + 3-UID supervisord + `/workspace` cache, Deconstruct pipeline, `SP-REAPER` vendored MCP + `wfdj-reaper-proxy` + `wfdj-reaper` CLI, 4 bass templates + JSFX + `Master_Finalize`, dual TS/Py `wfdj-theory-check`, `wfdj-audio-qa` + audio critic, Agent Manual `00`–`09`, `GP1`–`GP6`. |

---

## 2. Wave Dependency Graph

```mermaid
flowchart TD
    W0["Wave 0: Repo Hygiene, Monorepo, Contracts & MVP CI"] --> W05["Wave 0.5: De-Risking Spike Gate (A-01..A-22)"]
    W05 --> W1["Wave 1: Schema 0001-0018, Roles/RLS & Local Harness (M1)"]
    W1 --> W2["Wave 2: Hardened Control Plane, R2 & Slack Core (M2)"]
    W2 --> W3["Wave 3: Capture, Rubric, R2 Hydration & Text RAG (M3) — MVP-ALPHA"]
    W3 --> W4["Wave 4: RunPod v2 Lifecycle & 5-Layer Billing Guards (M4a)"]
    W05 --> W5["Wave 5: Lean Pod Image, 3-UID Studio, Deconstruct & REAPER Proxy (M4b)"]
    W1 --> W5
    W4 --> W6["Wave 6: Hybrid RAG, Jev, Make Plan, Audio Critic & GP1-GP6 (M5)"]
    W5 --> W6
    W6 --> W7["Wave 7: Official Sounds, Publish Gate, Video Prep & Measurement (M6)"]
    W7 --> W8["Wave 8: Learning Loop, Backup/DR, Rotation & Prod Sign-Off (M7) — MVP-BETA"]
```

> **Parallelism win:** Once Wave 0.5 spikes pass and Wave 1 locks the schema/contracts, **Claude builds Waves 2 → 3 → 4** (`ttt-ci`, Slack, R2, RunPod lifecycle) **in parallel while Codex builds Wave 5** (Pod image, Deconstruct, vendored REAPER MCP, proxy, bass templates, JSFX, QA, Manual 00–09). They converge cleanly at Wave 6.

---

## 3. Target Polyglot Monorepo Layout (Established in Wave 0)

```text
c:\worldfamousdj\
├── WFDJ-PRD.md                       # PRD of record (v2.1)
├── README.md                         # Updated to v2.1 + R2 + 8-wave workflow
├── package.json                      # Node 20, Vitest, pino, @aws-sdk/client-s3, zod, @slack/bolt, pg
├── tsconfig.json / tsconfig.build.json
├── docker-compose.dev.yml            # Local pgvector/pgvector:pg16 + 3 roles for offline tests
├── .github/workflows/ci.yml          # MVP CI: TS, Py, PG16 0001-0018 + AC7/11-14, DAW7 parity, F-016
├── contracts/                        # Cross-language JSON Schemas & parity fixtures (TS Zod + Py Pydantic)
│   ├── make-plan.schema.json
│   ├── qa-report.schema.json
│   ├── audio-critic.schema.json
│   ├── reaper-cli.schema.json
│   ├── mix-setup.schema.json
│   ├── job-payloads.schema.json
│   └── fixtures/theory-parity.json   # Shared DAW7 key/tempo/scale/sub fixtures (TS == Python)
├── migrations/
│   ├── 0001_..0012_.sql              # Frozen Phase 0 base
│   ├── 0013_enum_values_and_roles.sql
│   ├── 0014_queue_gpu_actor.sql
│   ├── 0015_library_audio.sql
│   ├── 0016_create_publish.sql
│   ├── 0017_rag_hybrid.sql
│   ├── 0018_learning_grants_triggers.sql
│   └── run-migrations.ts             # Cross-platform checksummed schema_migrations runner (direct URL)
├── src/                              # Control plane (builds to dist/{bot,worker,watchdog}/main.js)
│   ├── shared/                       # config (per-service zod), db, logger (redacted), crypto, media-store (R2), theory-ts, contracts
│   ├── bot/                          # main.ts, authz, commands/*, modals/*, actions/*, heartbeats
│   ├── worker/                       # main.ts (lane-bounded), tool-gate-loop.ts, handlers/*, clients/{runpod,jev,gemini,soundcloud,tiktok}
│   ├── watchdog/                     # main.ts, scheduler, lease-sweeper, gpu-reconciler, generation-finalizer, incident-relay, deadman
│   ├── rag/                          # retrieve.ts (dual-subquery Assets + Knowledge), embed.ts, sync-playbooks.ts
│   └── learning/                     # score-posts.ts, pop-trigger.ts, experiments.ts, proof-law.ts, synthesis.ts, export-dataset.ts
├── pod/                              # On-demand RunPod RTX PRO 6000 studio stack
│   ├── Dockerfile                    # Lean runtime image (weights/wheels/caches on /workspace)
│   ├── versions.lock                 # Pinned versions for image-to-volume atomic sync
│   ├── build.sh                      # Builds & pushes to GHCR + updates RunPod template tag
│   ├── entrypoint.sh                 # Root bootstrap: svc.env, guard.env, Tailscale --ssh, atomic sync, 3-UID supervisord
│   ├── supervisord.conf              # Program groups: wfdjsvc, reaperd, studio (+ persistent /workspace/studio/logs)
│   ├── pyproject.toml                # Python packages: pod-worker, reaper-proxy, reaper-cli, theory-check, audio-qa, keydetect
│   ├── vendor/reaper-mcp/            # Pinned, stripped upstream REAPER MCP (CI-checked F-016)
│   ├── lua/                          # wfdj_bridge.lua, __startup.lua, custom WR verb extensions
│   ├── jsfx/                         # WFDJ_Transition_Washout, WFDJ_Mono_Sub (+ optional clipper)
│   ├── templates/                    # BassHouse_126.rpp, Dubstep_140.rpp, TechHouse_126.rpp, OpenFormat_Mashup.rpp, Master_Finalize.rpp
│   ├── assets/still.png              # Branded fallback waveform still
│   ├── tools/                        # seed_volume.sh, index_surge.py, wfdj-pod-guard.sh
│   └── tests/                        # golden.py (GP1-GP6), pytest unit/DSP/JSFX/security/F-016 suites
├── ops/                              # Hostinger ttt-ci infra & runbooks
│   ├── bootstrap.sh                  # Host wipe, packages (Node 20, ffmpeg+libass, fonts, age, op), 3 UIDs, slices, ufw
│   ├── wfdj-render-env.sh            # Installed statically to /usr/local/sbin/wfdj-render-env (0755 root:root)
│   ├── deploy.sh                     # Tag checkout, build, test, migrate, render-env, symlink flip, heartbeat verify, auto-rollback
│   ├── tailscale-policy.hujson       # Grants + SSH check mode (zero :8000 grant, crew=grayson only)
│   ├── systemd/                      # wfdj.slice, wfdj-{bot,worker,watchdog}.service, wfdj-alert@.service, user-slice drop-ins
│   ├── seed-volume.md / move-volume.md
├── docs/
│   ├── archive/Main Stage PRD.md     # Archived Nov 29 PRD
│   ├── agent-manual/                 # SKILL.md + 00..09 complete bass-music chapters
│   └── ...                           # Reconciled ADR.md, canonical-names.md, impl-plan.md
└── tests/                            # Vitest unit, stub integration, SQL role/RLS, DST, concurrency, rag/e9.jsonl
```

---

## 4. Detailed Wave Specifications

### Wave 0 — PRD Lock, Repo Hygiene, Monorepo Scaffold & MVP CI
**Goal:** Eliminate every legacy doc contradiction, remove broken stub hazards, create the polyglot repo skeleton, and turn on automated CI before feature code starts.

- **Entry Gate:** `WFDJ-PRD.md` v2.1 and `docs/prd-audit/09-open-questions.md` reviewed & accepted (Done 2026-12-01).
- **Deliverables:**
  1. **Repo housekeeping (OQ-23):** Initialize clean git history (if uncommitted); move `Main Stage PRD.md` → `docs/archive/Main Stage PRD.md`; delete `wfdj-claude-handoff.zip`; update `README.md`, `HANDOFF_CLAUDE.md`, `docs/ADR.md` (record Amendments #1–#12), and `docs/canonical-names.md` (add v2.1 names & resolved ID prefixes `GS/SC/TS/RP/WR/DAW/AC`). Mark superseded operational docs (`tailscale-acl.md`, `runpod-ops.md`, `ttt-ci-bootstrap.md`, `access-and-cli-profiles.md`, `jev-decisions.md`, `rag-embeddings.md`, `agent-daw-manual.md`) with a top banner pointing to `WFDJ-PRD.md` v2.1 as authoritative.
  2. **Env & ignore hygiene:** Rewrite `.env.example` to match `WFDJ-PRD.md` §18 verbatim (remove 7 retired vars; add all R2, RunPod v2, budget, nightly, TikTok, encryption, cache, and pod vars). Expand `.gitignore` for Python (`.venv/`, `__pycache__/`), REAPER (`*.rpp-bak`, `*.reapeaks`, `*.rk`), secrets (`*-sa.json`, `*.key`, `*.age`, `/etc/wfdj/*.env`), and `.mp4`/`.wav` artifacts.
  3. **Node/TS & Python scaffolding:** Update `package.json` (`start:{bot,worker,watchdog}`, `dev:*`, `test`, `lint`, `typecheck`, `db:migrate`, `sync:playbooks`; add `vitest`, `pino`, `@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner`, `luxon`/`@js-joda/core`, `tsx`) and `tsconfig.build.json` targeting `dist/{bot,worker,watchdog}/main.js`. Initialize `pod/pyproject.toml` (`pytest`, `ruff`, `pydantic`, `psycopg`).
  4. **Shared contracts (`contracts/`):** Author JSON Schemas for Make Plan, QA Report, Audio Critic Report, `wfdj-reaper` CLI JSON, `mix_setup`, and all 21 job payloads, plus initial `contracts/fixtures/theory-parity.json`.
  5. **Local DB harness & MVP CI:** Create `docker-compose.dev.yml` (`pgvector/pgvector:pg16` with init SQL creating `wfdj_app`, `wfdj_music`, `wfdj_readonly`) and `.github/workflows/ci.yml` running TS typecheck/Vitest, Python `pytest`/`ruff`, PG16 migration runner, and F-016 banned-tool check placeholder.
- **Owners:** Claude (housekeeping, Node/TS, CI, `.env.example`), Codex (`contracts/`, `pod/pyproject.toml`, `docker-compose.dev.yml`).
- **Exit Criteria:** `npm run typecheck`, `npm test`, `pytest`, and GitHub Actions CI all pass green on a clean checkout; zero references to `QWEN_BASE_URL_CONTROL`, `lua.execute`, or `enqueue generate on accept` remain in active code.

---

### Wave 0.5 — De-Risking Spike Gate & Week-1 Sound Submissions (M0)
**Goal:** Convert every existential unknown (`A-01`–`A-22`) into verified engineering facts *before* building full subsystems, while Bryson submits the first 5 hand-made Official Sounds so they go live during Waves 1–3.

- **Entry Gate:** Wave 0 complete; Bryson completes **Day-1 M0 accounts** (RunPod prepaid $60 + scoped key, Cloudflare R2 buckets, Neon Launch project, 1Password SA, DistroKid, TikTok dev app).
- **Parallel Spikes (each result recorded in a spike log + `open_questions`):**

| Spike | Tests Assumption | Procedure | Pass Condition / Triggered Fallback |
| --- | --- | --- | --- |
| **SP-TIKTOK** | `A-01`, `A-02`, `A-13` | Bryson makes & submits 5 hand-made bass-music Sound Edits (62–90 s, hook at 0:00, **TikTok/IG-only**) on DistroKid; records actual submit→live lag. Once live, posts 3 test clips (≥ 1 with a realistic major-label borrowed vocal) at 0%, 2%, 5% added-sound volume. Tests TikTok Display API OAuth `video/list`. | Clips appear on Official Sound page, stay unmuted, and count increments. Records working added-sound % and whether Display API or OCR-only applies. |
| **SP-R2** | `A-19` | Presigned `PUT`/`GET` 300 MB lossless test file to `wfdj-media` from `ttt-ci` and a cheap RunPod pod; verify `wfdj-private` is unreachable. | < 15 s transfer, zero standing keys on pod. Fallback: Workspace Business Standard (`gdrive`). |
| **SP-RUNPOD** | `A-14`, `A-20`, `A-03` | Verify RunPod REST v2 (`api.runpod.io/v2`) create, tag, list, `action: terminate`, and 404 verification with scoped API key. Verify `runpodctl remove pod` inside a test pod (A-14) and Tailscale userspace `--ssh` (A-03). | Exact REST v2 payloads locked; self-terminate stops billing without accessing other pods. If A-14 fails → lower prepaid ceiling to $30 + add Cloudflare Worker dead-man terminator. |
| **SP-JEV** | `A-06` | `curl` smoke against Neon AI Gateway for Jev 1.14 (`score`, `noul`, `choice` questions). | Schema-valid answers < 2 s; exact `JEV_MODEL` & `JEV_PATH` locked. Fallback: alternate Jev provider (Cloudflare Workers AI) or permanent RRF + curator confirm. |
| **SP-QWEN** | `A-08`, `A-09`, `A-21` | Boot 1 RTX PRO 6000 pod with network volume; benchmark `Qwen/Qwen3.8-27B-FP8` on pinned vLLM (`262144` ctx, `0.80` mem, `qwen3_coder`, MTP), 50 scripted tool calls, 128-token warmup decode tok/s, `/workspace/cache` cold-boot timing, and concurrent subprocess BS-RoFormer/Demucs VRAM fit. | ≥ 100 tok/s (or accepted deviation), zero parser errors, cold boot ≤ 300 s, deconstruct fits in remaining ~19 GB VRAM. Fallback: `131072` ctx or sequential deconstruct-before-vLLM. |
| **SP-REAPER** | `A-10`, `A-11`, `A-11b`, `A-18` | Audit REAPER EULA (A-10). Test top upstream REAPER MCP candidates (`xDarkzx/Reaper-MCP`, `TwelveTake`, `bonfire-systems/reaper-mcp`) under headless Linux REAPER + Xvfb + Dummy Audio (UID `reaperd`). Verify: (1) 50 consecutive renders with `RENDER_TAILFLAG=0` and zero dialogs, (2) clean stripping of Lua/shell/path tools, (3) VST3 **Surge XT + Vital + sfizz + LSP Multiband/Limiter + Airwindows** load & `.fxp`/`.vital`/`.sfz` preset loading, (4) Matchering + `Master_Finalize` clipper/limiter ear test by Bryson on 3 bass-music premasters. | Chosen upstream vendored into `pod/vendor/reaper-mcp/` (or hand-written Lua bridge fallback triggered), bass plugin stack + preset loading mechanism locked, Bryson ear sign-off on A-18. |
| **SP-OPS** | `A-04`, `A-15`, `A-16`, `A-22` | Verify SoundCloud private playlist read/write (A-04), Gemini paid-tier data-use clause (A-15), Neon `pgvector ≥ 0.8` `hnsw.iterative_scan` + 1,000-job `SKIP LOCKED` concurrency (A-16), and 1Password CLI ≥ 2.41 headless render (A-22). | All four verified or fallback recorded. |

- **Owners:** Bryson (`SP-TIKTOK`, `A-10`, `A-15`, ear sign-off), Claude (`SP-R2`, `SP-RUNPOD`, `SP-OPS`), Codex (`SP-JEV`, `SP-QWEN`, `SP-REAPER`).
- **Exit Criteria:** Every Tier-1 assumption (`A-01`, `A-06`, `A-08`, `A-09`, `A-11`, `A-11b`, `A-14`, `A-19`, `A-20`) has a documented PASS or activated fallback, and 5 hand-made Official Sounds are submitted on DistroKid.

---

### Wave 1 — Database Schema `0001`–`0018`, Roles/RLS & Migration Runner (M1)
**Goal:** Bring local Docker Postgres 16 and Neon Launch (`worldfamousdj/main`) to the exact v2.1 target schema with provable role isolation, RLS, and append-only enforcement.

- **Entry Gate:** Wave 0 complete + Neon Launch project (`T7`, 7-day history, scale-to-zero off) & 3 roles (`wfdj_app`, `wfdj_music`, `wfdj_readonly`) created.
- **Deliverables:**
  1. **Checksummed migration runner (`migrations/run-migrations.ts`):** Uses `DATABASE_URL_DIRECT`, creates `schema_migrations(version, applied_at, checksum)`, handles `-- wfdj:no-transaction` (`0013`) vs `--single-transaction` (`0014`–`0018`), verifies checksums on re-run, and supports existing `0001`–`0012` baseline fingerprinting. Replaces `apply.sh`/`apply.ps1` in `package.json`.
  2. **Forward migrations `0013`–`0018`** incorporating every v2.1 P0 fix (`DB-1`–`DB-8`):
     - `0013_enum_values_and_roles.sql` (`-- wfdj:no-transaction`): 7 enum extensions + role existence assertions.
     - `0014_queue_gpu_actor.sql`: `actor_ref → actor_id` on **all 9 tables** (incl. `source_events`); `jobs` lease/progress/deadline/actor columns + 21-type `jobs_job_type_chk` (incl. `gpu_start`, `hydrate_track`, `deliver_generation`) + partial `jobs_idem_uq` (`WHERE status NOT IN ('failed','cancelled','dead_letter')`) + `jobs_claim_idx` keeping `run_after`; `gpu_sessions` columns + `Blackwell Server Edition` default + `uniq_single_active_gpu_session`; `tool_gate_requests`, `service_heartbeats`, `budget_overrides`; `max_runtime_sec()` + `stall_sec()` SQL functions; `ops_incidents` & `cost_daily` columns.
     - `0015_library_audio.sql`: `hydration_status`; `songs` columns + partial unique URL/SHA indexes; `song_beatgrids` (incl. `alt_bpm`); `song_sections.source` (NO duplicate `song_lyrics.words/language`!); `song_stems`; `library_assets` (incl. `inst_storage_uri`); `media_objects` (incl. `metadata` & `last_used_at`); `oauth_tokens` + drop plaintext tokens from `soundcloud_accounts`.
     - `0016_create_publish.sql`: `planning_sessions`, `generations` (incl. `publish_gate_status`, B8 CHECK, `generations_job_uq`), `decision_log`, `decision_outcomes` (multi-platform `post_id` unique key), `rules` (incl. `previous_payload` + immutable hard-rule CHECK), `genre_cards` (seeded with L1–L4 bass-music cards & per-lane LUFS targets), `genre_bridges`, `owned_elements`/`versions`, `official_sound_status` + `official_sounds`, `releases`, `clip_elements`, `posts`, `post_stat_snapshots` (post/sound scope), `post_scores` (`api_snapshot_id` + `ocr_snapshot_id`).
     - `0017_rag_hybrid.sql`: Dynamic `pg_constraint` drops (fixes `DB-4`), `embedding_registry` chunking/status, `retrieval_documents` `search_tsv_simple` GIN, `playbooks` hash, HNSW rebuild `(m=16, ef_construction=64)`.
     - `0018_learning_grants_triggers.sql`: `lessons`, `lesson_applications.confidence_applied_at`, `experiments` (`control_variant_id` FK; NO duplicate `hypothesis`!), `experiment_variants`/`assignments`; `wfdj_append_only()` triggers on all 6 append-only tables; complete `REVOKE ALL` + **complete Grants Matrix** (incl. `service_heartbeats`, `source_events`, `soundcloud_playlist_tracks`, `experiment_assignments`, `ship_calendar_entries`, `learning_metrics_daily`, `open_questions`, and `wfdj_music` updates on `jobs.run_after`, `songs.metadata`, `library_assets.mix_setup`/`inst_storage_uri`, scoped `clip_elements`); RLS policies on `jobs`, `generations`, `clip_elements`, `service_heartbeats`; ~25 missing FK indexes.
  3. **Automated SQL test suite (`tests/db/schema-and-roles.test.ts`):** Runs against Docker PG16 in CI and verifies idempotency, checksum tamper detection, `AC7`, `AC11`, `AC12`, `AC13`, `AC14`, `B1` single-active lock, `B8` `commercial_track` CHECK, and `A-16` 1,000-job concurrent `SKIP LOCKED` claims with zero double-claims.
- **Owner:** Codex (migrations + runner + SQL tests), Bryson (Neon project + role creation).
- **Exit Criteria:** `0001`–`0018` applied cleanly to both Docker PG16 (in CI) and Neon Launch `main`; all AC7/AC11–AC14 + concurrency tests pass; Neon 7-day PITR verified.

---

### Wave 2 — Hardened Control Plane, R2 MediaStore & Slack Core (M2: `CP1`–`CP11`)
**Goal:** Stand up the always-on `ttt-ci` control plane with zero secret sprawl, separate service UIDs, Cloudflare R2 `MediaStore`, lane-bounded queue worker, watchdog, and authorized Slack Socket Mode bot.

- **Entry Gate:** Wave 1 complete + `T2–T4`, `T8`, Cloudflare R2 buckets, Slack app created (6 bot channels + `#wfdj-alerts`), 1Password vault `WorldFamousDJ`, Tailscale OAuth client, `healthchecks.io` configured.
- **Deliverables:**
  1. **Host bootstrap & security (`ops/bootstrap.sh`, `ops/tailscale-policy.hujson`, `ops/wfdj-render-env.sh`):**
     - Wipe old TTT/CI stacks (`CP1`); install Node 20, git, `psql`, `ffmpeg` (`libass`), `fonts-dejavu-core`, `age`, `op` ≥ 2.41, Tailscale, chrony, ufw.
     - Create separate service UIDs `wfdj-bot`, `wfdj-worker`, `wfdj-watchdog`, groups `wfdj-deploy` (`bryson`), `wfdj-media`; install static `/usr/local/sbin/wfdj-render-env` (`0755 root:root`) writing 4 `0600 root:root` env files (`bot/worker/watchdog/alert.env`) + `/etc/wfdj/env` marker; pin `sudoers` strictly (`CP2`, `CP3`).
     - Apply `ops/tailscale-policy.hujson` (zero `:8000` grant, crew SSH `grayson` only, owner SSH `check` mode) and verify `TS1–TS8`, `AC2`.
     - Configure `wfdj.slice` (`MemoryLow=3G/High=5G/Max=6G`) + user slices (`4G` max) + 3 hardened systemd units (`TimeoutStopSec=60` `SIGTERM` drain, `OnFailure=wfdj-alert@%n.service`) (`CP4`).
  2. **Shared core (`src/shared/`):** Per-service strict Zod config schemas (`WFDJ_STUB=1` dev-only), `pg` pool with `pool.on('error')` + graceful shutdown + `withTransaction`, `pino` logger with secret redaction, AES-256-GCM token vault (`v1 || 12B IV || ct || 16B tag`, AAD=`provider`, `_PREV` key rotation), Cloudflare R2 `MediaStore` (`put/get/head/delete/list/presignPut/presignGet`, `CP6`), and TypeScript `wfdj-theory-check` subset (passing `contracts/fixtures/theory-parity.json`).
  3. **Slack bot (`src/bot/`):** Socket Mode (no HTTP port), `SLACK_TEAM_ID` enforcement, full §3.3 AuthZ matrix (commands + interactive buttons, unknown user rejected & logged to `collab_events`), 3 s ack budget with in-memory 1 h p99 ring buffer exported via `service_heartbeats`, coalesced `chat.update` (3 s), `/ops health|dead|requeue|cancel|ack`, `/goals`, `/work`, `/blocked`, `/checkin`.
  4. **Lane-bounded worker (`src/worker/`) & watchdog (`src/watchdog/`):**
     - Worker: 2 interactive slots + 1 batch slot + independent 1 s `tool_gate_requests` loop; `WORKER_POLL_MS=2000`, `WORKER_LEASE_TTL_SEC=120`, 30 s heartbeats, guarded `claimed_by` terminal updates, `SIGTERM` graceful drain, `cache_prune` with 10 GB budget + 15% low-disk stop (`CP5`).
     - Watchdog: Sole DST-safe scheduler (America/Chicago, no cron/timers), 30 s lease/stall/deadline sweeper, 5 s `ops_incidents` Slack relay with 10 min dedupe + Bryson DM on `critical`, stale `service_heartbeats` (> 90 s) alert, Neon-down direct webhook fallback (`CP8`), 60 s `healthchecks.io` dead-man ping → `#wfdj-alerts` (`CP11`).
  5. **Release deploy with auto-rollback (`ops/deploy.sh`, `CP7`):** Lockfile, tag checkout to `/opt/wfdj/releases/{sha}`, `npm ci && build && test`, direct migrate, `sudo /usr/local/sbin/wfdj-render-env`, symlink flip, restart, 60 s 3-heartbeat verification, automatic symlink rollback on failure.
- **Owner:** Claude (all code/ops), Bryson (host wipe, 1P secrets, Tailscale paste, Slack app).
- **Exit Criteria:** `CP1–CP8`, `CP10–CP11` green; reboot smoke passes; `AC2` & `TS1–TS8` verified; unauthorized 3rd Slack user & Grayson curator-only denials tested; deploy auto-rollback demonstrated once.

---

### Wave 3 — Capture, Rubric, R2 Hydration & Text RAG (M3: `P1`–`P10`) — **MVP-ALPHA**
**Goal:** Ship the complete library-building pipeline so Bryson & Grayson can capture, grade, hydrate, and search bass-music tracks immediately with zero GPU spend.

- **Entry Gate:** Wave 2 complete + SoundCloud Artist Pro OAuth (`T5`, `T6`) + paid Gemini API key (`GEMINI_API_KEY`).
- **Deliverables:**
  1. **SoundCloud capture & URL ingest (`P5–P7`):** OAuth 2.1 PKCE (`/ops soundcloud-auth`), AES-256-GCM storage in `oauth_tokens`, `token_refresh` job at 50% life (atomic single-use refresh commit), `sc_poll` every 180 s (metadata-only per ToS), `/review add <url>` (canonicalizing `soundcloud.com`, `on.soundcloud.com`, Beatport, Bandcamp, YouTube, Spotify) with serialized playlist write-back + 500-track cap warning, `#wfdj-ingest` paste & `slack_file` handler, `ingest_track` posting Block Kit rubric cards to `#wfdj-grades`.
  2. **10-field Rubric modal & two-partner rules (`P2–P4`, `P8`, `P10`):** Full 10-field ADR modal (incl. `why_picked`, `m:ss-m:ss label [note]` parser with `end > start` validation, `mix_setup` JSONB, `reference_use`, `accept|reject|abstain`), `SELECT ... FOR UPDATE` two-partner resolution (§3.4 incl. curator reversals), `songs.primary_genre_id` lane selection, `library_assets` creation (`commercial_track='research_only'` default; curator-only `commercial_clear` modal), `/review next|status|archive`. **Automated test `accept_never_boots_gpu` (B5) enforced in CI.**
  3. **R2 presigned lossless hydration (`P9`):** Card thread "Get lossless upload link" button minting 15-min R2 presigned `PUT` URL (plus small-file Slack drop fallback) → `hydrate_track` job → `ffprobe` validation (WAV/AIFF/FLAC, ≥ 44.1 kHz, ≥ 16-bit or 32-bit float `pcm_f32le`, mono or stereo, ±3 s duration prompt, ≤ 400 MB) → SHA-256 dedupe → R2 `media/masters/{song_id}/` → 5-option `master_source` prompt → pending `deconstruct_track` job (no GPU boot).
  4. **Gemini text indexing (`embed_entity`, `sync-playbooks`):** Split TX1 (`pending`) → Gemini `gemini-embedding-2` @ 1536 HTTP → TX2 (`ready` + supersede older chunks) — never holding Neon TX across HTTP. Embeds human-typed rubric/asset text (respecting OQ-05), genre cards, and playbooks; advances `songs` `scored → indexed → in_library`.
- **Owner:** Claude (Slack UI, SoundCloud, hydration), Codex (`embed_entity`, `sync-playbooks`, text retrieval).
- **Exit Criteria (**MVP-Alpha Live**):** `P1–P10` green; `accept_never_boots_gpu` passes; real SoundCloud track → graded in `#wfdj-grades` → hydrated via R2 presigned link → searchable by text → pending `deconstruct_track` waiting cleanly with GPU OFF.

---

### Wave 4 — RunPod v2 Lifecycle & 5-Layer Billing Guards (M4a: `RP1`–`RP6`, `RP8`–`RP9`)
**Goal:** Build and prove 100% bulletproof on-demand GPU session orchestration and billing safety *before* attaching heavy studio workloads. *(Runs in parallel with Wave 5.)*

- **Entry Gate:** Wave 0.5 (`SP-RUNPOD`) + Wave 2 complete.
- **Deliverables:**
  1. **RunPod REST v2 client (`src/worker/clients/runpod.ts`, `RP1`):** Verified `api.runpod.io/v2` create, get, list, tag (`wfdj=studio`, `session={id}`), `action: terminate`, adopt-by-name (`wfdj-studio-{id[:8]}`), empty `ports`, Secure Cloud only, scoped key, single-use Tailscale studio key minting via OAuth client.
  2. **Session state machine & race closure (`RP2`, `RP4`, `RP5`):** `gpu_start` job + `ensureGpuSession(actor, origin)` with `uniq_single_active_gpu_session` (`starting/on/draining/stopping`); atomic `WHERE status='starting'` check before every `POST /pods` and `pod_id` write; `RUNPOD_PROVISION_TIMEOUT_SEC=420` (safely exceeding 30/60/120 s stock-out retries + `RUNPOD_GPU_FALLBACKS` with per-GPU rate lookup); `RUNPOD_HEALTH_TIMEOUT_SEC=300`; verified terminate polling every 5 s up to 120 s (lock held until 404); DST-safe America/Chicago `nightly_boundary_at` + 15-min drain + immediate `draining → stopping` once empty; idle pause tied strictly to active `progress_at` within stall window; `/music start|stop|status|extend` (max 3 × 20 min).
  3. **5-layer billing guards (`RP3`, `RP6`, `RP8`, `RP9`):**
     - Layer 1: Watchdog idle/hard-cap/nightly/health rules.
     - Layer 2: 60 s orphan reconciler (> 5 min grace, ignores `wfdj-seed-*`).
     - Layer 3: `$25/day` & `$300/mo` hard caps (including **live accrued cost** of active session) + 80% alert + curator `/budget show|override`.
     - Layer 4: Root `pod/tools/wfdj-pod-guard.sh` (4 h 10 m uptime, 15 m lost `/run/wfdj/last_neon_heartbeat`, UTC `NIGHTLY_BOUNDARY_AT + 10 m` → `runpodctl remove pod`).
     - Layer 5: `$60` prepaid ceiling (auto-recharge off) + deliberate `$5` zero-balance test (`RP9`).
  4. **Offline stub + live billing test suite (`tests/gpu/lifecycle.test.ts`):** Tests every state transition, concurrent `/music start`, both DST spring-forward/fall-back nights, stock-out retry + provision timeout, live accrued cap refusal, and orphan reaping with a stub RunPod server; then demonstrates all 10 live billing safety proofs in `#wfdj-ops` (§15.2).
- **Owner:** Claude (control plane + RunPod v2 + tests), Codex (`wfdj-pod-guard.sh`), Bryson (`RP9` prepaid test).
- **Exit Criteria:** `RP1–RP6`, `RP8–RP9` green; every billing-safety proof in §15.2 demonstrated in `#wfdj-ops` with session IDs and verified $0 orphan billing.

---

### Wave 5 — Lean Pod Image, 3-UID Studio, Deconstruct & Bass-Music REAPER Surface (M4b: `RP7`, `DAW1`–`DAW9`)
**Goal:** Build the version-pinned, 3-UID isolated headless bass-music DAW studio on RunPod RTX PRO 6000 with deconstruction, vendored stripped MCP proxy, 4 bass templates, custom JSFX, dual-language theory check, bass mastering, Audio QA + Critic, and complete Agent Manual `00`–`09`. *(Runs in parallel with Waves 2–4 after Wave 0.5 + Wave 1.)*

- **Entry Gate:** Wave 0.5 (`SP-QWEN`, `SP-REAPER`) + Wave 1 complete.
- **Deliverables:**
  1. **Lean Pod Image & Volume Seeding (`pod/Dockerfile`, `pod/entrypoint.sh`, `pod/supervisord.conf`, `pod/tools/seed_volume.sh`, `pod/build.sh`, `RP7`):**
     - Lean Ubuntu 24.04 + CUDA + pinned vLLM (`≥ 0.17.0`, `VLLM_CACHE_ROOT` / `TORCHINDUCTOR_CACHE_DIR` on `/workspace/cache`), `dsh` (all native bash/fs tools disabled), headless REAPER 7.x + Xvfb, Surge XT VST3 + Vital VST3 (per `SP-REAPER`) + `sfizz` VST3 + LSP Multiband/Limiter + Airwindows clippers, `matchering` 2.x, `ffmpeg`, `runpodctl`, Tailscale.
     - **3-UID isolation:** `wfdjsvc` (`wfdj-pod-worker`, `wfdj-reaper-proxy`), `reaperd` (`Xvfb`, `reaper`, vendored bridge, `/home/reaperd/.config/REAPER`, `0440` license), `studio` (`vllm`, `dsh`, `wfdj-audio-qa`, subprocess-isolated analysis CLIs). Atomic `rsync` of templates/samples/manuals owned `root:reaperd`; `/studio/scratch/bridge` `0770 wfdjsvc:reaperd`; persistent `supervisord` logs in `/workspace/studio/logs/{session_id}/`.
     - Pushed to GHCR via `pod/build.sh` with git SHA tag; `ops/seed-volume.md` & `ops/move-volume.md` runbooks; 128-token warmup decode tok/s check at boot.
  2. **Bass-Music Deconstruct Pipeline (`deconstruct_track`):** Subprocess-isolated CUDA workers for BS-RoFormer, `htdemucs_ft`, `allin1` + half-time bass-music drop heuristic (sub-bass <120 Hz + kick onset density), `librosa.estimate_tuning` CQT keydetect, BTC chords, WhisperX lyrics + word timings, 2–5 ms pre-transient beat-snapped FLAC slices (`storage_uri` + `inst_storage_uri` incl. `bass+other` for distorted mid-bass), fast slice-only re-cut on late highlights, presigned R2 uploads + SHA-256 `media_objects`.
  3. **Vendored Stripped REAPER MCP + `wfdj-reaper-proxy` + `wfdj-reaper` CLI (`DAW1–DAW4`):**
     - Vendored upstream in `pod/vendor/reaper-mcp/` with all Lua/shell/path-exec tools deleted + **mandatory CI F-016 check**.
     - Proxy over Unix socket `/run/wfdj-proxy/mcp.sock` (`0660 wfdjsvc:studio`) exposing the extended §8.4 verb table (incl. `item.duplicate/loop/set-gain/reverse`, `track.freeze`/`item.bounce`, `meter.measure`, state-chunk/`.RPL` `fx.load-preset`, `RENDER_TAILFLAG=0` forced), `realpath` + `O_NOFOLLOW` path jail, `Undo_BeginBlock/EndBlock`, budgets (150 turns / 120 tools / 3 renders / 40 min), `tool_gate_requests` flow (with `progress_at` heartbeats during 10-min human waits), and atomic `clip_elements` write at `render.premaster`.
  4. **4 Bass-Music Templates, JSFX & Mastering (`DAW6`, `DAW8`):**
     - `BassHouse_126.rpp`, `Dubstep_140.rpp` (**Kick + Clap_Snare sidechain 3/4**, `Sub_Bass` 120 Hz LPF, `Mid_Bass_2`/`3` OTT+clipper slots), `TechHouse_126.rpp`, `OpenFormat_Mashup.rpp`, `Master_Finalize.rpp` (soft-clipper + LSP Limiter / ReaLimit + REAPER normalize).
     - Unit-tested JSFX (`WFDJ_Transition_Washout`, `WFDJ_Mono_Sub`) + `pod/tools/index_surge.py` + `samples/LICENCES.csv`.
     - Mastering downloads genre reference from R2 `media/references/` (never baked in image) → Matchering (`use_limiter=False`) → `Master_Finalize.rpp` at per-lane LUFS (`club.wav`) and `−14.0 LUFS` (`stream.wav`).
  5. **Dual Theory Check, Audio QA & Quantitative Audio Critic (`DAW7`, `DAW9`):**
     - Full Python `wfdj-theory-check` (Phrygian/minor/harmonic/dorian/pentatonic scales, `Sub_Bass` floor `C#1/D1`, ≤ 1/16-bar legato overlap, `4/3`/`3/4` chop flags, `Mid_Bass_2/3` under `hard.single_bass`) verified against `contracts/fixtures/theory-parity.json` matching TS 100%.
     - `wfdj-audio-qa` with failing fixtures for every check: per-lane club LUFS, `−14` stream LUFS, true peak, 3-sample clip, **Crest Factor / PSR**, **active-track non-silence**, 2.0 s internal silence, ±1 beat duration, mono sub, **Single bass (`DRUMS_BUS` excluded)**, **`Lead_Vocal_Stem` solo window**, and `commercial_track` check.
     - Quantitative **Audio-Critic report** (`contracts/audio-critic.schema.json`: per-section LUFS curve, buildup→drop sub-bass jump, 1–4 kHz vocal masking, <150 Hz width, onset alignment) fed back to `dsh` for 1–2 draft revision turns.
  6. **Complete Agent Manual `00`–`09` (`DAW5`):** Author `SKILL.md` + chapters `00`–`09` per §8.9 (126/140/150 BPM half-time & triplet bar maps, audio-critic usage, failure recovery incl. vLLM non-MTP restart) + auto-generated `cheatsheet.json`.
- **Owner:** Codex (all pod/DAW/DSP/manual deliverables), Bryson (ear sign-off on templates & mastering).
- **Exit Criteria:** `RP7`, `DAW1–DAW9` green on a live RTX PRO 6000 pod; 3-UID isolation verified (`studio` cannot read `/run/wfdj`, `/home/reaperd`, or `/studio/scratch/bridge`); F-016 CI test & `DAW7` parity pass; deconstruct completes a real bass-music song in ≤ 3 min.

---

### Wave 6 — Hybrid RAG, Jev Gates, `make_plan` & Golden Paths (M5: `E1`–`E9`, `DAW10`)
**Goal:** Connect `ttt-ci` planning (Hybrid RAG + Jev + Theory pre-filter) to the Wave 5 pod studio and pass all 6 Golden Paths plus end-to-end Workflows A, B, and C.

- **Entry Gate:** Waves 3, 4, and 5 complete.
- **Deliverables:**
  1. **Audio embedding sweep & Hybrid RAG (`src/rag/retrieve.ts`, `E1–E9`):** Watchdog 30 s sweep queues audio `embed_entity` for `audio_ready=true` assets checking slice SHA-256 `content_hash` (handles re-hydration). Implement fixed §7.2 Assets SQL (**two separate `LIMIT $5` subqueries** for `vec_text` & `vec_audio`, `owned_element_versions` included, unpitched `drum`/`fx` Camelot exemption + `key_confidence ≥ 0.15` for pitched, `DISTINCT ON` chunk dedupe) + Knowledge corpus SQL (`lessons`, `playbooks`, direct `genre_cards`).
  2. **E9 Retrieval Eval (`tests/rag/e9.jsonl`):** Author 20 hand-labeled bass-music briefs with expected assets; verify recall@8 ≥ 0.70 and run `A-05` audio-leg ablation check.
  3. **Jev 1.14 Client (`src/worker/clients/jev.ts`):** Provider-agnostic `JevClient.ask(state, questions[])`, 4 s timeout + 1 retry, `< 24K` token state cap, `JEV_ENABLED=false` outage toggle, `decision_log` logging. Wire all 4 MVP sites: **2-call sequential J1 rerank → top 8 → J2 answerability**, J4 experiment fit (outage → `none`), and J8 tool gate (in `wfdj-worker`'s independent 1 s loop, fail-closed on outage/timeout).
  4. **`make_plan` & Resumption (`src/worker/handlers/make-plan.ts`):** Deterministic guards (drain, live budget cap, `MAKE_MAX_PENDING=3`, `soft.rightsholder_denylist`), `--gear`, `--owned`, `--song`, `--asset`, `--sound-edit` flags, Hybrid RAG + J1→J2 + curator-only override buttons ("Make anyway" / "Run with unranked retrieval?" → resume job), MIDI-aware owned-element compatibility check, SHA-256 experiment assignment, plan JSON + short-lived R2 presigned download/upload URLs, `ensureGpuSession` (cancelling `queued` generation on non-retryable budget/drain refusal).
  5. **End-to-end Workflows A/B/C, Golden Paths & Agent Evals (`pod/tests/golden.py`, `DAW10`):** Run `GP1–GP6` + Workflow B (88-bar Gear 2 + `stems.zip`, refusing non-clear assets) + Workflow C (`--sound-edit` 62–90 s) on a real pod; capture agent-trajectory eval metrics (tool-call validity, turn count, QA pass rate, draft-critic delta).
- **Owner:** Codex (RAG SQL, Jev client, `GP1–GP6`, pod `music_make` loop), Claude (`make_plan` Slack cards, override buttons, presigned URL handoff, watchdog `generation_finalize` sweep).
- **Exit Criteria:** `E9` recall@8 ≥ 0.70; `GP1–GP6` + Workflow A, B, and C pass on a live pod; real `/music make` produces a graded bass-music clip in `#wfdj-gen` with verified `commercial_track`, `qa_report`, audio-critic turn, and `clip_elements`.

---

### Wave 7 — Official Sounds, Publish Gate, Video Prep & Measurement (M6)
**Goal:** Close the Gear 2 ownership loop with Official Sound lifecycle management, non-bypassable Publish Gate, high-impact FFmpeg video packaging with WhisperX kinetic captions, and Display API + Gemini OCR measurement.

- **Entry Gate:** Wave 6 complete + TikTok Display API OAuth (`A-13`) + `GEMINI_OCR_MODEL` configured.
- **Deliverables:**
  1. **Official Sounds lifecycle & Publish Gate (`/sound`, `sound_status_check`, `deliver_generation`):** Full `/sound add|submitted|live|rejected|takedown|retire|list` (refusing any Gear 1 / non-`commercial_clear` source); daily 09:00 CT `sound_status_check` (10-day lag reminder, G2-4 buffer warning `< 3`, alert-only URL HEAD check); hard Publish Gate on Gear 1 clips carrying non-live owned sounds (`publish_gate_status='held'`, curator-only override with typed reason enqueuing `deliver_generation`; Gear 2 `project.rpp`/`stems.zip` always accessible to Bryson).
  2. **Video Prep & Slack Delivery (`wfdj-video-prep`):** Watchdog `generation_finalize` sweep triggers `video_prep`. B-roll R2 presigned upload + LRU selection (`last_used_at`) + clamped `action_ms` drop alignment + subtle crop/mirror/grade variation; safe `drawtext=textfile=<temp>:expansion=none` with pinned font + **WhisperX `libass` kinetic captions**; encodes full 1080p `clip.mp4` (R2) + compact 720p `clip_preview.mp4` (~5–8 MB uploaded to Slack) + signed R2 download links ("Refresh download links" button).
  3. **Post Registration, Reconcile & Strike Governor:** "Mark posted" modal (`approved` generations only) inserting `posts`, `ship_calendar_entries`, `provenance_events`, and scheduling `T+24h`/`T+72h`/`T+7d` `stats_pull` jobs; nightly TikTok Display API (`/v2/video/query/` + `/v2/video/list/`) reconcile asking "Which generation is this?" for untracked posts; "Report mute/removal" button + 2-night missing-video confirmation alert + T+24 h silent-mute anomaly alert (`views ≥ 200` & `0` engagement); Strike Governor (pauses platform delivery at 2 removals/mutes in 90 days) + `soft.rightsholder_denylist`.
  4. **Screenshot OCR & Scoring (`ocr_stats`, `score_posts`):** Gemini Vision JSON extraction with `K`/`M` rounding & 5% non-view downward drift tolerance + "Edit" button; T+72 h saves reminder + Tue/Fri active Official Sound count screenshot reminders; `score_posts` (dual `api_snapshot_id`/`ocr_snapshot_id`, zero-safe `baseline_median`/`vs_baseline_ratio`, cold-start floor `< 15`, Pop Trigger at **72 h & 7 d** + sound-snapshot arrival, Gear 2 sprint card, 60-post kill-or-pivot alert).
- **Owner:** Claude (all M6 flows, FFmpeg, TikTok API, OCR, Slack cards), Bryson (TikTok OAuth, b-roll uploads, live posting test).
- **Exit Criteria:** Held clip withholds files until `/sound live` or logged curator override; `video_prep` delivers preview + signed R2 links with kinetic captions; "Mark posted" → Display API pull → OCR saves → 72 h score & synthetic Pop Trigger card all verified end-to-end; Strike Governor pauses delivery on 2 simulated removals.

---

### Wave 8 — Learning Loop, Backup/DR, Rotation & Prod Sign-Off (M7: `CP9`, `CP12`) — **MVP-BETA**
**Goal:** Close the recursive learning loop with statistically sound experiments/lessons, verify disaster recovery and secret rotation, and sign off every item on `WFDJ-PRD.md` §15.2.

- **Entry Gate:** Wave 7 complete.
- **Deliverables:**
  1. **Outcomes, Experiments & Proof Law (`src/learning/`):** Multi-platform `decision_outcomes` (`slack_grade`, `post_24h/72h/7d` with zero-safe `r_post` & combined reward `R`); `nightly_rollup` stamping `lesson_applications.confidence_applied_at` (no double-counting), updating empirical genre cards (`sample_size ≥ 50`), and evaluating the **6-condition Proof Law** weekly (consistent formula, ≥ 8/arm, ≥ 2 ISO weeks, ≥ 1.25× lift, both-weeks consistency, survivorship/taste non-regression, Holm–Bonferroni Mann–Whitney U `p < 0.10`); reversible soft-rule patching via `rules.previous_payload`; monthly 10% decay + contradiction challenge flow (`monthly_hygiene`).
  2. **Weekly Synthesis, Scoreboard & Dataset Exports:** Sunday 18:00 CT `lesson_synthesis` (Gateway `LESSON_MODEL` + Anthropic fallback, validating `evidence_refs`, `soft`-only `rule_code`, Zod schema & hard ceilings, Approve/Reject/Retire cards in `#wfdj-brain`, Sunday scoreboard with realized exploration share, spend, sound buffer, human hours); `export_dataset` producing checksummed, training-pure JSONL packages in `r2://wfdj-private/datasets/v{semver}/` (never mixing curator/collaborator with crowd).
  3. **Backup/DR, Rotation & Full Alert Drills (`CP9`, `CP12`):**
     - `backup_dump` nightly `pg_dump --format=custom --enable-row-security` over `DATABASE_URL_APP_DIRECT` → `age -r $BACKUP_AGE_PUBLIC_KEY` → `r2://wfdj-private/backups/{date}/` (35 daily / 12 monthly) + **live restore drill into a Neon branch** checking append-only row counts/checksums (`CP12`).
     - Rehearse live rotation of Slack + RunPod keys + `WFDJ_TOKEN_ENC_KEY` dual-key transaction re-encryption with zero lost jobs (`CP9`).
     - Trigger and verify every alert in `WFDJ-PRD.md` §12.1 (including stale heartbeat > 90 s and Neon-down webhook fallback).
  4. **Ops Agent Profiles & Final §15.2 Production Sign-Off:** Configure `bryson` (broader) and `grayson` (`wfdj_readonly`) Claude Code / Codex MCP profiles on `ttt-ci`; execute and record the entire 12-category MVP Acceptance Checklist (`WFDJ-PRD.md` §15.2).
- **Owner:** Claude (learning engine, synthesis, backup/DR, rotation, MCP profiles), Codex (dataset export, statistical proof tests), Bryson (final §15.2 acceptance sign-off & OQ-13 legal consult before first Gear 2 single).
- **Exit Criteria (**MVP-Beta Complete**):** All 12 sections of `WFDJ-PRD.md` §15.2 checked green on production; zero open P0/P1 defects.

---

## 5. Bryson Human Prerequisites (`T1–T11` + M0 Accounts) — Just-in-Time Schedule

Do **not** wait for every account to start Wave 0; provision them just before the wave that needs them:

| Needed Before | Items for Bryson |
| --- | --- |
| **Wave 0.5 (Day 1)** | `T7` Neon Launch project (`worldfamousdj`, 7-day PITR, scale-to-zero off) + 3 roles (`wfdj_app`, `wfdj_music`, `wfdj_readonly`) · `T8` GitHub owner/repo · Cloudflare R2 account + `wfdj-media` & `wfdj-private` buckets + API keys · RunPod account ($60 prepaid, auto-recharge off, scoped key, US DC picked by PRO 6000 stock, 250 GB network volume) · `T10` REAPER license + EULA check · DistroKid account (submit 5 hand-made TikTok/IG-only sound edits!) · Paid Gemini API key · 1Password vault `WorldFamousDJ` + Service Account token. |
| **Wave 2 (Control Plane)** | `T2` Tailscale logins (Bryson/Grayson) · `T3` tailnet name + Tailscale OAuth client · `T4` Slack Team ID, 6 bot channel IDs (`ingest/grades/gen/stats/ops/brain`), `#wfdj-alerts` channel, 2 user IDs (Bryson/Grayson) · `healthchecks.io` monitor wired to `#wfdj-alerts` + email · `age` keypair (`BACKUP_AGE_PUBLIC_KEY` in 1P, private key in offline break-glass kit). |
| **Wave 3 (Capture)** | SoundCloud Artist Pro subscription + API app + `T5` `WFDJ Review` playlist ID + `T6` OAuth redirect URI. |
| **Wave 7 (Publish / Stats)** | `T1` final artist name + TikTok/IG/YT handles · TikTok developer app (`user.info.basic`, `user.info.stats`, `video.list`) · vertical b-roll clips. |
| **Before First Gear 2 Release** | `T9` release entity (personal vs Helium Solutions) · OQ-13 entertainment lawyer review. |

---

## 6. Immediate Next Step (Start Wave 0)

Wave 0 requires **zero external accounts or cloud spend** and can start immediately in `c:\worldfamousdj`:
1. Archive `Main Stage PRD.md` → `docs/archive/`, remove `wfdj-claude-handoff.zip`, update `README.md`, `HANDOFF_CLAUDE.md`, `docs/ADR.md`, `docs/canonical-names.md`.
2. Rewrite `.env.example` & `.gitignore` to v2.1 §18.
3. Update `package.json` + `tsconfig.build.json`, create `pod/pyproject.toml`, `contracts/*.schema.json` + `contracts/fixtures/theory-parity.json`, `docker-compose.dev.yml`, and `.github/workflows/ci.yml`.
4. Immediately follow with Wave 1 (`migrations/0013`–`0018` + `migrations/run-migrations.ts` + SQL role/RLS test suite) running green against local Docker PG16 while Bryson provisions Wave 0.5 accounts in parallel.
