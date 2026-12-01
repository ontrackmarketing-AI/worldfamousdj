> [!NOTE]
> Superseded on conflicts by WFDJ-PRD.md v2.1 and docs/impl-plan.md.

# Gap audit final — World Famous DJ

**Date:** 2026-11-29  
**Audience:** Claude (control + identity) · Codex (music + data) · Bryson (ops locks)  
**Sources merged:** Identity `5c147512` · Control `5ef7b48b` · Music DAW `e5159fd9` · Data RAG `aa21c117`  
**Companions:** [`canonical-names.md`](canonical-names.md) · [`ADR.md`](ADR.md) · [`impl-plan.md`](impl-plan.md)

---

## Executive verdict

**Can we fully build from the PRD today? NO.**

| Severity | Count (deduped) | Meaning |
| --- | --- | --- |
| **P0 blockers** | **14** | Must fix in docs/PRD *or* land as Phase −1 / 0.5 specs before coding happy path |
| **P1 silent failures** | **11** | Runtime will bill, hang, or corrupt learning if unhandled |
| **P2 contradictions** | **8** | Doc conflicts — several fixed in this pass; remainder locked below |
| **Human TBD** | **11** | Bryson-only values — listed in [`canonical-names.md`](canonical-names.md) |

Do **not** start Phase 1+ implementation until Phase −1 closes P0s and Bryson fills BLOCKER TBD rows in canonical-names.

---

## P0 blockers (must close before build)

Merged + deduped. Each item is build-blocking without a locked remediation.

| ID | Blocker | Area | Remediation (locked) |
| --- | --- | --- | --- |
| **B1** | No **single-active GPU** lock → dual pods / orphan billing | Control | One Neon row `gpu_sessions.status='on'` max; `runpod_client.start` refuses if ON or STARTING; terminate orphans by pod_id mismatch |
| **B2** | No **orphan reconciler** if ttt-ci dies mid-session | Control | Watchdog on boot + every 60s: list RunPod pods tagged WFDJ; stop any without live `gpu_sessions` ON; Slack `#wfdj-ops` |
| **B3** | `health_gate` has **no timeout** | Control | `RUNPOD_HEALTH_TIMEOUT_SEC=300`; fail start → mark session failed → stop pod → Slack retry |
| **B4** | **Idle vs in-flight** race (idle stop kills active make) | Control | Idle timer pauses while any `jobs` row `claimed\|running` for music; only count idle when queue empty |
| **B5** | **accept ≠ make** still contradicted in some docs | Control / Identity | Accept → library only; **never** enqueue GPU. Fixed in slack-ops / runpod-ops this pass; tests must assert |
| **B6** | **`/music make` I/O contract** undefined | Music | Lock: input = brief + optional song/asset ids; output = Drive path + Slack `#wfdj-gen` + `generations` row; see §Make I/O below |
| **B7** | **REAPER** license / headless / null-audio missing | Music | Bryson: license key in 1P; image uses headless + null/dummy audio driver; documented in pod template § |
| **B8** | **`commercial_track='unknown'` forever** → release risk | Music / Data | Make jobs **must** set `research_only` or `commercial_clear` before render egress; default deny release path |
| **B9** | Neon **roles** (`wfdj_app` / `wfdj_music` / `wfdj_readonly`) not in migrations | Data | Ship `migrations/0013_neon_roles.sql` *or* ops SQL runbook in Phase 0.5 — roles are required before pod DB URL |
| **B10** | **`actor_type` triple conflict** (enum vs Slack map vs access-doc process ids) | Identity / Data | Canonical = migration enum; process map in [`canonical-names.md`](canonical-names.md); fix access-doc logging line |
| **B11** | Migration **ceiling** inconsistent (`0009` / `0010` / `0012`) | Identity | **Ceiling = `0012`** everywhere (README, bootstrap, PRD acceptance) |
| **B12** | Dual **`QWEN_BASE_URL`** (pod loopback vs control Tailscale) unspecified | Identity / Control | Split: `QWEN_BASE_URL_POD` + `QWEN_BASE_URL_CONTROL` — [canonical-names](canonical-names.md) |
| **B13** | **Jev outage matrix** unresolved (fail-open vs answerability) | Data | Lock: **fail-closed for make/start**; **fail-open RRF-only for read-only retrieve** with `jev_degraded=true` flag — see §Jev |
| **B14** | Human identity / SaaS IDs missing (artist, Slack, Tailscale emails, Neon region, SC playlist, GitHub org, billing) | Identity | Bryson fills BLOCKER TBD table; engineering cannot invent |

