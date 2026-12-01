> [!NOTE]
> Superseded on conflicts by WFDJ-PRD.md v2.1 and docs/impl-plan.md.

# ttt-ci bootstrap — software, secrets, cache, day-zero gaps

**Purpose:** Spec everything needed to stand up the always-on control plane **as if cutover is today**. Complements [`runpod-ops.md`](runpod-ops.md) (GPU lifecycle) and [`ADR.md`](ADR.md) (locked stack).

**Host:** Hostinger `srv2077148` · Tailscale `ttt-ci` / `ci-runner` · **4 vCPU · ~15 GB RAM**  
**Prerequisite:** All TTT/CI stacks removed (Docker CI Postgres, runners, leftover containers) before WFDJ services go live.

---

## 0. What this doc fills (PRD gaps)

The PRD/ADR lock *what* we build. They under-specify:

| Gap area | Status before this doc |
| --- | --- |
| Exact packages on ttt-ci | Vague (“install Node”) |
| Where each secret lives on disk / in vaults | “1Password + GitHub” only |
| Caching layers (what / where / TTL) | Missing |
| Process manager, users, disk layout | Missing |
| Logging, alerts, backups beyond Neon PITR | Missing |
| Deploy path (git pull → restart) | Missing |
| Embeddings / temp media / Slack file cache | Missing |
| Service accounts (Drive, Slack app scopes) | Partial |
| Firewall / who can SSH | Partial (Tailscale mentioned) |
| Failure modes when keys rotate | Missing |

---

## 1. Cutover order (do in sequence)

1. **Drain & wipe TTT/CI** — stop CI services, remove CI Docker Compose/images/volumes, free RAM/disk.  
2. **OS baseline** — packages in §2; create users in §3.  
3. **Tailscale ACL/grants** — apply [`tailscale-acl.md`](tailscale-acl.md) (`tag:wfdj-control` / `tag:wfdj-studio`; crew≠studio); no public SSH.  
4. **Secrets vault** — 1Password Environment `WorldFamousDJ` (§4); inject to host.  
5. **Neon** — project + PITR + migrations `0001`–`0012`.  
6. **Slack app** — Socket Mode; channels; **full slash set** (`/music`, `/review`, `/goals`, `/work`, `/blocked`, `/checkin`) — [`canonical-names.md`](canonical-names.md).  
7. **Drive SA** — service account JSON on host; share folders.  
8. **Clone repo** → `npm ci` → systemd units (§5).  
9. **Smoke** — bot online, worker polls, `/music status` → OFF.  
10. **RunPod** — API key, template, network volume (see runpod-ops).  
11. **Idle watchdog** — confirm timer + Slack notice in ops channel.

Do **not** start GPU work until steps 1–9 pass.

---

## 2. Software on ttt-ci (inventory)

### Required (MVP)

| Package / tool | Why |
| --- | --- |
| **Node.js 20 LTS** (nodesource or fnm) | Slack bot + worker + scripts |
| **npm** (with Node) | `npm ci` |
| **git** | Deploy from GitHub |
| **postgresql-client** (`psql`) | Migrations / debug Neon |
| **curl**, **jq** | Health checks, RunPod API smoke |
| **tmux** | Claude/Codex remotes survive disconnect |
| **Tailscale** | Already present — keep |
| **Claude Code CLI** | Bryson + Grayson remotes (Activity 2/3) |
| **Codex CLI** (OpenAI) | Same |
| **ca-certificates**, **openssl** | HTTPS to Neon/Slack/RunPod/Drive |

### Required process / OS

| Piece | Choice | Why |
| --- | --- | --- |
| Process manager | **systemd** user/system units | Survive reboot; restart on crash |
| Firewall | **ufw** allow Tailscale only; deny public 22 if possible | Hostinger may need console fallback — document |
| Time sync | **chrony** or systemd-timesyncd | Idle timers + Neon timestamps |
| Log rotation | **journald** defaults + `logrotate` if file logs | Disk hygiene |

### Explicitly **not** on ttt-ci (MVP)

| Skip | Why |
| --- | --- |
| Docker / k8s | Freed by TTT wipe; GPU image lives on RunPod |
| Local Postgres | Neon is SoR |
| Redis / Valkey | Overkill at Slack volume; Neon queue + FS cache (§6) |
| Nginx reverse proxy | Socket Mode Slack = outbound WebSocket; no inbound HTTP needed |
| Qdrant | Not on ttt-ci; not required for Gemini multimodal RAG (Neon pgvector) |
| vLLM / CUDA | RunPod only |
| Desktop DE / browser automation for Grayson | Slack is the UI |

### Optional later

- `fail2ban` if any public SSH remains  
- `promtail` / cheap uptime ping → `#wfdj-ops`  
- `op` CLI (1Password) for secret inject without copying `.env` by hand  

