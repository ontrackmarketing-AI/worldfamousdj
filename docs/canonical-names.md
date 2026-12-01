# Canonical names — World Famous DJ

**Purpose:** Every name, alias, domain, user, path, and ID that must be locked to build.  
**Rule:** Prefer locking when product intent is clear. **BLOCKER TBD** = Bryson only.  
**Companions:** [`gap-audit-final.md`](gap-audit-final.md) · [`ADR.md`](ADR.md)

**Migration ceiling (locked):** `0012_learning_and_work_ledger.sql` (apply `0001`→`0012`). Roles SQL may land as `0013` or ops runbook — not a rename of ceiling.

---

## 1. Locked already (cite doc)

| Name | Value | Cited |
| --- | --- | --- |
| Product / vault | `WorldFamousDJ` | ADR, bootstrap |
| Control host (Hostinger) | `srv2077148` | bootstrap |
| Tailscale / MagicDNS control | `ttt-ci` (alias `ci-runner`) | ADR, tailscale-acl |
| Music pod hostname | `wfdj-music` | tailscale-acl, `.env.example` |
| Tailscale tags | `tag:wfdj-control`, `tag:wfdj-studio`, optional `tag:wfdj-peer` | ADR, tailscale-acl |
| Tailscale groups | `group:wfdj-owners`, `group:wfdj-crew` | tailscale-acl |
| Linux users (control) | `wfdj`, `bryson`, `grayson`, `root` | access-and-cli-profiles |
| Linux groups | `wfdj`, `wfdj-deploy`, `wfdj-media` | access-and-cli-profiles |
| Pod OS user | `studio` (optional harden: `vllm`) | ADR, access |
| systemd units | `wfdj-bot`, `wfdj-worker`, `wfdj-watchdog` | ADR, bootstrap |
| Disk paths | `/opt/wfdj/app`, `/etc/wfdj/env`, `/etc/wfdj/gdrive-sa.json`, `/var/lib/wfdj/media`, `/var/cache/wfdj/{slack-files,exports,http}`, `/var/log/wfdj` | bootstrap |
| Pod dirs | `/studio/{projects,renders,manuals}`, `/opt/studio/bin` | access |
| Drive root | `WorldFamousDJ/media`, `WorldFamousDJ/datasets/v…` | ADR |
| Neon DB roles (intent) | `wfdj_app`, `wfdj_music`, `wfdj_readonly` | ADR, access |
| Slack channels (product names) | `#wfdj-ingest`, `#wfdj-grades`, `#wfdj-gen`, `#wfdj-stats`, `#wfdj-ops` | slack-ops |
| SoundCloud playlist | `WFDJ Review` | ADR, progression |
| GPU SKU | RunPod **RTX PRO 6000** | ADR |
| Music model | Qwen3.8-27B official FP8 + MTP, ≥256K | ADR |
| Inference | vLLM on pod; `max_model_len ≥ 262144` | ADR |
| Agent harness | DeepSeek Harness (`dsh`) | ADR |
| Embeddings | `gemini-embedding-2` @ **1536**; seed code `gemini-embedding-2-1536` | rag-embeddings, `0011` |
| Decision model | Jev 1.14 via Neon AI Gateway | ADR |
| Idle / warn / hard cap | 20 min / 5 min / 4 h | ADR |
| TZ | `America/Chicago` | `.env.example` |
| Partners | Bryson (curator), Grayson (collaborator) | PRD |
| Cache | No Redis; FS TTL under `/var/cache/wfdj` | ADR |
| Auth product | None (Tailscale + Slack only) | ADR |

---

## 2. Proposed lock (intent clear — invent consistent names)