### `/music make` I/O contract (B6)

| | Spec |
| --- | --- |
| **Trigger** | Slack `/music make [brief]` only (not accept) |
| ** Preconditions** | Ensure GPU ON (auto-start); health_gate OK; Jev tool-call-gate allow |
| **Input** | `brief` text; optional `library_asset_id[]` / `song_id[]`; actor Slack user → `actor_type` |
| **Retrieve** | Hybrid + Jev (or RRF degraded) over `library_assets` + proven lessons + active goals |
| **Agent** | dsh session on pod; Qwen via `QWEN_BASE_URL_POD`; REAPER tools |
| **Output** | `generations` row; Drive `WorldFamousDJ/media/generations/{id}/`; Slack `#wfdj-gen` with link + brief; touch `last_activity_at` |
| **Failure** | Job `failed` + Slack reason; do **not** leave GPU orphaned (B1–B4) |

### Jev outage matrix (B13)

| Surface | Gateway / Jev down | Behavior |
| --- | --- | --- |
| `/music start` / `/music make` | Yes | **Fail closed** — Slack “decision gateway down”; no GPU start for make; existing ON sessions may continue idle path only |
| RAG retrieve (grades, `/review`, ops helpers) | Yes | **Fail open** → RRF only; stamp `jev_degraded=true` on decision_log |
| Destructive REAPER tools | Yes | **Fail closed** (deny) |
| Answerability before generate | Yes | Treat as **not answerable** → abort make |

---

## P1 silent failures (runtime) + remediation

| ID | Failure | Remediation |
| --- | --- | --- |
| **S1** | Stock retry **N undefined** | `RUNPOD_STOCK_RETRY_MAX=3`, backoff 30s/60s/120s; then Slack give-up |
| **S2** | Worker **lease TTL** missing | `jobs.lease_expires_at`; default TTL **15 min**; reclaim on expiry |
| **S3** | Deploy **rollback** missing | Keep previous `dist/` symlink or `git` tag; runbook: revert + restart; document in bootstrap CP7 |
| **S4** | Bot disconnect alert unimplementable as written | External cron/uptime ping from Hostinger or cheap HTTP heartbeat table + watchdog; or Slack Events reconnect monitor in bot process |
| **S5** | MTP / OOM on pod no playbook | Agent Manual `08` + ops: lower MTP, restart vLLM, Slack `#wfdj-ops`; pin memory flags in template |
| **S6** | Agent Manual **02–07 missing** | Author stubs before Phase 5 exit (mix, render, stems, plugins, templates, library cite) |
| **S7** | `tools/schemas` + dsh pins missing | Commit schema dumps; pin dsh / `dsh-reaper-mcp` / cli-hub versions in image |
| **S8** | Drive egress owner unclear | **Pod `studio`** uploads renders with SA; control worker uploads Slack/ingest media — both paths log Neon |
| **S9** | `planning_sessions` unlinked to goals/work | FK or `work_item_id` nullable on planning_sessions (post-0012 additive) |
| **S10** | No `index_failed` progression status | Add enum value or use `failed` + reason on songs; index job must set it |
| **S11** | BM25 unique / chunk collisions; `retrieve()` stub; Gateway credits no alert; gemini model code env vs seed | Unique on `(model_id, source_table, source_id, content_hash)` already — chunk ids must differ; implement retrieve; credit alert via Gateway usage poll → `#wfdj-ops`; env `GOOGLE_EMBEDDING_MODEL=gemini-embedding-2` maps to seed code `gemini-embedding-2-1536` |

---

## P2 contradictions (resolve / accept)

| Topic | Conflict | Resolution (ADR wins) |
| --- | --- | --- |
| **accept ≠ make** | slack-ops §5 / runpod-ops §5 said accept enqueues generate | **Fixed this pass** — accept never starts GPU |
| **Migration ceiling** | bootstrap/README `0009`; PRD acceptance `0010`; M1 `0012` | **Ceiling = 0012** |
| **SoundCloud Like** | ADR progression line said “Like”; elsewhere playlist-only | **Playlist-only** (`WFDJ Review`); Like hearts not polled — **fixed ADR** |
| **`dataset_export` vs `dataset_exports`** | ADR singular; migrations plural | **`dataset_exports`** |
| **RAG E1–E8 vs E1–E9** | ADR said E1–E8; PRD E1–E9 | **E1–E9** |
| **`actor_type`** | Three incompatible sets | Migration enum + map (canonical-names) |
| **Overnight 02:00 force-stop** | “optional” vs “no overnight GPU” | **Required** MVP cron 02:00 `America/Chicago` |
| **`music_agent_proxy`** | Named as component but ghost | **Not a separate systemd unit** — worker/bot HTTP client to `QWEN_BASE_URL_CONTROL` while session ON; fails closed if OFF |