---

## 3. Users, paths, disk layout

### Linux users

| User | Role |
| --- | --- |
| `wfdj` | Runs `wfdj-bot` + `wfdj-worker` + `wfdj-watchdog` (no sudo) |
| `bryson` | SSH/Tailscale; Claude/Codex; deploy; secret inject |
| `grayson` | SSH/Tailscale; Claude/Codex remotes only (no need for RunPod keys day-to-day) |
| `root` | Package install / systemd only |

Group `wfdj` reads `/etc/wfdj/env` (mode `0640`, owner `root:wfdj`).

**Deeper matrix** (pod `studio` user, Neon roles, CLI-Anything rewrite, Claude vs Qwen secrets): [`access-and-cli-profiles.md`](access-and-cli-profiles.md). Phased build: [`impl-plan.md`](impl-plan.md).

### Directory layout (locked convention)

```
/opt/wfdj/app                 # git clone (deploy target)
/etc/wfdj/env                 # secrets file (mode 0640) — NEVER in git
/var/lib/wfdj/media           # LOCAL_MEDIA_ROOT staging before Drive upload
/var/cache/wfdj/slack-files   # downloaded Slack attachments (TTL)
/var/cache/wfdj/http          # rare HTTP cache (TikTok oEmbed etc.)
/var/cache/wfdj/exports       # dataset export scratch before Drive
/var/log/wfdj/                # optional app file logs (else journald only)
/home/bryson/.config/…        # personal agent configs
/home/grayson/.config/…       # personal agent configs
```

**Disk budget (15 GB RAM host — assume modest disk):** keep `/var/cache/wfdj` under **10 GB** with cron TTL; large media lives on **Drive**, not the VPS. Model weights **never** on ttt-ci (RunPod network volume only).

---

## 4. Secrets & credentials map

### Vault (source of truth)

**1Password Environment / vault:** `WorldFamousDJ`

| Secret name | Used by | Notes |
| --- | --- | --- |
| `DATABASE_URL` | bot, worker, migrate | Neon `wfdj_app` pooled + `sslmode=require` |
| `DATABASE_URL_MUSIC` | pod template inject | Neon `wfdj_music` — limited |
| `DATABASE_URL_READONLY` | Grayson MCP | Neon `wfdj_readonly` |
| `NEON_AI_GATEWAY_TOKEN` | bot, worker, Jev | Universal cloud-model gateway — [`neon-ai-gateway.md`](neon-ai-gateway.md) |
| `NEON_AI_GATEWAY_BASE_URL` | bot, worker, Jev | Branch gateway host from Console / `neon env pull` |
| `NEON_API_KEY` (optional) | Claude/Codex MCP | Neon MCP DB ops only — not the AI Gateway token |
| `TAILSCALE_AUTHKEY_CONTROL` | Re-image / join ttt-ci | Reusable; tag `tag:wfdj-control` — [`tailscale-acl.md`](tailscale-acl.md) |
| `TAILSCALE_AUTHKEY_STUDIO` | RunPod start script | Ephemeral; tag `tag:wfdj-studio` only — [`tailscale-acl.md`](tailscale-acl.md) |
| `SLACK_BOT_TOKEN` | bot | `xoxb-…` |
| `SLACK_APP_TOKEN` | bot | `xapp-…` Socket Mode |
| `SLACK_SIGNING_SECRET` | bot | verify requests |
| `RUNPOD_API_KEY` | worker / runpod_client | billing-capable — treat as cash |
| `ANTHROPIC_API_KEY` | Claude remotes + optional API helpers | per-user keys OK in home dirs |
| `OPENAI_API_KEY` | Codex remotes | same |
| `GOOGLE_SERVICE_ACCOUNT_JSON` | Drive uploader | file or base64; see below |
| `HF_TOKEN` (optional) | RunPod template env | gated model pulls |
| `GITHUB_DEPLOY_KEY` or PAT | deploy pull | read-only repo |

**GitHub Actions secrets:** same names if CI deploys; MVP may deploy via SSH `git pull` only.

### On-host placement

| Artifact | Path | Mode |
| --- | --- | --- |
| Aggregated env | `/etc/wfdj/env` | `0640` `root:wfdj` |
| Drive SA JSON | `/etc/wfdj/gdrive-sa.json` | `0640` `root:wfdj` |
| Local override (dev) | `/opt/wfdj/app/.env` | discouraged on prod; prefer `/etc/wfdj/env` |
| Claude/Codex keys | `~bryson/.…` / `~grayson/.…` | user-private; **not** shared with `wfdj` service unless needed |

`GOOGLE_APPLICATION_CREDENTIALS=/etc/wfdj/gdrive-sa.json`

