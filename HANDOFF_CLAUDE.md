# Engineering Session Handoff — World Famous DJ (v2.1)

**Date:** 2026-12-01  
**Repo:** `c:\worldfamousdj`  
**PRD of Record:** [`WFDJ-PRD.md`](WFDJ-PRD.md) v2.1  
**Master Implementation Plan:** [`docs/impl-plan.md`](docs/impl-plan.md) (8-wave gated plan)

Read this file first, then read `WFDJ-PRD.md` v2.1 and `docs/impl-plan.md` before writing code. Do **not** invent production secrets or `T1`–`T11` identifiers.

> **Live infra status & new-computer setup:** see [`docs/SESSION-HANDOFF-2026-12-01.md`](docs/SESSION-HANDOFF-2026-12-01.md) (Neon production migrated `0001`–`0018`, Tailscale `heliumsolutions.io` ACL applied, `ttt-ci` joined as `tag:wfdj-control`).

---

## What this project is

World Famous DJ (WFDJ) is a Slack-first bass-music brain and production pipeline for **Bryson** (curator) and **Grayson** (collaborator): capture tracks → 10-field rubric → library (`in_library`) → R2 presigned lossless hydration → on-demand RunPod RTX PRO 6000 deconstruction & REAPER creation → 9:16 video prep + Publish Gate → TikTok posting & measurement → recursive learning loop.