---

## Provisioning checklist (Claude/Codex cannot invent)

Ops clicks / vault entries only Bryson (or admin) can complete:

1. Wipe TTT/CI from Hostinger `srv2077148` / Tailscale `ttt-ci`.  
2. Create Linux users/groups (`wfdj`, `bryson`, `grayson`, `wfdj-deploy`, `wfdj-media`).  
3. 1Password Environment `WorldFamousDJ` — all items in [canonical-names](canonical-names.md); inject `/etc/wfdj/env` + Drive SA.  
4. Neon project (name/region TBD) + PITR + AI Gateway prepaid credits + three DB roles.  
5. Slack workspace app **WFDJ Bot** — Socket Mode; full slash set; channel IDs; user IDs.  
6. Tailscale ACL: real emails → `group:wfdj-owners` / `group:wfdj-crew`; auth keys CONTROL + STUDIO.  
7. RunPod: billing, API key, PRO 6000 template, network volume, REAPER license.  
8. SoundCloud Artist Pro + OAuth app + playlist **WFDJ Review** ID + redirect URI host.  
9. Google Drive `WorldFamousDJ/` tree + SA share; Vertex/Gemini embed credential.  
10. GitHub repo ownership (personal vs On Track) + deploy key.  
11. Helium vs personal for commercial release billing/legal.  
12. Artist name + social handles.

---

## Cross-reference — four audit areas

| Area | Agent | Top findings folded into |
| --- | --- | --- |
| **Identity** | `5c147512` | B10–B12, B14; canonical-names TBD; migration 0012; secrets inject; overnight required |
| **Control plane** | `5ef7b48b` | B1–B5; S1–S4; music_agent_proxy clarification; slash 3s ack / scopes |
| **Music DAW** | `e5159fd9` | B6–B8; S5–S8; Agent Manual gaps; dsh pins |
| **Data RAG** | `aa21c117` | B9, B13; S9–S11; SC dual-write; lesson_applications dual cite; gemini code map |

### Slack slash — 3s ack (control)

All slash handlers: ack within **3s**, then async worker. Register **full** command set (see canonical-names). Scopes: `commands`, `chat:write`, `channels:history`, `files:read`, `files:write`, `reactions:write`, `app_mentions:read`, `users:read` (trim only after smoke).

### SoundCloud dual-write

`/review add` → Neon `songs` + `soundcloud_playlist_tracks` **and** Pro API add-to-playlist. Poller must be idempotent on `(playlist_id, track_id)`. Token refresh job required (not one-shot OAuth).

### Accept without moments

Accept **allowed** with empty moments → library song + mix notes only; warn in Slack “no highlights — weaker RAG”; do not block accept.

---

## Handoff instructions

### Before any coding

1. Read this file + [`canonical-names.md`](canonical-names.md) + [`ADR.md`](ADR.md).  
2. Confirm Phase −1 / 0.5 in [`impl-plan.md`](impl-plan.md) is open until P0s + TBD filled.  
3. Do not invent BLOCKER TBD values — ask Bryson or leave placeholders only in env templates.

### Claude (control + identity)

- Own: ttt-ci bootstrap, Slack bot/queue/watchdog, RunPod lifecycle, Tailscale, secrets layout, single-active GPU + orphan reconciler, health timeout, idle/in-flight, slash ack.  
- Verify: accept≠make in code paths; migration target **0012**; env splits `QWEN_BASE_URL_*`, `DATABASE_URL_*`, `SLACK_CHANNEL_BRAIN`.  
- Do **not** implement DAW make / REAPER golden path as primary owner.

### Codex (music + data)

- Own: pod image (vLLM/dsh/REAPER), Agent Manual 02–07, `/music make` I/O, RAG retrieve + Jev client, Neon roles SQL, embeddings, commercial_track enforcement, library/progression.  
- Verify: gap-audit B6–B9, B13; canonical actor_type map; `dataset_exports`; gemini model code mapping.  
- Do **not** change Tailscale ACL or Slack app ownership without Claude/Bryson.

### Both

- Re-read gap-audit-final + canonical-names at start of every coding session until Phase 0.5 closed.  
- Prefer ADR over PRD on conflict; prefer this audit over older ops prose on accept/make and migration ceiling.