### Never

- Commit `.env`, SA JSON, or RunPod keys  
- Put RunPod API key in Slack messages or agent chat logs  
- Share `wfdj` service env into Grayson’s interactive shell by default (he uses `/music`)  

### Rotation

| Event | Action |
| --- | --- |
| Slack token leak | Revoke in Slack API → update 1P → rewrite `/etc/wfdj/env` → `systemctl restart wfdj-*` |
| Neon password rotate | New connection string → 1P → env → restart |
| RunPod key rotate | New key → stop any live session first → update → restart worker |
| Drive SA rotate | New JSON → replace file → restart worker |

Post rotation notice to `#wfdj-ops`.

---

## 5. systemd services (MVP)

Three units under `/etc/systemd/system/`:

| Unit | Command | Restart |
| --- | --- | --- |
| `wfdj-bot.service` | `node dist/bot.js` (or `npm run start:bot`) | always |
| `wfdj-worker.service` | `node dist/worker.js` | always |
| `wfdj-watchdog.service` | `node dist/watchdog.js` | always |

Shared:

```
User=wfdj
Group=wfdj
WorkingDirectory=/opt/wfdj/app
EnvironmentFile=/etc/wfdj/env
Nice=5
```

**Boot:** `systemctl enable --now wfdj-bot wfdj-worker wfdj-watchdog`

Watchdog owns idle / hard-cap / **required** 02:00 `America/Chicago` force-stop + orphan reconciler (see runpod-ops, gap-audit). Do not rely on Slack being open.

---

## 6. Caching strategy (locked for MVP)

No Redis. Four cache layers only:

| Layer | Where | What | TTL / eviction |
| --- | --- | --- | --- |
| **A. Durable state** | Neon | jobs, sessions, grades, embeddings rows | PITR; not a “cache” |
| **B. Slack file staging** | `/var/cache/wfdj/slack-files` | Attachments after download, before Drive | **7 days** or after successful Drive upload + Neon path written |
| **C. Export scratch** | `/var/cache/wfdj/exports` | Fine-tune package build dirs | Delete after Drive upload OK |
| **D. Model weights** | RunPod **network volume** | HF / vLLM cache for Qwen FP8 | Persist across pod stop; never on ttt-ci |

### Explicit non-caches (MVP)

- Do **not** cache Slack API responses in Redis — call Slack; store needed rows in Neon.  
- Do **not** cache LLM completions for music (each make is a job; store outputs as generations).  
- Embeddings: store in Neon (`embedding_registry`); recompute only on content change.  
- HTTP scrapes (trends later): optional `/var/cache/wfdj/http` with **24h** TTL when Phase 1 trend radar lands.

### Cron (cache hygiene)

```
# example — daily 03:15 America/Chicago
15 3 * * *  find /var/cache/wfdj/slack-files -type f -mtime +7 -delete
15 3 * * *  find /var/cache/wfdj/exports -type f -mtime +2 -delete
```

Also: if free disk &lt; 15%, stop new Slack downloads and alert `#wfdj-ops`.

---

## 7. Network & access

**Canonical ACL:** [`tailscale-acl.md`](tailscale-acl.md) — grants + Tailscale SSH + ufw second layer + pod auth-key join.

| Rule | Detail |
| --- | --- |
| Inbound public | Prefer **none** for app ports; Slack Socket Mode = outbound |
| SSH | **Tailscale only** (prefer Tailscale SSH); disable password auth; Linux users `bryson`/`grayson` |
| Tailscale tags | `tag:wfdj-control` on this host; studio pods `tag:wfdj-studio` |
| Grants | Crew → control SSH; owners → studio break-glass; **control → studio `:8000`**; crew **denied** studio |
| Neon | HTTPS/SQL from ttt-ci (allowlist Neon side if offered) — not via Tailscale |
| RunPod API | HTTPS from ttt-ci with `RUNPOD_API_KEY` |
| Pod → Neon/Drive | Pod uses HTTPS out; Tailscale for inbound from control only |
| Grayson music UX | Slack only — no Tailscale/SSH required for `/music` |

---

## 8. Logging, alerts, backups

### Logs

- **Primary:** systemd journal (`journalctl -u wfdj-bot -f`)  
- **Ops channel:** start/stop GPU, idle kill, migrate failures, disk warnings  
- **Never log:** full tokens, `DATABASE_URL`, raw SA JSON  

### Alerts (MVP = Slack)

| Condition | Channel message |
| --- | --- |
| Bot disconnect &gt; 2 min | `#wfdj-ops` |
| Worker crash loop | `#wfdj-ops` |
| Idle auto-stop / hard-cap | `#wfdj-ops` + DM optional |
| Disk cache &gt; budget | `#wfdj-ops` |
| RunPod start fail | `#wfdj-gen` + `#wfdj-ops` |

