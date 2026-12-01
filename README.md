# World Famous DJ (WFDJ)

AI bass-music brain + Slack-first control plane to go from studio clips to owned Official Sounds and a Texas festival / DFW headline stage.

- **PRD of Record (v2.1):** [`WFDJ-PRD.md`](WFDJ-PRD.md) (supersedes archived [`docs/archive/Main Stage PRD.md`](docs/archive/Main%20Stage%20PRD.md))
- **Master Implementation Plan (8 waves):** [`docs/impl-plan.md`](docs/impl-plan.md)
- **Locked Architecture + Amendments:** [`docs/ADR.md`](docs/ADR.md)
- **Canonical Names & IDs:** [`docs/canonical-names.md`](docs/canonical-names.md)
- **Session Handoff:** [`HANDOFF_CLAUDE.md`](HANDOFF_CLAUDE.md)

Partners: **Bryson** (curator) · **Grayson** (collaborator).

## Architecture (MVP — v2.1)

```text
Slack  /music start|stop|status|make|extend  +  /review  +  /sound  +  /budget  +  /ops
        │
        ▼
  ttt-ci (always-on, separate service UIDs: wfdj-bot, wfdj-worker, wfdj-watchdog)
        ├── Neon Postgres 16 + pgvector (0001-0018, 3 roles + RLS)
        ├── Cloudflare R2 (wfdj-media + wfdj-private, short-lived presigned URLs)
        ├── Neon AI Gateway (Jev 1.14) + Google Gemini (embeddings & OCR)
        └── RunPod RTX PRO 6000 on-demand (3-UID pod: wfdjsvc / reaperd / studio)
              └── vLLM (Qwen3.8-27B FP8+MTP, 262K) + dsh + wfdj-reaper-proxy + REAPER
```

- **Artist identity:** Bass-music act across 4 MVP lanes (`L1` rap × bass house `BassHouse_126`, `L2` rap × dubstep/riddim `Dubstep_140`, `L3` pop × dubstep `Dubstep_140`, `L4` country × tech house `TechHouse_126`).
- **Media store:** **Cloudflare R2** (`wfdj-media`, `wfdj-private`) via `MediaStore` + presigned URLs. Zero standing media keys on RunPod; Slack Free 5 GB cap protected via presigned hydration uploads and compact preview MP4s.
- **Security:** Separate `ttt-ci` service UIDs (`wfdj-bot`, `wfdj-worker`, `wfdj-watchdog`), static `/usr/local/sbin/wfdj-render-env` writing four `0600 root:root` env files (`/etc/wfdj/{bot,worker,watchdog,alert}.env`), 3-UID pod isolation (`wfdjsvc`, `reaperd`, `studio`), zero `:8000` Tailscale grant, no `lua.execute`.
- **Billing guards:** 5 independent layers (watchdog idle/hard-cap/nightly DST boundary, 60 s orphan reconciler, $25/day & $300/mo live accrued caps, root `wfdj-pod-guard` self-termination, $60 prepaid ceiling) + external dead-man alert to `#wfdj-alerts`.
- **Accept ≠ Make:** Rubric accept promotes into `library_assets` and queues text embeddings only. GPU starts strictly via `/music start` or `/music make`.

## Repo layout

| Path | Purpose |
| --- | --- |
| `WFDJ-PRD.md` | Authoritative PRD v2.1 |
| `docs/impl-plan.md` | 8-wave gated implementation plan (`Wave 0`, `Wave 0.5`, `Waves 1–8`) |
| `docs/` | ADR (with Amendments #1–#12), canonical names, agent manual, archived legacy docs |
| `contracts/` | Cross-language JSON Schemas & `DAW7` TS/Python theory parity fixtures |
| `migrations/` | Frozen base `0001`–`0012` + forward `0013`–`0018` + checksummed `run-migrations.ts` |
| `src/` | Control plane (`bot`, `worker`, `watchdog`, `shared`, `rag`, `learning`) → `dist/` |
| `pod/` | On-demand RunPod RTX PRO 6000 studio stack (3-UID supervisord, vendored stripped MCP, templates, JSFX, QA, Python packages) |
| `ops/` | `ttt-ci` host bootstrap, static env renderer, systemd units, Tailscale policy, deploy/rollback |
| `tests/` | Automated unit, stub integration, SQL role/RLS, DST, concurrency, and E9 retrieval tests |
| `docker-compose.dev.yml` | Local `pgvector/pgvector:pg16` + 3 roles (`wfdj_app`, `wfdj_music`, `wfdj_readonly`) |

## Prerequisites

- Node **20+**
- Python **3.11+** (for `pod/`)
- Docker (local `pgvector/pgvector:pg16` dev/CI testing)
- Neon Launch Postgres project (`worldfamousdj`, 7-day PITR)
- Cloudflare R2 account (`wfdj-media` & `wfdj-private` buckets)
- Slack app **WFDJ Bot** (Socket Mode, 6 bot channels + `#wfdj-alerts`)
- Tailscale tailnet + OAuth client for single-use studio keys
- 1Password vault/environment `WorldFamousDJ` (CLI ≥ 2.41)
- RunPod prepaid account (auto-recharge off, scoped API key, RTX PRO 6000 template + 250 GB network volume)

## Quick start (local dev)

```bash
cp .env.example .env
# Fill local dev vars or set WFDJ_STUB=1 for offline stub testing

npm install
npm run typecheck
npm run build
npm test
```

### Local Postgres 16 + pgvector harness

```bash
docker compose -f docker-compose.dev.yml up -d
DATABASE_URL_DIRECT='postgresql://postgres:postgres@127.0.0.1:5432/worldfamousdj' npm run db:migrate
```

### Run control-plane services

```bash
# Development (watch mode)
npm run dev:bot
npm run dev:worker
npm run dev:watchdog

# Production (compiled dist/)
npm run start:bot
npm run start:worker
npm run start:watchdog

# Utilities
npm run db:migrate       # Checksummed 0001-0018 runner (requires DATABASE_URL_DIRECT)
npm run sync:playbooks   # Sync docs/agent-manual into playbooks + enqueue embeddings
npm run job:export       # Fine-tune dataset JSONL export
```

## Delivery cut lines

- **Cut Line 1 — MVP-Alpha (End of Wave 3):** `0001`–`0018` schema, hardened `ttt-ci` (separate UIDs), Cloudflare R2 `MediaStore`, Slack bot/worker/watchdog, SoundCloud capture, 10-field rubric, R2 presigned lossless hydration, and Gemini text search live in production.
- **Cut Line 2 — MVP-Beta (End of Wave 8):** RunPod RTX PRO 6000 lifecycle + 5-layer billing guards, 3-UID bass-music REAPER studio, Hybrid RAG + Jev + Quantitative Audio Critic, `video_prep` with WhisperX kinetic captions, Publish Gate, Display API + OCR measurement, and self-learning experiment/lesson loop passing `WFDJ-PRD.md` §15.2.

## License / ownership

Personal Neon, Cloudflare R2, and GitHub. Commercial releases use only `commercial_clear` tool paths and attested owned elements; research material is tagged `research_only` in `provenance_events` and enforced by DB constraints.
