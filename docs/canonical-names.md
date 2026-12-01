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

---

## 6. v2.1 Additions & Resolved ID Namespaces (2026-12-01)

Authoritative source: [`WFDJ-PRD.md`](../WFDJ-PRD.md) §§2.3–2.4, §18, and §19. Where §§1–5 above conflict with v2.1 (e.g., `QWEN_BASE_URL_CONTROL`, single `wfdj` UID, Google Drive as primary, `WORKER_LEASE_TTL_SEC=900`, migration ceiling `0012`), the v2.1 entries below win.

### 6.1 v2.1 Canonical Names (`WFDJ-PRD.md` §2.4)

| Name | What |
| --- | --- |
| `wfdj-pod-worker`, `wfdj-reaper-proxy`, `wfdj-theory-check`, `wfdj-audio-qa`, `wfdj-pod-guard` | Pod processes and tools. `wfdj-pod-worker` is also an `actor_id` (`actor_type='system'`). |
| `wfdj-video-prep` | Job handler inside `wfdj-worker` and `actor_id` (`actor_type='system'`). Not a 4th systemd unit. |
| `wfdjsvc`, `reaperd`, `studio` | 3-UID pod model: `wfdjsvc` holds `DATABASE_URL_MUSIC`; `reaperd` runs Xvfb + REAPER + vendored bridge; `studio` runs vLLM/dsh/analysis with zero credentials. |
| `wfdj-bot`, `wfdj-worker`, `wfdj-watchdog` | Separate `ttt-ci` nologin service UIDs (Amendment #7; supersedes single `wfdj` UID). |
| `/usr/local/sbin/wfdj-render-env` | Root-owned (`0755 root:root`) static secret-rendering script installed outside `/opt/wfdj/releases`. |
| `/etc/wfdj/{bot,worker,watchdog,alert}.env` | Four per-service `0600 root:root` env files. `/etc/wfdj/env` is a comment-only marker file. |
| `/var/cache/wfdj/video` | FFmpeg scratch directory on `ttt-ci`. |
| `/studio/{templates,samples,references,scratch}`, `/opt/studio/lua`, `/workspace/cache` | Pod directories added to `/studio/{projects,renders,manuals}` plus persistent vLLM/Inductor compile caches. |
| `wfdj-media`, `wfdj-private` (`r2://`) | Primary Cloudflare R2 buckets (`MEDIA_STORE_DRIVER=r2`, Amendment #1). |
| `#wfdj-alerts` | External dead-man alert channel (healthchecks.io Slack integration; no bot env var). |
| Slash commands `/sound`, `/pop`, `/budget`, `/ops` | Added to the §2 slash command register (`WFDJ-PRD.md` §3.3). |
| Job types `gpu_start`, `hydrate_track`, `deliver_generation` | Added to the 21-type `jobs_job_type_chk` in `0014` (`WFDJ-PRD.md` §5.4, §10.3). |
| Templates `BassHouse_126.rpp`, `Dubstep_140.rpp`, `TechHouse_126.rpp`, `OpenFormat_Mashup.rpp`, `Master_Finalize.rpp` | Canonical bass-music REAPER templates (`WFDJ-PRD.md` §8.5, §8.7). |
| Env names (v2.1 locks) | Canonical: `NEON_AI_GATEWAY_TOKEN` (not `_KEY`), `GEMINI_API_KEY` (not `GOOGLE_GENAI_API_KEY`), `WORKER_POLL_MS=2000`, `WORKER_LEASE_TTL_SEC=120`, `RUNPOD_PROVISION_TIMEOUT_SEC=420`. Retired: `QWEN_BASE_URL_CONTROL`, `QWEN_BASE_URL`, `DSH_REAPER_PLUGIN`, `JEV_TOOL_GATE`, `WFDJ_ENV_FILE`, `GDRIVE_ROOT`, `GDRIVE_POD_SA_JSON`, `PORT`, `WORKER_ONCE`. |
| Migrations `0001`–`0018` | Frozen base `0001`–`0012` + forward migrations `0013`–`0018` via `migrations/run-migrations.ts`. |
| Pod prefix `wfdj-studio-` & tag `wfdj=studio` | RunPod pod naming/tagging contract for the orphan reconciler (`wfdj-seed-` ignored). |

### 6.2 Resolved ID Namespaces (`WFDJ-PRD.md` §2.3)

| Prefix | Meaning | Source | Resolution |
| --- | --- | --- | --- |
| `B1–B14` | Gap-audit P0 blockers | `gap-audit-final.md` | unchanged |
| `GS1–GS11` | Gap-audit silent failures | `gap-audit-final.md` | was `S1–S11` |
| `SC1–SC11` | Scale roadmap items | `WFDJ-PRD.md` §15.3 | was `S1–S11` |
| `T1–T11` | Bryson operational locks | `canonical-names.md` §4 | unchanged |
| `TS1–TS8` | Tailscale acceptance tests | `tailscale-acl.md` | was `T1–T8` |
| `CP1–CP12` | Control-plane bootstrap | `ttt-ci-bootstrap.md` | `CP11–CP12` added |
| `P1–P10` | Progression pipeline | `progression-pipeline.md` | unchanged |
| `RP1–RP9` | RunPod studio automation | `runpod-ops.md` | was `R1–R7`; `RP8–RP9` added |
| `WR1–WR8` | CLI wrapper rewrite rules | `access-and-cli-profiles.md` | was `R1–R8` |
| `DAW1–DAW10` | Agent DAW backlog | `agent-daw-manual.md` | was `A1–A10` |
| `AC1–AC10` | Access acceptance tests | `access-and-cli-profiles.md` | was `A1–A10` |
| `E1–E9`, `L1–L10` | RAG and learning backlogs | topic docs | unchanged |
| `J1–J21`, `C1–C5` | Jev and CDM placements | `jev-decisions.md` | unchanged |
| `M0–M7` | MVP milestones | `WFDJ-PRD.md` §15.1 | defined in v2.1 |
| `GP1–GP6` | Golden paths | `WFDJ-PRD.md` §8.10 | `GP5–GP6` added |
| `A-nn` | Assumptions & validation tests | `WFDJ-PRD.md` §17 | new |
| `OQ-nn` | Open questions | `docs/prd-audit/09-open-questions.md` | new |
| `F-nnn` | Audit findings | `docs/prd-audit/08-fable-audit.md` | new |