| Domain | Proposed lock | Notes |
| --- | --- | --- |
| Slack app display name | **WFDJ Bot** | Socket Mode app |
| Slack app short name | `wfdj-bot` | Internal |
| Brain / lessons channel | **`#wfdj-brain`** | Weekly lessons, lesson approve, Jev degraded notices |
| Neon project name | **`worldfamousdj`** | Console name |
| Neon primary branch | **`main`** | |
| Neon roles connection env | `DATABASE_URL` → `wfdj_app`; `DATABASE_URL_MUSIC` → `wfdj_music`; `DATABASE_URL_READONLY` → `wfdj_readonly` | Split URLs |
| Qwen URL (pod) | `QWEN_BASE_URL_POD=http://127.0.0.1:8000/v1` | dsh → vLLM |
| Qwen URL (control) | `QWEN_BASE_URL_CONTROL=http://wfdj-music:8000/v1` | health_gate / worker only when ON |
| Deprecated single key | Do not use bare `QWEN_BASE_URL` in new code | Migrate call sites |
| Tailscale auth keys (1P titles) | `TAILSCALE_AUTHKEY_CONTROL`, `TAILSCALE_AUTHKEY_STUDIO` | Already in tailscale-acl |
| RunPod network volume name | **`wfdj-qwen-weights`** | |
| RunPod template name | **`wfdj-pro6000-qwen-dsh`** | |
| Worker id default | `WORKER_ID=ttt-ci-1` | `.env.example` |
| Stock retry | `RUNPOD_STOCK_RETRY_MAX=3` | gap-audit S1 |
| Health timeout | `RUNPOD_HEALTH_TIMEOUT_SEC=300` | B3 |
| Job lease TTL | `WORKER_LEASE_TTL_SEC=900` | S2 |
| Overnight force-stop | **Required** cron **02:00** `America/Chicago` | Was “optional” |
| `music_agent_proxy` | Logical name only — **not** a 4th systemd unit | Worker HTTP to control Qwen URL |
| dsh profile name | **WFDJ Music** | access §6.1 |
| REAPER wrapper | `wfdj-reaper` | access R1 |
| GitHub repo (this) | `worldfamousdj` (folder match) | Org ownership TBD |
| SC OAuth callback (dev) | `https://localhost/oauth/soundcloud/callback` | Prod host TBD with Bryson |
| Embeddings env → seed | `GOOGLE_EMBEDDING_MODEL=gemini-embedding-2` resolves to DB code `gemini-embedding-2-1536` | |
| 1Password Environment | `WorldFamousDJ` (already) | Item titles below |

### Proposed 1Password item titles

| Item title | Contents |
| --- | --- |
| `Neon DATABASE_URL (wfdj_app)` | App pooled URL |
| `Neon DATABASE_URL_MUSIC` | Pod role |
| `Neon DATABASE_URL_READONLY` | Grayson MCP |
| `Neon AI Gateway` | token + base URL |
| `Neon API key (MCP)` | optional |
| `Slack WFDJ Bot` | bot/app/signing + team id |
| `RunPod API` | API key |
| `RunPod template + volume ids` | template id, volume id |
| `Tailscale AUTHKEY_CONTROL` | reusable control tag |
| `Tailscale AUTHKEY_STUDIO` | ephemeral studio |
| `Google Drive SA` | JSON |
| `Gemini / Vertex embeddings` | key or SA |
| `SoundCloud Artist Pro OAuth` | client id/secret + refresh |
| `REAPER license` | key / seat note |
| `HF_TOKEN` | optional gated pulls |
| `GitHub deploy key` | read-only |
| `ANTHROPIC (Bryson)` / `(Grayson)` | personal |
| `OPENAI Codex (Bryson)` / `(Grayson)` | personal |

### Slash commands — full register list

| Command | Purpose |
| --- | --- |
| `/music start` | Boot GPU |
| `/music stop` | Stop GPU billing |
| `/music status` | ON/OFF + idle |
| `/music make [brief]` | Generate (only GPU trigger besides start) |
| `/music extend` | Snooze idle |
| `/review add` | Add URL → playlist + rubric |
| `/review next` | Next pending review |
| `/review status` | Library / pipeline counts |
| `/goals` | Active goals |
| `/work` | Open work items |
| `/work add` | New work item |
| `/blocked` | Mark blocked |
| `/checkin` | Sunday check-in |

