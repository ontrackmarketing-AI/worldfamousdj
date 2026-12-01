# World Famous DJ

AI music brain + Slack-first ops to go from studio clips to owned sounds and a Texas stage. Vision and flywheel: [`Main Stage PRD.md`](Main%20Stage%20PRD.md). **Locked architecture:** [`docs/ADR.md`](docs/ADR.md).

**Start here / Claude handoff:** [`HANDOFF_CLAUDE.md`](HANDOFF_CLAUDE.md) · pack [`wfdj-claude-handoff.zip`](wfdj-claude-handoff.zip).

**Required reading before implement:** [`docs/gap-audit-final.md`](docs/gap-audit-final.md) · [`docs/canonical-names.md`](docs/canonical-names.md) · [`docs/impl-plan.md`](docs/impl-plan.md) (Phase −1 / 0.5 first).

Partners: **Bryson** (curator) · **Grayson** (collaborator).

## Architecture (MVP)

```
Slack  /music start|stop|make  + ingest/grades
        │
        v
  ttt-ci (always-on) ── bot + queue + idle_watchdog
        │               └── Claude Code + Codex remotes
        ├── Neon (+ pgvector)
        ├── Google Drive
        └── RunPod PRO 6000 on-demand ── Qwen3.8-27B FP8+MTP ≥256K
```

- **Music:** Qwen3.8-27B **FP8 + MTP**, 256K, on **PRO 6000**; Grayson uses `/music …` only.  
- **Idle:** 20 min no activity → auto-stop GPU (no overnight billing).  
- **Ops/ranking:** Claude + Codex on ttt-ci.  
- **ttt-ci:** TTT/CI removed → dedicated control plane.

More: [`docs/gap-audit-final.md`](docs/gap-audit-final.md) · [`docs/canonical-names.md`](docs/canonical-names.md) · [`docs/impl-plan.md`](docs/impl-plan.md) · [`docs/tailscale-acl.md`](docs/tailscale-acl.md) · [`docs/access-and-cli-profiles.md`](docs/access-and-cli-profiles.md) · [`docs/neon-ai-gateway.md`](docs/neon-ai-gateway.md) · [`docs/ADR.md`](docs/ADR.md).

## Repo layout

| Path | Purpose |
| --- | --- |
| `Main Stage PRD.md` | Product vision + MVP/Scale plan (aligned to ADR) |
| `docs/` | ADR, bootstrap, RunPod ops, Slack ops, schema/RAG |
| `migrations/` | Phase 0 Neon SQL (plain `psql`) |
| `src/slack/` | Bot + rubric stubs |
| `src/rag/` | `retrieve()` hybrid RRF stub |
| `src/workers/` | Neon queue worker stub |
| `src/jobs/` | Dataset export stub |
| `.env.example` | Env template (no secrets) |

## Prerequisites

- Node **20+**
- `psql` client ([Neon](https://neon.tech) connection string)
- Slack workspace admin (create app)
- Tailscale on **ttt-ci** (and optional `bryson-pc`)
- Google Drive folder `WorldFamousDJ/` + service account
- 1Password vault `WorldFamousDJ` for secrets

Day-zero host setup (packages, secrets paths, cache, systemd): [`docs/ttt-ci-bootstrap.md`](docs/ttt-ci-bootstrap.md).

## Quick start (local dev)

```bash
cp .env.example .env
# fill DATABASE_URL, Slack tokens, channel/user ids from 1Password

npm install
npm run typecheck
```

Prod on ttt-ci: inject secrets to `/etc/wfdj/env` (do not rely on repo `.env`).

### Apply Phase 0 schema (Neon)

1. Create a **new Neon project** (personal), enable PITR.  
2. Put the connection string in `.env` as `DATABASE_URL`.  
3. Enable extensions are created by migration `0001` (`vector`, `pgcrypto`, `pg_trgm`).  
4. Apply:

```powershell
$env:DATABASE_URL = 'postgresql://…'
.\migrations\apply.ps1
```

```bash
export DATABASE_URL='postgresql://…'
chmod +x migrations/apply.sh && ./migrations/apply.sh
```

Or: `npm run db:migrate` (Windows PowerShell script).

### Run stubs

```bash
npm run dev:bot      # needs SLACK_* — otherwise logs stub mode
npm run dev:worker   # needs DATABASE_URL; polls jobs table
npm run job:export 0.1.0
```

## MVP loop (what “done” means)

1. Track on **WFDJ Review** or Slack `/review add`  
2. Rubric → why + drops/sounds + mix notes → **`library_assets`**  
3. Song state `in_library` (no GPU yet)  
4. Later `/music make` reads library → RunPod → candidate  
5. TikTok: **manual tap**; stats to Slack

## Manual steps for Bryson

- [ ] Wipe TTT/CI from ttt-ci; install baseline packages (bootstrap §2)  
- [ ] Create users `wfdj` / `bryson` / `grayson`; disk layout `/opt|/etc|/var/.../wfdj`  
- [ ] 1Password vault `WorldFamousDJ` → `/etc/wfdj/env` + Drive SA JSON  
- [ ] Create Neon project + PITR; run migrations through **`0012`**  
- [ ] Slack app **WFDJ Bot** (Socket Mode) + full slash set + channel/user IDs (incl. `#wfdj-brain`)  
- [ ] Drive folders + share with service account  
- [ ] systemd: `wfdj-bot` / `wfdj-worker` / `wfdj-watchdog`  
- [ ] Cache TTL cron under `/var/cache/wfdj`  
- [ ] RunPod API key + PRO 6000 template + network volume  
- [ ] Smoke: reboot → services up; `/music status` → OFF  
- [ ] Lock artist name / handles (still open in PRD)  
- [ ] Do **not** commit secrets, SA JSON, or media/models  

## Toolchain note

Phase 0 uses **plain SQL migrations** + Node/TypeScript stubs (`pg`, Slack Bolt). No Prisma/Drizzle yet — add later if desired; schema in `migrations/` remains source of truth until then.

## License / ownership

Personal Neon + GitHub. Commercial releases only from commercial-clear tool paths; research models tagged in `provenance_events`.