### Backups

| Data | Method |
| --- | --- |
| Neon | **PITR** (required) |
| Secrets | 1Password (not disk backups of `/etc/wfdj`) |
| Media | Google Drive is canonical after upload |
| Repo | GitHub |
| `/var/lib/wfdj/media` unsynced | Treat as **at-risk** — worker must upload or mark failed |

---

## 9. Deploy path (MVP)

```
ssh ttt-ci
cd /opt/wfdj/app
sudo -u wfdj git pull --ff-only
sudo -u wfdj npm ci
sudo -u wfdj npm run build
sudo systemctl restart wfdj-bot wfdj-worker wfdj-watchdog
```

Migrations: Bryson runs `./migrations/apply.sh` against Neon **before** restart when schema changes. Record applied version in `#wfdj-ops`.

Later: GitHub Action → SSH deploy. Not required day one.

---

## 10. Slack / Drive / Neon micro-setup checklist

### Slack app (**WFDJ Bot**)

- [ ] Socket Mode on  
- [ ] Scopes: `chat:write`, `commands`, `channels:history`, `files:read`, `files:write`, `reactions:write`, `app_mentions:read`, `users:read` (trim only after smoke)  
- [ ] Slash commands (full set) → Socket Mode (no public Request URL): `/music start|stop|status|make|extend`, `/review add|next|status`, `/goals`, `/work`, `/work add`, `/blocked`, `/checkin`  
- [ ] Channels created + bot invited: ingest, grades, gen, stats, ops, **brain**  
- [ ] User IDs for Bryson/Grayson in env  

### Google Drive

- [ ] Folder tree `WorldFamousDJ/media`, `…/datasets`  
- [ ] Service account created; JSON on host  
- [ ] Folders shared with SA email (Editor)  

### Neon

- [ ] New project (`worldfamousdj`), region TBD with AI Gateway  
- [ ] PITR enabled  
- [ ] Migrations through **`0012_learning_and_work_ledger.sql`**  
- [ ] Roles `wfdj_app` / `wfdj_music` / `wfdj_readonly` + URL split in 1Password + `/etc/wfdj/env`  
- [ ] `TAILSCALE_AUTHKEY_CONTROL` in vault (with STUDIO key)  

### RunPod

- [ ] Billing method on file  
- [ ] API key in vault  
- [ ] Network volume created; template points at it  
- [ ] Smoke: start → health → stop from ttt-ci (before Grayson uses `/music`)  

---

## 11. Build backlog — control-plane micro (new)

IDs use **CP*** so they don’t collide with Scale roadmap **S1–S8** in the PRD.

| ID | Component | Done when |
| --- | --- | --- |
| CP1 | Host wipe + package baseline | TTT gone; Node20 + tools installed; disk free |
| CP2 | Users + `/opt` `/etc` `/var` layout | `wfdj` runs processes; secrets mode 0640 |
| CP3 | 1Password → `/etc/wfdj/env` inject | Bot starts without `.env` in repo |
| CP4 | systemd trio (bot/worker/watchdog) | Survive reboot; auto-restart |
| CP5 | Cache dirs + TTL cron | Slack files don’t fill disk overnight |
| CP6 | Drive SA upload path | Media lands in Drive; Neon stores path |
| CP7 | Deploy runbook script | One command pull/build/restart |
| CP8 | Ops alerting hooks | Failures visible in `#wfdj-ops` |
| CP9 | Secret rotation runbook | Documented + practiced once |
| CP10 | Disk / journal hygiene | logrotate + cache caps |

Together with RunPod **R1–R7** in the PRD, this is the full day-zero technical surface.

---

## 12. Acceptance (bootstrap)

- After reboot, bot + worker + watchdog come up without SSH babysitting.  
- No secrets in git; `wfdj` can read `/etc/wfdj/env`; Grayson can use `/music` without those files.  
- Filling `/var/cache/wfdj` for a week of Slack files does not OOM or fill root (TTL works).  
- Neon PITR + Drive hold durable data; VPS loss ≠ total data loss (re-clone + re-inject secrets).  
- Claude/Codex remotes work for both users in tmux over Tailscale.

---

## 13. Env keys added for bootstrap (see `.env.example`)

```
LOCAL_MEDIA_ROOT=/var/lib/wfdj/media
CACHE_ROOT=/var/cache/wfdj
CACHE_SLACK_FILES_TTL_DAYS=7
CACHE_EXPORTS_TTL_DAYS=2
GOOGLE_APPLICATION_CREDENTIALS=/etc/wfdj/gdrive-sa.json
WFDJ_ENV_FILE=/etc/wfdj/env
LOG_LEVEL=info
TZ=America/Chicago
```