Optional aliases (same handlers): `/wfdj start`, `/studio on` → `/music start`.

### Channel env keys

| Env | Channel |
| --- | --- |
| `SLACK_CHANNEL_INGEST` | `#wfdj-ingest` |
| `SLACK_CHANNEL_GRADES` | `#wfdj-grades` |
| `SLACK_CHANNEL_GEN` | `#wfdj-gen` |
| `SLACK_CHANNEL_STATS` | `#wfdj-stats` |
| `SLACK_CHANNEL_OPS` | `#wfdj-ops` |
| `SLACK_CHANNEL_BRAIN` | `#wfdj-brain` |

---

## 3. `actor_type` — canonical enum + map

**Canonical DB enum** (`migrations/0001`):

```
curator | collaborator | crowd | system | agent
```

Do **not** expand the enum for process names. Use `actor_id` (text) for which process/user.

| Who / what | `actor_type` | `actor_id` (convention) |
| --- | --- | --- |
| Bryson Slack grade / accept | `curator` | Slack user id `U…` |
| Grayson Slack grade / add | `collaborator` | Slack user id `U…` |
| Future public judges | `crowd` | judge id (deferred) |
| `wfdj-bot` / `wfdj-worker` / `wfdj-watchdog` | `system` | `wfdj-bot` / `wfdj-worker` / `wfdj-watchdog` |
| Qwen inside dsh | `agent` | `qwen_dsh` |
| Claude Code (any human) | `agent` | `claude:{linux_user}` |
| Codex | `agent` | `codex:{linux_user}` |
| Jev (via Gateway) | `agent` | `jev` |

**Training extracts:** only `curator` + `collaborator` (never `crowd`, never mix).  
**Supersedes:** access-and-cli-profiles line that listed `{human, slack_user, wfdj_worker, …}` as `actor_type` values — those become `actor_id` labels under `system`/`agent`.

Slack map env: `SLACK_USER_BRYSON` → curator · `SLACK_USER_GRAYSON` → collaborator.

---

## 4. BLOCKER TBD (Bryson)

| # | Item | Why blocked |
| --- | --- | --- |
| T1 | **Artist name** + TikTok / IG / YT / Mixcloud / SoundCloud handles | Brand + SC Pro identity |
| T2 | Real **Tailscale login emails** for owners/crew | ACL groups |
| T3 | Tailnet **FQDN / org name** if not default MagicDNS | Docs/runbooks |
| T4 | **Slack Team ID** + Channel IDs + User IDs (Bryson/Grayson) | Env |
| T5 | SoundCloud **playlist ID** for `WFDJ Review` | Poller |
| T6 | SoundCloud **OAuth callback** production URL / host | App settings |
| T7 | **Neon region** choice (+ confirm AI Gateway available) | Latency/credits |
| T8 | **GitHub org** ownership: personal vs On Track | Deploy/secrets |
| T9 | **Helium Solutions vs personal** billing/legal for commercial releases | commercial_track path |
| T10 | **REAPER license** purchase/seat for cloud image | Pod image |
| T11 | Confirm **overnight 02:00** force-stop OK (locked required; Bryson may move hour) | Watchdog cron |

Until T1–T11 are filled, agents use placeholder env in `.env.example` only — never fake production IDs in committed config.

---

## 5. Quick reference — hosts & tags

```
ttt-ci          tag:wfdj-control    users: wfdj, bryson, grayson
wfdj-music      tag:wfdj-studio     user:  studio
bryson device   group:wfdj-owners
grayson device  group:wfdj-crew
```

**Accept ≠ make:** rubric accept promotes `library_assets` only. GPU starts only via `/music start` or `/music make`.