- **Authoritative precedence:** `WFDJ-PRD.md` v2.1 + `docs/ADR.md` (including Amendments #1–#12) + `docs/impl-plan.md`. Legacy operational docs in `docs/` carry a top banner noting they are superseded on conflicts.
- **Archived legacy PRD:** [`docs/archive/Main Stage PRD.md`](docs/archive/Main%20Stage%20PRD.md) (historical reference only; `wfdj-claude-handoff.zip` removed).

---

## Locked v2.1 Stack

- **Database:** Neon Launch Postgres 18.7 + `pgvector` 0.8.7 (7-day PITR, scale-to-zero off). Frozen base `0001`–`0012` + forward migrations **`0013`–`0018`** applied via checksummed `migrations/run-migrations.ts` (`DATABASE_URL_DIRECT`). Three roles (`wfdj_app`, `wfdj_music`, `wfdj_readonly`) + RLS + append-only triggers on 6 tables.
- **Media Store:** **Cloudflare R2** (`wfdj-media`, `wfdj-private`) via `MediaStore` interface and short-lived presigned URLs (Amendment #1). Eliminates Google Workspace Starter's 30 GB / no-Shared-Drive trap, removes standing media keys from RunPod, and protects Slack Free's 5 GB workspace file cap.
- **Control Plane (`ttt-ci`):** Hostinger `srv2077148` (`tag:wfdj-control`), dedicated after TTT/CI wipe. Three systemd units running under **separate nologin service UIDs** (`wfdj-bot`, `wfdj-worker`, `wfdj-watchdog`, Amendment #7), `wfdj.slice` memory protection, static `/usr/local/sbin/wfdj-render-env` (`0755 root:root`) writing four `0600 root:root` env files (`/etc/wfdj/{bot,worker,watchdog,alert}.env`).
- **Worker Concurrency:** Lane-bounded `wfdj-worker` (2 interactive slots + 1 batch slot + independent 1 s `tool_gate_requests` loop; `WORKER_POLL_MS=2000`, `WORKER_LEASE_TTL_SEC=120`; Amendment #10).
- **GPU Studio (RunPod):** On-demand **RTX PRO 6000 Blackwell Server Edition** (96 GB VRAM, Secure Cloud, REST v2 `https://api.runpod.io/v2`) + 250 GB network volume (`wfdj-qwen-weights`) with persistent `/workspace/cache/{vllm,inductor}`.
- **3-UID Pod Isolation (Amendment #12):**
  - `wfdjsvc`: `wfdj-pod-worker`, `wfdj-reaper-proxy` (holds `DATABASE_URL_MUSIC` only; media via presigned URLs)
  - `reaperd`: `Xvfb`, headless `reaper`, vendored stripped MCP bridge (zero credentials; isolated from `studio`)
  - `studio`: `vllm` (`Qwen/Qwen3.8-27B-FP8` on `127.0.0.1:8000`, 262K ctx + MTP), `dsh` (all native bash/fs tools disabled), `wfdj-audio-qa`, subprocess-isolated analysis CLIs
- **Bass-Music DAW Surface:** 4 MVP lanes (`L1`–`L4`), 4 templates (`BassHouse_126`, `Dubstep_140` with Kick+Clap_Snare sidechain, `TechHouse_126`, `OpenFormat_Mashup`) + clipper/limiter `Master_Finalize`, vendored stripped REAPER MCP (F-016 CI-verified, zero `lua.execute`), dual TS/Python `wfdj-theory-check`, `wfdj-audio-qa` + quantitative audio-critic revision turn.
- **AI Decision & Retrieval:** Hybrid RAG in Neon (`vec_text` + `vec_audio` split subqueries + `search_tsv_simple` FTS, `gemini-embedding-2` @ 1536) + **Jev 1.14** via Neon AI Gateway (sequential J1 rerank → J2 answerability, J4 experiment fit, J8 tool gate). Music Qwen is **never** routed through Gateway; zero `:8000` Tailscale grant.
- **MVP CI (Amendment #11):** `.github/workflows/ci.yml` runs Node 20 typecheck/build/tests, Postgres 16 + `pgvector` `0001`–`0018` + role/RLS tests, Python `pytest`/`ruff`, `DAW7` parity, and F-016 banned-tool audit.

---

## 8-Wave Execution Plan (`docs/impl-plan.md`)

| Wave | Focus | Milestone / Cut Line |
| --- | --- | --- |
| **Wave 0** | Repo hygiene, monorepo configs, `contracts/`, local PG16 harness, MVP CI | Foundation |
| **Wave 0.5** | De-risking spikes (`A-01`–`A-22`) + Week-1 hand-made Official Sounds | M0 |
| **Wave 1** | Migrations `0001`–`0018`, checksummed runner, roles/RLS/append-only tests | M1 |
| **Wave 2** | Hardened `ttt-ci`, Cloudflare R2 `MediaStore`, Slack bot/AuthZ, lane-bounded worker & watchdog | M2 |
| **Wave 3** | SoundCloud capture, 10-field rubric, R2 presigned hydration, Gemini text RAG | M3 — **Cut Line 1: MVP-Alpha** |
| **Wave 4** | RunPod REST v2 lifecycle + 5-layer billing guards (parallel with Wave 5) | M4a |
| **Wave 5** | Lean pod image, 3-UID studio, Deconstruct, vendored REAPER proxy, bass templates, QA/Critic, Manual `00`–`09` | M4b |
| **Wave 6** | Hybrid RAG, Jev gates, `make_plan`, `GP1`–`GP6` & Workflows A/B/C | M5 |
| **Wave 7** | Official Sounds, Publish Gate, `video_prep` (WhisperX captions), Display API + OCR measurement | M6 |
| **Wave 8** | Learning loop (Proof Law, synthesis, exports), Backup/DR, secret rotation, §15.2 sign-off | M7 — **Cut Line 2: MVP-Beta** |

---

## Ownership Split

| Owner | Primary Responsibility |
| --- | --- |
| **Bryson (Ops / Curator)** | `T1`–`T11` real IDs, SaaS accounts, 1Password secrets, RunPod prepaid setup, REAPER license, hand-made Week-1 Official Sounds, A-01/A-02 live tests, ear sign-off (A-18), legal review (OQ-13). |
| **Claude (Control, Data Ops & Flywheel)** | Wave 0 housekeeping/CI, `ttt-ci` bootstrap/systemd/Tailscale, Cloudflare R2 `MediaStore`, Slack Bot + AuthZ + Modals, lane-bounded Worker + Watchdog, RunPod v2 lifecycle + 5-layer billing guards, Packaging (`video_prep`, Publish Gate, Display API, OCR), Learning Loop, Backup/DR. |
| **Codex (Schema, RAG/Jev & Bass-Music Studio)** | Forward migrations `0013`–`0018` + checksummed runner, shared `contracts/`, Hybrid RAG + Jev client + E9 eval, Pod Dockerfile + 3-UID supervisord + `/workspace` cache, Deconstruct pipeline, `SP-REAPER` vendored MCP + `wfdj-reaper-proxy` + `wfdj-reaper` CLI, 4 bass templates + JSFX + `Master_Finalize`, dual TS/Py `wfdj-theory-check`, `wfdj-audio-qa` + audio critic, Agent Manual `00`–`09`, `GP1`–`GP6`. |

---

## Non-Negotiable Invariants

1. **Accept ≠ Make (B5):** Rubric accept writes `library_assets` and text `embed_entity` jobs only. It **never** enqueues GPU work or touches `gpu_sessions`.
2. **No Postgres TX across external HTTP:** Split TX1 → HTTP → TX2 (e.g., Gemini embeddings, RunPod calls, R2 transfers).
3. **No `lua.execute` / arbitrary shell or path tools (F-015/F-016):** Stripped from vendored MCP and enforced in CI.
4. **Never invent `T1`–`T11` or production secrets:** Use `.env.example` placeholders and strict Zod/Pydantic validation; support `WFDJ_STUB=1` for offline tests.
5. **Grayson UX & AuthZ:** Slack slash commands only for GPU; no RunPod UI, no studio SSH, no curator-only overrides, no access to `/etc/wfdj/*.env`.
6. **5-Layer Billing Safety:** Never rely on a single layer to stop GPU billing; every stop is a verified RunPod `terminate`.
