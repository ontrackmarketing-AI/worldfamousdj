# Audit 04: ADR, gap audit, impl plan, canonical names, Jev decisions vs PRD

**Audited PRD:** `C:\Users\Owner\Downloads\main_stage_prd.md` (667 lines, 76,109 bytes, "Studio to Main Stage: AI DJ System PRD (Master Blueprint Edition)", dated Dec 1, 2026). Cited below as `PRD:<line>`.
**Sources read in full:** `docs/ADR.md` (186 lines), `docs/gap-audit-final.md` (167), `docs/impl-plan.md` (280), `docs/canonical-names.md` (187), `docs/jev-decisions.md` (236). Cited as `ADR:<line>`, `GAP:<line>`, `PLAN:<line>`, `CANON:<line>`, `JEV:<line>`.
**Cross-checks run:** grep of PRD for every ADR/gap/canonical identifier; `migrations/0001`–`0012` DDL spot-checked against PRD DDL (Section 7.1). Not read in this pass: `docs/ttt-ci-bootstrap.md`, `docs/agent-daw-manual.md`, `docs/tailscale-acl.md`, `docs/slack-ops.md`, `docs/runpod-ops.md`, `docs/rag-embeddings.md`, `docs/learning-and-ledger.md`, `docs/music-brain-spec.md`, `docs/progression-pipeline.md`, `docs/neon-ai-gateway.md`, `docs/access-and-cli-profiles.md`. Where a PRD claim depends on those files it is marked UNVERIFIED.

**Two PRD copies exist and they are different documents.** `C:\worldfamousdj\Main Stage PRD.md` is 468 lines / 31,580 bytes (md5 `dd3f452b...`). The Downloads copy audited here is 667 lines / 76,109 bytes (md5 `23daf368...`). ADR:8 and ADR:10 say ADR wins over `Main Stage PRD.md` (the repo copy). The PRD audited here (Downloads) says the same at `PRD:7`. I did not reconcile the two. The senior auditor should decide which one is the PRD of record. Findings below apply to the Downloads copy only.

**Also:** the Downloads PRD contains relative links such as `docs/ADR.md` (`PRD:7`, `PRD:9`). Those resolve only from the repo root, not from `Downloads\`. The PRD therefore is not self-contained as a file outside the repo.

---

## Executive summary

1. **The PRD's own DDL does not match `migrations/`.** The PRD calls `0001`–`0012` the "single source of truth" (`PRD:150`), but its table definitions differ from the migration files on enums, column names, defaults, and the B1/S2 guard columns (Section 7.1). Filenames match. Contents do not.
2. **Most ADR locks are honored in prose.** Of roughly 100 ADR rows, I found no hard contradiction of a core lock (Clerk, custom app, crowd gate, Qwen-via-Gateway, Redis, Docker). The exceptions are Section 2 items: CDM timing (ADR:61 says Phase 1; PRD makes it live), Drive-only media (ADR:57 vs R2 in PRD), and the Jev outage behavior (Section 6).
3. **Gap-audit P0 blockers (Section 3.1):** 7 of 14 are closed in PRD prose (B1, B3, B4, B5, B7, B10, B11); 5 are partial (B2, B6, B9, B12, B13); B8 (commercial_track on Gear 1 egress) is open; B14 is open because it is human-only. B1 and B4 depend on migration columns that do not exist (item 1). B13 is contradicted for `/music start`.
4. **Canonical-name drift:** several PRD names are not canonical: `wfdj-pod-worker`, `wfdj-reaper-proxy`, `wfdj-theory-check`, `wfdj-audio-qa`, `wfdj-video-prep`, `NEON_AI_GATEWAY_KEY` (canonical/Jev doc: `NEON_AI_GATEWAY_TOKEN`), `GOOGLE_GENAI_API_KEY`, `r2://wfdj-media`, `/var/cache/wfdj/video`, `neon_owner`. Canonical `/review next`, `/work add` are missing from the PRD.
5. **ID collisions inside the PRD and across docs:** `S1–S11` (gap silent failures vs PRD post-MVP scale roadmap `PRD:596-601`); `T1–T11` (canonical Bryson locks vs Tailscale `T1–T5` in `PLAN:68,72`); `R1–R7` (PRD RunPod vs REAPER wrapper `R1–R8` in `PLAN:158`); `A1–A10` (PRD agent DAW vs access acceptance `A2`–`A8` cited in `PLAN:70,125,161,175,225`).

---

## 1. Per-file inventory

### 1.1 `docs/ADR.md`

Status "Locked (authoritative)", dated 2026-11-29, owners Bryson + Grayson (`ADR:3-5`). Supersedes list at `ADR:6`. Precedence statement at `ADR:8`. Build-blocker pointer at `ADR:10`.

**§1 Product / ops (table rows `ADR:18-33`):**

| Line | Decision / lock |
| --- | --- |
| 18 | Collab / ingest / grading = Slack. No custom chat infra. No mandatory curator native app. |
| 19 | Progression: playlist `WFDJ Review` or Slack paste / `/review add` → rubric (score + hot moments + why) → library → later `/music make`. Playlist-only poll, not hearts/Likes. |
| 20 | SoundCloud: one Artist Pro account = DJ/release identity + API app + owns playlist `WFDJ Review`. |
| 21 | Auto-ingest: poll playlist tracks (not hearts). `/review add` uses Pro token so Grayson can contribute (SC has no collab playlists). |
| 22 | Rubric → `library_assets` + mix notes + song state (library build). `/music make` is separate and reads the library. |
| 23 | Flow: playlist/add → ingest → rubric → highlights + library_assets → index → later generate. |
| 24 | Access (MVP) = Tailscale grants + Slack membership only. No Clerk. |
| 25 | Tailscale tags: `tag:wfdj-control` (ttt-ci), `tag:wfdj-studio` (music pod); groups owners/crew. |
| 26 | Public crowd judge page: deferred. |
| 27 | Day-one publish gate: Slack/curator (+collaborator) grades only until enough data. No 50/50 crowd yet. |
| 28 | KPI Phase 1: saves/share efficiency + owned-sound fan videos (not raw views). |
| 29 | Exploration ~15–20% labeled experiments; excluded from lesson proof until N met. |
| 30 | Signature element: later, but schema must support it. |
| 31 | TikTok: manual tap; agent prepares draft/caption in Slack. |
| 32 | MVP loop: capture → score+why+moments → index → one generate loop → stats back to Slack. |
| 33 | Partners: Bryson + Grayson. |

**Day-one rubric (`ADR:35-46`):** hook strength; dancefloor energy; brand/signature fit; release-ready?; overall 1–5; `why_picked`; best moments → `song_highlights` → `library_assets` (`ADR:43`); mix setup notes → `mix_setup` jsonb (`ADR:44`); intended use `learn | cover_inspire | mix_fuel | skip_create` (`ADR:45`); accept/reject, where accept promotes to library and "does not auto-start GPU" (`ADR:46`).

**§2 Data / infra (table rows `ADR:52-102`):**

| Line | Decision / lock |
| --- | --- |
| 54 | Postgres = Neon (new project) + PITR backups. |
| 55 | AI Gateway = Neon AI Gateway, universal cloud-model entry. One token/base URL. |
| 56 | Neon MCP is for coding agents managing DB/schema. Not the LLM router. |
| 57 | Media = local disk + Google Drive (`WorldFamousDJ/media`, `datasets/v…`). |
| 58 | Embedding = `gemini-embedding-2` multimodal, 1536 dims (MRL). Gateway embed catalog separate/text. |
| 59 | Vector store = Neon pgvector only for multimodal RAG. |
| 60 | Decision model = Jev 1.14 via Neon AI Gateway. Gates/rerank/route/tool-gate. Not a generator. |
| 61 | CDMs (ScaleDown): Phase 1 = Compress / Extract (optional Classify). Not TypeSafe. |
| 62 | Small-model rule: Qwen generates music; Jev/CDM decide/filter/compress. |
| 63 | RAG = embed → hybrid → Jev rerank + answerability (RRF fallback) → optional CDM compress → cited rows. |
| 64 | Qdrant deferred (only if Neon ANN fails at scale, or a separate audio-fingerprint matcher is added). |
| 65 | Always-on control plane = ttt-ci (Hostinger `srv2077148`, Tailscale `ttt-ci`/`ci-runner`), dedicated to WFDJ. |
| 66 | ttt-ci roles: Slack bot + Neon queue + Claude Code & Codex remotes for Bryson and Grayson. Not the music LLM. |
| 67 | ttt-ci measured 4 vCPU, ~15 GB RAM, enough once CI Postgres/Docker is gone. |
| 68 | Prerequisite: remove all TTT/CI stacks before WFDJ cutover. Hostname may stay `ttt-ci`. |
| 69 | Agent remotes: SSH/Tailscale in; agents run as non-root users `bryson`, `grayson`; tmux or `claude --bg`. |
| 70 | Access/CLI profiles: OS users + agent identities + CLI rewrite rules. Points at `impl-plan.md`. |
| 71 | Pod OS user = `studio` owns dsh/REAPER/cli-hub. No Slack token, no RunPod API key on pod. |
| 72 | Neon DB roles: `wfdj_app` (bot), `wfdj_music` (pod), `wfdj_readonly` (Grayson MCP). Not one shared owner URL. |
| 73 | Music LLM (Activity 1) = Qwen3.8-27B official FP8 + MTP + ≥256K context. |
| 74 | Music agent harness = DeepSeek Harness (`dsh`) on RunPod. |
| 75 | Qwen inside dsh: built-in Custom OpenAI provider → `http://127.0.0.1:8000/v1`, or community `dsh-llm-qwen-local` / `dsh-llm-openai-compatible`. vLLM needs Qwen tool-call and reasoning parsers. |
| 76 | REAPER inside dsh: start from community `dsh-reaper-mcp` (~187 tools) + our Agent Manual skill. Verify on Linux pod. |
| 77 | Ranking (Activity 2) = Claude/Codex (prose) + Jev (probabilities). Humans own final grades. |
| 78 | System/recursive ops (Activity 3) = Claude/Codex. |
| 79 | GPU hosting on-demand only. Never leave music GPU up overnight by accident. |
| 80 | GPU = RunPod RTX PRO 6000 (~$2.69/hr Secure; Community ~$1.69/hr if available). 96 GB VRAM. |
| 81 | Why PRO 6000 not 4090: FP8 + 256K + ≥100 tok/s path + host RAM. |
| 82 | Human UX = Slack slash commands `/music start\|stop\|status\|make\|extend`. Grayson never uses RunPod UI. |
| 83 | Idle/billing guards: default 20 min idle → auto-stop; 5 min warning; 4 h hard cap; required 02:00 `America/Chicago` force-stop. |
| 84 | Audio egress: audio can leave the machine (old constraint revoked). |
| 85 | Commercial music: dual track. Research models OK for learning. Releases only from commercial-clear tools. |
| 86 | Fine-tune-ready: Neon exports → versioned Drive packages with manifests (`preferences`, `accept_reject`, `audio_pairs`, `lesson_outcomes`). |
| 87 | Queue: Neon-backed on ttt-ci. `/music make` → ensure session ON → Qwen on pod → Drive + Slack → idle watchdog. |
| 88 | Ownership: personal Neon + GitHub. |
| 89 | Secrets: 1Password vault/env `WorldFamousDJ` → `/etc/wfdj/env` (`0640 root:wfdj`). Drive SA JSON at `/etc/wfdj/gdrive-sa.json`. GitHub Actions secrets only if CI deploy. |
| 90 | Cache: no Redis. `/var/cache/wfdj/{slack-files,exports,http}` with TTL. Model weights on RunPod network volume only. |
| 91 | Process model: systemd `wfdj-bot` / `wfdj-worker` / `wfdj-watchdog` as user `wfdj`. |
| 92 | ttt-ci software: Node 20, git, psql, curl, jq, tmux, Claude Code + Codex CLIs. No Docker/Postgres/vLLM/Qdrant on this host (MVP). |
| 93 | RAG runbook = `rag-embeddings.md` (E1–E9). |
| 94 | Disk layout: `/opt/wfdj/app`, `/var/lib/wfdj/media`, `/var/cache/wfdj`, `/etc/wfdj/`. |
| 95 | Local `bryson-pc` (5060 Ti 16 GB) = optional light peer, not primary music host. |
| 96 | Inference on pod = vLLM serving official FP8 + MTP; `max_model_len ≥ 262144`. |
| 97 | DAW control = REAPER via ReaScript bridge + CLI/MCP tools registered as dsh plugins. |
| 98 | Day-1 Agent Manual loaded as dsh skills + Neon RAG/`playbooks`. |
| 99 | Bootstrap runbook = `ttt-ci-bootstrap.md` (CP1–CP10). |
| 100 | Recursive learning loop: decisions → outcomes → lesson_applications → lessons → RAG → next act. Decay/contradictions monthly. |
| 101 | Work ledger: `goals` / `initiatives` / `work_items` / check-ins. Slack `/goals` `/work` `/checkin`. |
| 102 | Related registers: open_questions, ship_calendar, ops_incidents, cost_daily, playbooks, taste_snapshots. |

**Other ADR sections:**
- On-demand music job wiring diagram `ADR:104-124`. Split statement at `ADR:122`. Cost discipline `ADR:126`. Ops discipline `ADR:128`.
- §3 Schema principles, Phase 0 `ADR:132-141`. Must-include list at `ADR:136`. Migration ceiling `0012` at `ADR:136`. Append-only set `ADR:138`. Training purity `ADR:139`.
- §4 Consequences `ADR:145-152`. Notable: one music LLM (`ADR:150`); Qdrant not default (`ADR:152`).
- §5 Explicitly rejected `ADR:156-186` (about 30 items, one line each). Notable: Clerk (`ADR:158`), custom curator app (`ADR:159`), public crowd day-one (`ADR:161`), "No audio leaves PC" (`ADR:162`), always-on GPU (`ADR:163`), 4090 primary (`ADR:164`), mixing curator/crowd (`ADR:167`), Claude/Codex as music agent (`ADR:168`), Grayson RunPod console (`ADR:169`), Redis/Valkey (`ADR:170`), Docker/local Postgres on ttt-ci (`ADR:171`), Qwen weights on VPS (`ADR:172`), committing `.env`/SA/RunPod keys (`ADR:173`), SC like-webhooks (`ADR:174`), SC api-v2 scraping as primary (`ADR:175`), Qdrant default (`ADR:176`), text-only embeddings (`ADR:177`), Jev as generator (`ADR:178`), RAG without Jev rerank (`ADR:179`), CDM/Jev confusion (`ADR:180`), Jev picking illegal moves (`ADR:181`), Neon MCP as gateway (`ADR:182`), Qwen via Gateway (`ADR:183`), GUI agents as primary REAPER (`ADR:184`), first DAW make without Agent Manual (`ADR:185`), custom music agent loop (`ADR:186`).

### 1.2 `docs/gap-audit-final.md`

Header `GAP:3-6`. Verdict: "Can we fully build from the PRD today? NO." (`GAP:12`). Severity counts `GAP:14-19`: P0 = 14, P1 = 11, P2 = 8, Human TBD = 11. Do not start Phase 1+ until Phase −1 closes P0s (`GAP:21`).

**P0 blockers (`GAP:31-44`):**

| ID | Line | Blocker | Locked remediation (summary) |
| --- | --- | --- | --- |
| B1 | 31 | No single-active GPU lock | One Neon row `gpu_sessions.status='on'` max; `runpod_client.start` refuses if ON or STARTING; terminate orphans by pod_id mismatch |
| B2 | 32 | No orphan reconciler | Watchdog on boot and every 60 s; list RunPod pods tagged WFDJ; stop any without live ON session; Slack `#wfdj-ops` |
| B3 | 33 | `health_gate` no timeout | `RUNPOD_HEALTH_TIMEOUT_SEC=300`; fail → mark failed → stop pod → Slack retry |
| B4 | 34 | Idle vs in-flight race | Idle timer pauses while any music `jobs` row claimed/running |
| B5 | 35 | accept ≠ make contradicted | Accept → library only; never enqueue GPU; tests must assert |
| B6 | 36 | `/music make` I/O undefined | Input brief + optional ids; output Drive path + `#wfdj-gen` + `generations` row (table at `GAP:46-56`) |
| B7 | 37 | REAPER license/headless/null audio | License in 1P; headless + null/dummy audio driver |
| B8 | 38 | `commercial_track='unknown'` forever | Make jobs must set `research_only` or `commercial_clear` before render egress; default deny release |
| B9 | 39 | Neon roles not in migrations | Ship `migrations/0013_neon_roles.sql` or ops SQL runbook in Phase 0.5 |
| B10 | 40 | `actor_type` triple conflict | Canonical = migration enum; process map in canonical-names |
| B11 | 41 | Migration ceiling inconsistent | Ceiling = `0012` everywhere |
| B12 | 42 | Dual `QWEN_BASE_URL` | Split `QWEN_BASE_URL_POD` + `QWEN_BASE_URL_CONTROL` |
| B13 | 43 | Jev outage matrix unresolved | Fail-closed for make/start; fail-open RRF-only for read-only retrieve with `jev_degraded=true`. Matrix at `GAP:58-65` |
| B14 | 44 | Human identity/SaaS IDs missing | Bryson fills BLOCKER TBD table; engineering cannot invent |

**`/music make` I/O contract (`GAP:46-56`):** trigger `/music make [brief]` only; preconditions GPU ON (auto-start), health_gate OK, Jev tool-call-gate allow; input brief + optional `library_asset_id[]` / `song_id[]` + Slack actor; retrieve hybrid + Jev over library_assets + proven lessons + active goals; dsh on pod via `QWEN_BASE_URL_POD`; output `generations` row + Drive `WorldFamousDJ/media/generations/{id}/` + `#wfdj-gen` + touch `last_activity_at`; failure = job `failed` + Slack reason, no orphaned GPU.

**Jev outage matrix (`GAP:60-65`):** `/music start` and `/music make`: **fail closed**, no GPU start for make, existing ON sessions may continue idle path only. RAG retrieve (grades, /review, ops helpers): **fail open** to RRF, stamp `jev_degraded=true` on decision_log. Destructive REAPER tools: **fail closed**. Answerability before generate: treat as **not answerable**, abort make.

**P1 silent failures (`GAP:73-83`):**
- S1 (`GAP:73`) stock retry N undefined → `RUNPOD_STOCK_RETRY_MAX=3`, backoff **30 s / 60 s / 120 s**, then Slack give-up.
- S2 (`GAP:74`) worker lease TTL missing → `jobs.lease_expires_at`, default TTL 15 min, reclaim on expiry.
- S3 (`GAP:75`) deploy rollback missing → keep previous `dist/` symlink or git tag; document in bootstrap CP7.
- S4 (`GAP:76`) bot disconnect alert unimplementable as written → external heartbeat or Slack Events reconnect monitor.
- S5 (`GAP:77`) MTP/OOM on pod has no playbook → Agent Manual 08; pin memory flags.
- S6 (`GAP:78`) Agent Manual 02–07 missing → author stubs before Phase 5 exit.
- S7 (`GAP:79`) `tools/schemas` + dsh pins missing → commit schema dumps, pin dsh / dsh-reaper-mcp / cli-hub.
- S8 (`GAP:80`) Drive egress owner unclear → pod `studio` uploads renders; control worker uploads Slack/ingest media; both log to Neon.
- S9 (`GAP:81`) planning_sessions unlinked to goals/work → FK or `work_item_id` nullable.
- S10 (`GAP:82`) no `index_failed` status → enum value or `failed` + reason.
- S11 (`GAP:83`) BM25 unique/chunk collisions; `retrieve()` stub; no Gateway credit alert; gemini model code env vs seed.

**P2 contradictions (`GAP:91-98`):** accept≠make (`GAP:91`, fixed); migration ceiling (`GAP:92`, = 0012); SoundCloud Like → playlist-only (`GAP:93`, fixed ADR); `dataset_export` vs `dataset_exports` (`GAP:94`, use plural); RAG E1–E8 vs E1–E9 (`GAP:95`, use E1–E9); actor_type (`GAP:96`, enum + map); overnight 02:00 required (`GAP:97`); `music_agent_proxy` not a unit (`GAP:98`).

**Other gap content:**
- Provisioning checklist `GAP:104-117` (12 items: Hostinger wipe; Linux users; 1Password env; Neon project + PITR + credits + 3 roles; Slack app WFDJ Bot Socket Mode; Tailscale ACL + auth keys; RunPod billing/template/volume/REAPER license; SoundCloud Artist Pro + OAuth + playlist ID + redirect; Google Drive tree + SA share + Vertex/Gemini; GitHub ownership + deploy key; Helium vs personal; artist name + handles).
- Slack slash 3 s ack and scopes `GAP:132`: scopes `commands`, `chat:write`, `channels:history`, `files:read`, `files:write`, `reactions:write`, `app_mentions:read`, `users:read`.
- SoundCloud dual-write `GAP:136`: `/review add` writes Neon `songs` + `soundcloud_playlist_tracks` and Pro playlist add; poller idempotent on `(playlist_id, track_id)`; token refresh job required.
- Accept without moments `GAP:140`: allowed; warn "no highlights — weaker RAG"; do not block.
- Handoff: Claude owns control + identity (`GAP:154-156`); Codex owns music + data (`GAP:160-162`); both re-read gap audit + canonical each session (`GAP:166-167`).

### 1.3 `docs/impl-plan.md`

Status "v0 planning skeleton" (`PLAN:3`). Rule: ADR wins; Grayson UX = Slack slash only; no overnight GPU (`PLAN:4`). Phases are sequential gates (`PLAN:14`). Owners: Claude = control + identity; Codex = music + data (`PLAN:17`).

| Phase | Lines | Goal | Key tasks (line refs) | Exit |
| --- | --- | --- | --- | --- |
| −1 Close P0 + lock TBD | `PLAN:21-33` | Docs and TBDs no longer block | Merge P0s (25); fix contradictions accept≠make, 0012, SC playlist-only, dataset_exports, E1–E9 (28); Bryson fills TBD (29); lock 02:00 (30); Neon roles 0013 vs runbook (31) | All P0 rows have owner; TBD values or placeholders; handoff acknowledged (33) |
| 0.5 Spec remediations | `PLAN:37-54` | Specs before coding happy path | Single-active GPU + reconciler (41–42, B1–B2); health_gate timeout + stock retry (43, B3, S1); idle race (44); lease TTL (45, S2); make I/O (46, B6); Jev matrix (47, B13); Neon roles SQL (48, B9); commercial_track rules (49, B8); rollback in CP7 (50, S3); bot heartbeat (51, S4) | Specs accepted (53) |
| 0 Control-plane identity | `PLAN:58-72` | ttt-ci clean; users; secrets | Wipe TTT (62); users `wfdj`, `bryson`, `grayson` + groups (63); disk layout (64); 1Password inject (65); Tailscale grants T1–T5 + `AUTHKEY_CONTROL`/`AUTHKEY_STUDIO` (66); packages (67); `grayson` cannot read RunPod key (68, A2) | Tailscale T1–T5; SSH works; wfdj reads env; Grayson denied (70) |
| 1 Neon + Gateway + schema | `PLAN:76-89` | Source of truth; migrations 0001–0012 | Neon project + PITR (78); roles (81); migrations 0001→0012 (82); actor map enum (83); Gateway smoke → Jev ping (84); MCP scopes (85) | psql as wfdj_app; Jev 200; music cannot DROP; schema through 0012 (87) |
| 2 Slack bot + queue | `PLAN:93-108` | Always-on bot/worker/watchdog without GPU | Slack app Socket Mode + full slash set (97); 3 s ack (98); channels (99); systemd trio (100); lease TTL queue (101); `/music status` OFF + accept never enqueues (102); cache cron (103); heartbeat/disconnect (104) | CP smoke; slash responds; accept≠make tested (106) |
| 3 RunPod lifecycle | `PLAN:112-128` | Start/stop from Slack; idle + cap + no orphans | runpod_client + template + volume (116); single-active + reconciler (117); gpu_sessions (118); `/music start\|stop\|status` (119); idle 20m / warn 5m / cap 4h, pause while jobs run (120); health gate 300 s + stock retry 3 (121); 02:00 force-stop (122); QWEN_BASE_URL_CONTROL health (123); music proxy = worker client (124) | Grayson start/stop; no dual pod; overnight auto-stop (126) |
| 4 Pod studio image | `PLAN:132-145` | Qwen + dsh boots; no DAW make | vLLM Qwen FP8+MTP ≥256K (136); `studio` user + dirs (137); REAPER license + headless + null audio (138); dsh + pins + `dsh-llm-qwen-local` (139); QWEN_BASE_URL_POD + DATABASE_URL_MUSIC (140); `/music make` stub (141) | On-pod tool-call smoke; dsh survives; stop works (143) |
| 5 CLI/MCP DAW surface | `PLAN:149-163` | REAPER verbs with path jail + schemas | Evaluate dsh-reaper-mcp (151); cli-anything fallback (152); `tools/schemas/reaper.json` + pins (153); `wfdj-reaper` wrapper R1–R8 (154); Agent Manual 02–07 stubs (155); MTP/OOM in 08 (156); dual smoke (157) | Inspect/add/undo via tools; path escape fails; manuals 00–09 present (159) |
| 6 Jev gates + RAG | `PLAN:167-181` | Cheap decisions protect GPU | Jev client on ttt-ci + pod (171); outage matrix (172); tool-call-gate on destructive verbs (173); Gemini embed → pgvector (174); hybrid retrieve → Jev rerank → citations (175); index_failed (176); credit alert (177) | E1–E9 + Jev acceptances; denied tools logged; degraded flag (179) |
| 7 Progression | `PLAN:185-197` | Capture separate from make | Artist Pro + playlist ID (189); `/review add` dual-write + poll (190); rubric → Neon; no auto make (191); accept without moments warns (192); SC OAuth host (193) | P-series green; library grows without GPU (195) |
| 8 First `/music make` | `PLAN:201-213` | One golden path | Make job per I/O contract (205); commercial_track must be set (206); Drive egress by pod (207); Slack link (208); work ledger + lessons hooks (209) | Golden path A6; no `unknown` commercial on shipped artifacts (211) |
| 9 Profiles | `PLAN:217-228` | Coding agents scoped | Per-user config + Neon MCP scopes (221); ops skills (222); Claude cannot start GPU except via queue (223); rollback practiced (224) | Both partners productive; no secret bleed (226) |
| 10 Learning + polish | `PLAN:232-244` | Recursive improvement + cost hygiene | Goals/work UX (236); fine-tune export to Drive (`dataset_exports`) (237); CDM Phase 1 optional (238); cost dashboards (239); lesson dual-cite hygiene (240) | L-series; weekly lesson visible in retrieve (242) |

- Dependency graph `PLAN:248-264`. Phase 9 after P1 and Phase 10 after P8.
- "Near-term focus" `PLAN:268-280`: nine items. Item 3 (`PLAN:272`) is Tailscale; item 4 (`PLAN:273`) user/ACL script with ufw; item 5 (`PLAN:274`) Neon role SQL + Gateway smoke; item 6 (`PLAN:275`) `wfdj-reaper` path-jail prototype; item 7 (`PLAN:276`) pod Dockerfile/template skeleton.
- Final rule `PLAN:280`: no production DAW make before P0–P5 gates and Phase −1/0.5 exit.

### 1.4 `docs/canonical-names.md`

- Migration ceiling (locked): `0012_learning_and_work_ledger.sql`, apply `0001`→`0012`. Roles SQL may land as `0013` or ops runbook (`CANON:7`).
- §1 Locked (`CANON:13-41`, 27 rows): product/vault `WorldFamousDJ` (15); control host `srv2077148` (16); Tailscale control `ttt-ci` alias `ci-runner` (17); pod hostname `wfdj-music` (18); tags `tag:wfdj-control`, `tag:wfdj-studio`, optional `tag:wfdj-peer` (19); groups `group:wfdj-owners`, `group:wfdj-crew` (20); Linux users `wfdj`, `bryson`, `grayson`, `root` (21); groups `wfdj`, `wfdj-deploy`, `wfdj-media` (22); pod user `studio` (23); units `wfdj-bot`, `wfdj-worker`, `wfdj-watchdog` (24); disk paths (25); pod dirs `/studio/{projects,renders,manuals}`, `/opt/studio/bin` (26); Drive root `WorldFamousDJ/media`, `WorldFamousDJ/datasets/v…` (27); Neon roles (28); Slack channels five (29); SC playlist `WFDJ Review` (30); GPU SKU (31); Qwen3.8-27B FP8+MTP (32); vLLM ≥262144 (33); dsh (34); embeddings `gemini-embedding-2` @1536, seed `gemini-embedding-2-1536` (35); Jev 1.14 via Gateway (36); idle 20 m / warn 5 m / cap 4 h (37); TZ (38); partners (39); cache (40); no auth product (41).
- §2 Proposed (`CANON:49-72`): Slack app **WFDJ Bot** (49); short `wfdj-bot` (50); brain channel `#wfdj-brain` (51); Neon project `worldfamousdj`, branch `main` (52-53); Neon env split `DATABASE_URL` / `DATABASE_URL_MUSIC` / `DATABASE_URL_READONLY` (54); `QWEN_BASE_URL_POD=http://127.0.0.1:8000/v1` (55); `QWEN_BASE_URL_CONTROL=http://wfdj-music:8000/v1` (56); no bare `QWEN_BASE_URL` (57); TS auth keys `TAILSCALE_AUTHKEY_CONTROL` / `_STUDIO` (58); volume `wfdj-qwen-weights` (59); template `wfdj-pro6000-qwen-dsh` (60); `WORKER_ID=ttt-ci-1` (61); `RUNPOD_STOCK_RETRY_MAX=3` (62); `RUNPOD_HEALTH_TIMEOUT_SEC=300` (63); `WORKER_LEASE_TTL_SEC=900` (64); overnight 02:00 required (65); `music_agent_proxy` logical only (66); dsh profile **WFDJ Music** (67); REAPER wrapper `wfdj-reaper` (68); GitHub repo `worldfamousdj` (69); SC callback dev URL (70); `GOOGLE_EMBEDDING_MODEL=gemini-embedding-2` → `gemini-embedding-2-1536` (71); 1Password env `WorldFamousDJ` (72).
- 1Password item titles `CANON:76-95` (17 titles, including `Neon AI Gateway` token + base URL at 81, `RunPod API` 85, `Google Drive SA` 88, `Gemini / Vertex embeddings` 89, `REAPER license` 91).
- Slash commands `CANON:99-113`: `/music start`, `/music stop`, `/music status`, `/music make [brief]`, `/music extend`, `/review add`, `/review next`, `/review status`, `/goals`, `/work`, `/work add`, `/blocked`, `/checkin`. Optional aliases `/wfdj start`, `/studio on` (115).
- Channel env keys `CANON:119-126`: `SLACK_CHANNEL_INGEST`, `_GRADES`, `_GEN`, `_STATS`, `_OPS`, `_BRAIN`.
- §3 actor_type `CANON:130-154`: enum `curator | collaborator | crowd | system | agent` (134-136); map rows 142-149 (Bryson curator; Grayson collaborator; crowd judge deferred; `wfdj-bot`/`wfdj-worker`/`wfdj-watchdog` system; `qwen_dsh` agent; `claude:{linux_user}` agent; `codex:{linux_user}` agent; `jev` agent). Training extracts = curator + collaborator only (151). Supersedes access-doc process list (152). Slack env map `SLACK_USER_BRYSON`, `SLACK_USER_GRAYSON` (154).
- §4 BLOCKER TBD `CANON:160-172`: T1 artist name + handles; T2 Tailscale login emails; T3 tailnet FQDN; T4 Slack team/channel/user IDs; T5 SC playlist ID; T6 SC OAuth callback host; T7 Neon region + AI Gateway enabled; T8 GitHub org; T9 Helium vs personal billing/legal; T10 REAPER license; T11 overnight 02:00 sign-off. Placeholder-only rule at `CANON:174`.
- §5 Quick ref `CANON:180-185`; accept ≠ make `CANON:187`.

### 1.5 `docs/jev-decisions.md`

- Locked MVP: TypeSafe **Jev 1.14** via Neon AI Gateway, model string `typesafeai-jev-1-14-0` (`JEV:3`). Related: ScaleDown CDMs Phase 1 (`JEV:4`). Role: structured decisions around Qwen and ops LLMs (`JEV:5`). Not the Neon MCP (`JEV:6`).
- §0 plain-language map `JEV:14-18`: Jev answers typed questions with probabilities, no free text (`JEV:18`).
- §1 Research `JEV:27-34`: System One decision model: `state` + questions → `choice` | `score` | `noul` | `box` (`JEV:29`); calibrated probabilities (`JEV:30`); multi-question per call, questions do not see each other's answers (`JEV:31`); context ~65K on Jev 1.14 via Gateway (`JEV:32`); does not explain itself (`JEV:33`); recipes `rerank`, `answerability`, `route`, `model-route`, `tool-call-gate`, `verify`, `clarify`, music `next-note`, `phrase-complete`, `listener-request-kind` (`JEV:34`).
- CDM meanings `JEV:36-43`: ScaleDown Constrained Decoding Models = Classify, Extract, Compress, Summarize (up to ~1M tokens) (`JEV:40`). "Causal decision model" = community nickname, not a product (`JEV:41`). In this repo, CDM means ScaleDown unless noted (`JEV:43`).
- When to use which `JEV:47-60`. MVP lock: Jev on Gateway for critical gates (`JEV:58`). Phase 1: CDM Compress + Extract (`JEV:59`). Classify optional (`JEV:60`).
- §2 `JEV:64-69`: Qwen constraints: context precious; each confused tool call burns PRO 6000 dollars; should not be classifier, router, judge.
- Architecture diagram `JEV:74-97`.
- §3 Placements (all IDs):
  - A. RAG (MVP, required): **J1** rerank after hybrid (109); **J2** answerability after top-k (110); **J3** route memory stores before retrieve (111); **C1** CDM Compress Phase 1 (112).
  - B. GPU/tool cost (MVP): **J8** tool-call-gate before `/music start` or heavy tool (118); **J9** model-route choice qwen_music/claude_ops/jev_only/human (119); **J10** noul "is this idempotent/safe?" before Drive upload/destructive job (120).
  - C. Progression (MVP): **J11** choice review_now/defer/junk_suspect on new playlist track (126); **J12** highlight label choice drop/sound/vocal/bass/mix_move/other (127); **J13** noul "library-worthy?" at accept (128); **J7** rubric assist only (129).
  - D. Music loop (Phase 1): **J14** `next-note` (137); **J15** `phrase-complete` (138); **J16** `listener-request-kind` (139); **J17** section/energy choice (140). Hard rule `JEV:142`.
  - E. Learning ledger (MVP–Phase 1): **J4** exploit vs explore at `/music make` ~15–20% (148); **J5** noul weekly lesson worth proposing (149); **J18** contradiction noul (150); **J19** verify claims in lesson draft (151).
  - F. Work ledger (MVP): **J6** score priority (157); **J20** route Slack text to review/work/music/ops/ignore (158); **J21** noul "actionable enough?" at `/checkin` (159).
  - G. Long-context CDM (Phase 1): **C2** Extract from long Slack thread (165); **C3** Compress tool results (166); **C4** Summarize weekly changelog input (167); **C5** Classify + Extract from long PDF (168).
- §4 Patterns `JEV:174-183`: retrieve for recall then Jev for precision (174); answerability after rerank (175); always offer none/unclear/review (176); calibrate thresholds on own labels (177); fail open for Gateway down (178); log every gate with `{model, answers, threshold}` (179); don't ask Jev to generate (180); legal set first for music (181); CDM Compress before Qwen when citation pack > N tokens (182); minRelevance and "no answer" path (183).
- §5 MVP `JEV:189-194`: J1, J2, J3, J4, J8, J9, J5, J6, J20, decision_log + RRF/human fallback. Phase 1 `JEV:196-199`: J14–J17, C1–C3, J18–J19. Not Jev `JEV:202-206`: final accept/reject/publish; hard music theory; writing the track.
- §6 Env `JEV:213-220`: `NEON_AI_GATEWAY_TOKEN`, `NEON_AI_GATEWAY_BASE_URL`, `JEV_MODEL=typesafeai-jev-1-14-0`, `JEV_MIN_RELEVANCE=0.35`, `JEV_RERANK_CANDIDATES=40`, `JEV_ENABLED=true`, `JEV_TOOL_GATE=true`. Phase 1 commented: `SCALEDOWN_API_KEY`, `CDM_COMPRESS_ENABLED=false`, `CDM_EXTRACT_ENABLED=false` (`JEV:223-225`).
- §7 Acceptance `JEV:232-236`: Qwen never sees un-reranked dumps (232); low answerability **blocks** a blind make with a clear Slack ask (233); GPU/tool calls can be denied or asked with logged reason (234); docs distinguish Jev vs CDM vs "causal CDM" (235); music gates only on theory-filtered candidates (236).

---

## 2. ADR locks vs PRD

Legend: **Honors** = PRD text is consistent with the lock. **Contradicts** = PRD says something incompatible. **Omits** = PRD is silent on a lock that needs enforcement. **Extends** = PRD adds something ADR does not contain.

| ADR line | Lock | PRD verdict | PRD line(s) | Notes |
| --- | --- | --- | --- | --- |
| 18 | Slack only; no custom chat infra; no mandatory curator app | Honors | `PRD:78`, `PRD:90` non-goals | |
| 19 | Playlist-only poll, not hearts | Honors | `PRD:365`, `PRD:570` | Poll every 5 min. |
| 20 | One Artist Pro account owns `WFDJ Review` | Honors (partial) | `PRD:190`, `PRD:570` | `soundcloud_accounts` stores refresh token. Ownership is implied, not stated. |
| 21 | Slack `/review add` uses Pro token | Honors | `PRD:571` (P7) | |
| 22 | Rubric → library_assets; `/music make` separate | Honors | `PRD:365-367`, `PRD:568`, `PRD:572` | |
| 23 | Flow | Honors | `PRD:39-59` | |
| 24 | No Clerk; Tailscale + Slack only | Honors | `PRD:78`, `PRD:109` | |
| 25 | Tags and groups | Honors | `PRD:111-139` | Group names match canonical. |
| 26 | Public crowd deferred | Honors | `PRD:78`, `PRD:601` (S9–S11) | |
| 27 | Day-one gate: curator/collaborator only | Honors | `PRD:92-93`, `PRD:541` | |
| 28 | KPI = saves/share + fan videos, not raw views | Honors | `PRD:540` ("Raw views alone never trigger a sprint") | |
| 29 | ~15–20% exploration; excluded from proof until N met | Honors | `PRD:203`, `PRD:539` (N ≥ 8 non-exploration) | |
| 30 | Signature element later; schema supports it | Honors | `PRD:206` (`signature_tag`), `PRD:599` | |
| 31 | TikTok manual tap; agent prepares caption | Honors | `PRD:55`, `PRD:625` | |
| 32 | MVP loop | Honors | `PRD:34-59` | |
| 33 | Partners | Honors | `PRD:3`, `PRD:69-75` | |
| 41 | Rubric: hook, dancefloor, brand, release-ready, overall, why, moments, mix notes, intended use, accept/reject | Honors | `PRD:202` (`feedback_events`) | 10 fields in DDL. |
| 46 | Accept promotes to library; never auto-starts GPU | Honors | `PRD:42`, `PRD:568`, `PRD:651` | |
| 54 | Neon + PITR | Honors | `PRD:150`, `PRD:649` | |
| 55 | Neon AI Gateway, one token/base URL | Honors (env drift) | `PRD:143`, `PRD:348` | Uses `NEON_AI_GATEWAY_KEY`, not canonical/Jev token name. See Section 5. |
| 56 | Neon MCP is not the router | Honors | `PRD:75` | |
| 57 | Media = local disk + **Google Drive** | **Extends / contradicts** | `PRD:143`, `PRD:367`, `PRD:474`, `PRD:650` | PRD adds **Cloudflare R2** (`r2://wfdj-media/...`) as an alternative. ADR does not allow it. |
| 58 | gemini-embedding-2 @ 1536 | Honors | `PRD:223`, `PRD:227`, `PRD:303` | |
| 59 | Neon pgvector only | Honors | `PRD:227`, `PRD:233` | |
| 60 | Jev 1.14 via Gateway; not a generator | Honors | `PRD:76`, `PRD:344` | Model string absent in PRD. |
| 61 | CDMs Phase 1 (Compress/Extract, optional Classify) | **Contradicts timing** | `PRD:353` | PRD makes CDM live at a 12,000-token threshold with no phase gate and no feature flag. JEV:224-225 has `CDM_*_ENABLED=false`. |
| 62 | Small-model rule | Honors | `PRD:299` | |
| 63 | RAG pipeline with RRF fallback | Honors | `PRD:313-340`, `PRD:348` | RRF fallback on rerank outage. |
| 64 | Qdrant deferred | Honors | none | Not mentioned; default path is pgvector. |
| 65–68 | ttt-ci dedicated; wipe TTT; 4 vCPU/15 GB | Honors | `PRD:472-473` | |
| 66 | ttt-ci is not the music LLM | Honors | `PRD:73`, `PRD:75` | |
| 69 | Non-root agent users; tmux | Honors | `PRD:74`, `PRD:478` | |
| 71 | `studio` pod user; no Slack token or RunPod key on pod | Honors | `PRD:144` | |
| 72 | Three Neon roles | Honors | `PRD:178-180` | `neon_owner` added (`PRD:177`), not in ADR or canonical. |
| 73 | Qwen3.8-27B FP8 + MTP ≥256K | Honors | `PRD:575`, `PRD:580` (R2) | `--max-model-len 262144`. |
| 74–75 | dsh harness; Qwen via local vLLM | Honors | `PRD:75`, `PRD:402`, `PRD:585` | |
| 76 | REAPER via dsh-reaper-mcp + Agent Manual | Honors | `PRD:401-410` | `wfdj-reaper-proxy` added as gate. |
| 77–78 | Claude/Codex ranking and ops, not music | Honors | `PRD:74`, `PRD:75` | |
| 79 | GPU on-demand only | Honors | `PRD:505`, `PRD:639` | |
| 80–81 | PRO 6000, ~$2.69/hr | Honors | `PRD:285` (`hourly_rate_usd 2.690`), `PRD:299` | Community price not mentioned. |
| 82 | Slack slash for GPU | Honors | `PRD:72`, `PRD:583` (R5) | |
| 83 | 20 m idle; 5 m warn; 4 h cap; 02:00 force-stop | Honors | `PRD:512-517`, `PRD:584`, `PRD:667` | PRD adds 01:45 drain window (`PRD:517`). Extension. |
| 84 | Audio may leave the machine | Honors | `PRD:367`, `PRD:474` | |
| 85 | Dual track research vs commercial | **Partially honored** | `PRD:169`, `PRD:312`, `PRD:435` | Enforced only for Gear 2 (`PRD:312`, `PRD:435`). Gear 1 renders have no check. See gap B8. |
| 86 | Fine-tune exports with manifests (`preferences`, `accept_reject`, `audio_pairs`, `lesson_outcomes`) | **Omits** | `PRD:293` (`dataset_exports` table only) | No manifest spec. |
| 87 | Neon queue on ttt-ci | Honors | `PRD:480-503` | Lease queue. |
| 88 | Personal Neon + GitHub | Honors (deferred) | `PRD:659-661` T8 | |
| 89 | 1Password → `/etc/wfdj/env` `0640 root:wfdj`; SA at `/etc/wfdj/gdrive-sa.json` | Honors | `PRD:142-145`, `PRD:476` | |
| 90 | No Redis; FS cache TTL; weights on network volume | **Extends** | `PRD:476` | Adds `/var/cache/wfdj/video`. Not in ADR or canonical. |
| 91 | Three systemd units as user `wfdj` | **Contradicts / extends** | `PRD:73`, `PRD:555` | `PRD:73` lists `wfdj-video-prep` and "OCR stats" as control services. ADR allows three units. |
| 92 | ttt-ci: no Docker/Postgres/vLLM/Qdrant | Honors | `PRD:473` | |
| 92 (add) | ttt-ci installs ffmpeg and `op` | **Extends** | `PRD:473` (CP1) | Not in ADR's package list. Needed for `wfdj-video-prep`. |
| 94 | Disk layout | Honors | `PRD:476` | |
| 96 | vLLM max_model_len ≥ 262144 | Honors | `PRD:580` | |
| 97 | REAPER via ReaScript bridge; CLI/MCP registered as dsh plugins | Honors (partial) | `PRD:401-402`, `PRD:590` | "Registered as dsh plugins" not stated. |
| 98 | Agent Manual as dsh skills + RAG | Honors | `PRD:426`, `PRD:436`, `PRD:591` | |
| 99 | Bootstrap CP1–CP10 | Honors (structure) / UNVERIFIED (content) | `PRD:552-561` | Content must be diffed against `docs/ttt-ci-bootstrap.md`, not read. |
| 100 | Recursive learning loop; monthly decay | Honors | `PRD:533-535` | |
| 101 | Work ledger; `/goals /work /checkin` | Honors | `PRD:593`, `PRD:653` | `/work add` and `/review next` from canonical are missing. |
| 102 | Related registers | Honors (partial) | `PRD:293` | `taste_snapshots` not listed in PRD 0012 row. Exists in `migrations/0012:186`. |
| 136 (must-include) | Schema principles list | Partial | `PRD:198-203`, `PRD:206-211`, `PRD:293` | Missing from PRD: `clip_elements` (only referenced at `PRD:207`, no DDL), `learning_events`, `source_events`, `taste_snapshots`, `learning_metrics_daily`, `judges` (stub), `trend/shopping` stub, `genre_bridges` present (`PRD:187`). See Section 3 table. |
| 138 | Append-only: feedback_events, decision_log, snapshots, provenance | Honors (prose) | `PRD:82`, `PRD:202`, `PRD:200`, `PRD:178` | Trigger DDL absent in PRD. `PRD:178` says "except status columns explicitly whitelisted" with no column list. |
| 139 | Training purity | Honors | `PRD:82-96`, `PRD:541`, `PRD:652` | |
| 150 | Qwen is the one music LLM | Honors | `PRD:75` | |
| 152 | Multimodal knowledge in Neon via Gemini | Honors | `PRD:303-306` | |
| 158 | No Clerk / public auth | Honors | `PRD:78` | |
| 159 | No mandatory curator app | Honors | `PRD:78` | |
| 161 | No day-one crowd gate | Honors | `PRD:78`, `PRD:601` | |
| 162 | "No audio leaves PC" revoked | Honors | `PRD:367` | |
| 163 | No always-on GPU | Honors | `PRD:505`, `PRD:639` | |
| 164 | No 4090 primary | Honors | none | Not mentioned. |
| 167 | No curator/crowd mixing | Honors | `PRD:94`, `PRD:97` | |
| 168 | No Claude/Codex as music agent | Honors | `PRD:75` | |
| 169 | Grayson never uses RunPod UI | Honors | `PRD:72` | |
| 170 | No Redis | Honors | `PRD:476` | |
| 171 | No Docker/local Postgres on ttt-ci | Honors | `PRD:473` | |
| 172 | No Qwen weights on VPS | Honors | `PRD:579` (R3) | |
| 173 | No `.env` / SA / RunPod keys in git | Honors (not stated) | none | PRD says zero secrets in git (`PRD:553`). |
| 174 | SC like-webhooks not assumed | Honors | `PRD:365`, `PRD:570` | |
| 175 | No SC api-v2 scraping as primary | **Misquoted** | `PRD:363` | PRD says ADR "explicitly rejects unofficial stream ripping/scraping". ADR:175 rejects api-v2 scraping as primary path only. |
| 176 | Qdrant not default | Honors | `PRD:227` | |
| 177 | No text-only embeddings | Honors | `PRD:303` | |
| 178 | Jev not a generator | Honors | `PRD:76`, `PRD:344` | |
| 179 | No RAG without Jev rerank | Honors | `PRD:348` | RRF fallback only on outage. |
| 180 | CDM ≠ Jev | Honors | `PRD:297-299`, `PRD:353` | |
| 181 | Jev picks only legal music moves | Honors (scoped) | `PRD:382-395` | Theory check runs before Jev in make. Jev next-note etc. not in PRD. |
| 182 | Neon MCP ≠ gateway | Honors | `PRD:75` | |
| 183 | Qwen not via Gateway | Honors | `PRD:75`, `PRD:402` | Pod still holds `NEON_AI_GATEWAY_KEY` (`PRD:144`) for Jev. Not a violation. |
| 184 | No GUI agent as primary | Honors | `PRD:401` | Xvfb + Lua bridge. |
| 185 | No DAW make without Agent Manual | Honors | `PRD:591`, `PRD:426` | |
| 186 | Use dsh, don't build agent loop | Honors | `PRD:75`, `PRD:426` | |
| PRD:7 (inverse) | PRD claims ADR wins | Honors (claim) | `PRD:7` | Claim is real; but see the DDL and Jev conflicts below, which the PRD does not acknowledge. |

**Summary of ADR contradictions and gaps in the PRD:** ADR:57 (R2 is outside the lock); ADR:61 (CDM timing); ADR:86 (manifests omitted); ADR:85 (Gear 1 commercial gate missing); ADR:91 (extra unit); ADR:175 (misquote); ADR:136 (missing schema entries).

---

## 3. Gap-audit items: closed, open, or ignored by the PRD

Status key: **Closed** = PRD text meets the locked remediation. **Partial** = PRD addresses it but leaves a stated element out. **Open** = PRD does not address it or contradicts it. **Human** = needs Bryson.

### 3.1 P0 blockers

| ID | PRD status | Evidence | What is missing or conflicting |
| --- | --- | --- | --- |
| B1 | Closed (prose and DDL) / **not in migrations** | `PRD:507`, `PRD:288-291` (partial unique index), `PRD:270-284` | `migrations/0009_gpu_sessions.sql` has no unique index on active status (grep for `uniq_single_active` returns nothing). Migration status enum is lowercase `starting/on/stopping/off/failed` (`0009:5-13`). PRD uses uppercase with `DRAINING`, `ERROR`, `ORPHAN_KILLED` (`PRD:170`). |
| B2 | Partial | `PRD:518-519` (60 s sweep) | Gap requires a boot-time reconcile too (`GAP:32`). PRD has only the 60 s loop. |
| B3 | Closed, with one gap | `PRD:509-511` (300 s; terminate pod; `stop_reason='health_timeout'`) | Gap requires "Slack retry" after timeout (`GAP:33`). PRD says terminate, not retry. Session status after timeout not stated (`ERROR`? `failed`?). |
| B4 | Closed | `PRD:512-514` (pause while lease > now) | None. |
| B5 | Closed | `PRD:42`, `PRD:103-105`, `PRD:568` (P3), `PRD:651` | Gap requires tests "must assert" (`GAP:35`). PRD lists acceptance, not a test name. |
| B6 | Partial | `PRD:423-431` (workflow A), `PRD:199` (generations row), `PRD:459` (#wfdj-gen) | Missing: optional `library_asset_id[]`/`song_id[]` inputs; Drive path `WorldFamousDJ/media/generations/{id}/`; `last_activity_at` touch; failure contract (job `failed` + Slack reason). PRD uses `ops_incidents` for pod failure (`PRD:451`). |
| B7 | Closed (design) | `PRD:400` (Dummy/Null audio, T10 license), `PRD:580` | License key is human (T10, `PRD:667`). |
| B8 | **Open** | Enforced only at `PRD:312`, `PRD:435` (Gear 2). Default `unknown` at `PRD:199`. Gear 1 workflow `PRD:423-431` has no commercial check. Renders egress to posts (`PRD:459`). | Gap requires make jobs to set `research_only` or `commercial_clear` before egress (`GAP:38`). PRD leaves `unknown` as default on `generations` and `library_assets` has NOT NULL with no default (`PRD:195`). |
| B9 | Partial | Roles `PRD:176-180`; `0013` mentioned `PRD:176`, `PRD:150` | No SQL. No `0013` file exists in `migrations/`. PRD adds `neon_owner` (`PRD:177`). |
| B10 | Closed | enum `PRD:85`, map `PRD:90-96`, `PRD:161` | PRD adds `wfdj-pod-worker` as a `system` actor id (`PRD:95`). Not in canonical map (`CANON:145`). |
| B11 | Closed | `PRD:150`, `PRD:176`, `PRD:649`, `PRD:657` | Filenames `0001`–`0012` exist. PRD DDL does not match contents (Section 7.1). |
| B12 | Partial | `PRD:511` (`QWEN_BASE_URL_CONTROL`), `PRD:585` (R7) | `QWEN_BASE_URL_POD` never named. PRD hard-codes `127.0.0.1:8000/v1` in prose (`PRD:585`, `PRD:402`). |
| B13 | **Partial / contradicted** | `PRD:348-351` | See Section 6. `/music start` is allowed for humans while Jev is down (`PRD:350`), which contradicts `GAP:61`. Answerability outage is not specified (`PRD:348` only covers rerank). |
| B14 | **Human, open** | `PRD:114-115`, `PRD:656-667` | Placeholders are used correctly. The values are not filled. |

### 3.2 P1 silent failures

| ID | PRD status | Evidence | Notes |
| --- | --- | --- | --- |
| S1 | Partial / **conflict** | `PRD:508`: retries `0s, 15s, 45s` | Gap requires `30s/60s/120s` (`GAP:73`). Max=3 matches. |
| S2 | Closed in prose / **not in migrations** | `PRD:257-258`, `PRD:503` (TTL 900, 60 s sweeper) | `migrations/0007_slack_jobs_exports.sql:65-82` has no `lease_expires_at`, `heartbeat_at`, or `queue_name`. Jobs status default is `pending` (`0001:108-115`). |
| S3 | **Open** | `PRD:558` (CP7 = pull → build → migrate → restart) | No rollback. Gap requires symlink or tag rollback in CP7 (`GAP:75`). |
| S4 | **Open** | `PRD:504` (job heartbeat only) | No bot-disconnect alert or Slack Events monitor. The word "heartbeat" appears for jobs, not the bot. |
| S5 | Partial | `PRD:591` (chapter `recovery`) | No MTP/OOM playbook content. Flags are not pinned. |
| S6 | Tracked, not closed | `PRD:591` (A3–A4 require 00–09 complete) | Repo has only `00-safety.md`, `01-session-bootstrap.md`, `08-failure-recovery.md`, `09-wfdj-workflows.md`, `README.md`, `SKILL.md` (`docs/agent-manual/`). 02–07 missing. |
| S7 | **Open** | `PRD:580` (R2 lists components) | No dsh/dsh-reaper-mcp/cli-hub version pins or `tools/schemas/reaper.json` commit. |
| S8 | Partial | `PRD:144` (pod has scoped Shared Drive/R2 creds), `PRD:459`, `PRD:474` | Logging of uploads to Neon not stated. |
| S9 | Partial | `PRD:198` (`active_goal_id UUID NULL`) | Not a FK. No `work_item_id`. |
| S10 | Partial | `PRD:165-167` (`hydration_status` has `failed`) | No `index_failed` and no reason column. Migrations have no `hydration_status` at all. |
| S11 | Partial | `PRD:223-233` (unique key), `PRD:316-340` (`retrieve` SQL) | Unique key differs from `0006:64`. Pre-filter in `PRD:312` is not in the SQL (`PRD:316-340` does not join `library_assets`). No Gateway credit alert. No `GOOGLE_EMBEDDING_MODEL` mapping in PRD. |

### 3.3 P2 contradictions

| Topic | PRD status | Evidence |
| --- | --- | --- |
| accept ≠ make | Closed | `PRD:42`, `PRD:568` |
| Migration ceiling 0012 | Closed | `PRD:150`, `PRD:649` |
| SC playlist-only | Closed | `PRD:365` |
| `dataset_exports` | Closed | `PRD:293` (`dataset_exports` table) |
| RAG E1–E8 vs E1–E9 | **Not addressed** | PRD has no E-IDs (grep "E1" returns 0). |
| actor_type | Closed | `PRD:85`, `PRD:90-96` |
| Overnight 02:00 required | Closed | `PRD:515-517`, `PRD:584`. Sign-off still open (`PRD:667`). |
| `music_agent_proxy` | Closed by omission | grep returns 0. No unit created. Behavior is not stated. |

### 3.4 Other gap-audit items

| Item | PRD status | Evidence / gap |
| --- | --- | --- |
| Slack 3 s ack (`GAP:132`) | **Conflict within PRD** | `PRD:523`: `< 1,500 ms`. `PRD:478` and `PRD:567`: `<3s`. |
| Slack scopes (`GAP:132`) | **Open** | Not listed in PRD. |
| Full slash set (`CANON:99-113`) | Partial | PRD: `/music`, `/review`, `/goals`, `/work`, `/blocked`, `/checkin` (`PRD:523`). Missing `/work add`, `/review next`. |
| SC dual-write (`GAP:136`) | Partial | `PRD:571` (bot writes back). `PRD:190`: `sc_track_id BIGINT UNIQUE`, so dedupe is on track alone, not `(playlist_id, track_id)`. No token-refresh job. |
| Accept without moments (`GAP:140`) | **Open** | Not in PRD. |
| Provisioning checklist (`GAP:104-117`) | Partial | PRD covers T1–T11 (`PRD:656-667`). Does not cover Drive SA share, Vertex, GitHub deploy key, or Helium-vs-personal decision separately (T9 covers the last). |
| Handoff ownership (`GAP:152-162`) | Closed | `PRD:74`, `PRD:575-585` (R1–R7 owner split) and `PRD:551-554`. |

---

## 4. Impl plan phases vs PRD

- PRD gates are `Phase −1 → 0.5 → 0 → Phases 1–8` (`PRD:547`). Impl plan has Phase −1, 0.5, 0, 1–10 (`PLAN:21-244`). **PRD stops at Phase 8.** Phases 9 (Claude/Codex profiles) and 10 (learning polish) are absent from PRD gates.
- PRD has no Phase 0.5 deliverable list. It names the specs under B1–B4 (`PRD:505-519`) but not the Jev matrix row (B13 is referenced only as Section 5.3 table) or the make I/O contract.
- PRD §12 exit criteria (`PRD:647-654`) cover CP, M1, CP6, P-series, R-series, M5–M7, and billing. They map roughly to PLAN Phases 0–8 but do not include Phase 9 or 10 exit (`PLAN:226`, `PLAN:242`).
- Impl plan Phase 0 cites "Tailscale T1–T5" (`PLAN:68,70`). PRD `T1–T11` are Bryson locks (`PRD:656`). Same label, different meaning (see Section 7.4).
- Impl plan Phase 0 acceptance `A2` (`PLAN:70`) = "grayson cannot read RunPod key". PRD `A2` = headless REAPER proxy (`PRD:590`). Different.
- Impl plan Phase 5 uses `R1–R8` for the wfdj-reaper wrapper (`PLAN:158`). PRD `R1–R7` is RunPod (`PRD:579-585`).
- PRD §9.5 defines "Scale Roadmap S1–S11" (`PRD:596-601`) but gap S1–S11 are P1 silent failures (`GAP:73-83`). The PRD itself uses `S2` for both lease reaper (`PRD:480`) and RMVPE (`PRD:598`).
- Phase 6 requires "index_failed" (`PLAN:176`). PRD has none (S10 partial).
- Phase 7 says "P-series green" (`PLAN:195`). PRD P1–P10 (`PRD:564-574`) match in meaning, but P-numbers differ from impl plan Phase numbers.

---

## 5. Canonical names: drift in PRD

Compared against `canonical-names.md`. "Match" means the PRD uses the same string.

| Category | Canonical | PRD | Drift |
| --- | --- | --- | --- |
| Control host | `srv2077148` (`CANON:16`) | `PRD:472` | Match |
| Control tailnet hostname | `ttt-ci` (alias `ci-runner`) (`CANON:17`) | `ttt-ci` throughout | Alias not used. Match otherwise. |
| Pod hostname | `wfdj-music` (`CANON:18`) | `PRD:511`, `PRD:585` | Match |
| Tailscale tags | `tag:wfdj-control`, `tag:wfdj-studio` (`CANON:19`) | `PRD:117-119` | Match |
| Tailscale groups | `group:wfdj-owners`, `group:wfdj-crew` (`CANON:20`) | `PRD:113-115` | Match |
| Linux users | `wfdj`, `bryson`, `grayson` (`CANON:21`) | `PRD:475` | Match |
| Linux groups | `wfdj`, `wfdj-deploy`, `wfdj-media` (`CANON:22`) | `PRD:475` | Match |
| Pod OS user | `studio` (`CANON:23`) | `PRD:144`, `PRD:403` | Match |
| systemd units | `wfdj-bot`, `wfdj-worker`, `wfdj-watchdog` (`CANON:24`) | `PRD:553-555` | Match for units. `PRD:73` adds `wfdj-video-prep` and "OCR stats" as control services. |
| Pod worker | Not canonical. Canonical has `wfdj-worker` and `WORKER_ID=ttt-ci-1` (`CANON:61`). | `wfdj-pod-worker` (8 hits, `PRD:73`, `PRD:75`, `PRD:95`, `PRD:585`, others) | **New name, not in canonical.** Actor id `PRD:95`. |
| REAPER wrapper | `wfdj-reaper` (`CANON:68`) | `wfdj-reaper` (`PRD:426`) and `wfdj-reaper-proxy` (`PRD:402`, `PRD:640`) | **Two names.** Canonical has one. |
| Audit tools | None in canonical | `wfdj-theory-check` (`PRD:384`), `wfdj-audio-qa` (`PRD:444`), `wfdj-video-prep` (`PRD:455`) | **New names.** Not in ADR or canonical. |
| Jev model string | `typesafeai-jev-1-14-0` (`JEV:3`, `JEV:216`) | not present (0 hits) | **Missing.** |
| Gateway secret name | `NEON_AI_GATEWAY_TOKEN` (`JEV:214`) | `NEON_AI_GATEWAY_KEY` (`PRD:143`, `PRD:144`, `PRD:348`) | **Name drift.** Canonical 1Password item says "token + base URL" (`CANON:81`). |
| Gateway base URL env | `NEON_AI_GATEWAY_BASE_URL` (`JEV:215`) | `NEON_AI_GATEWAY_BASE_URL` (`PRD:348`) | Match |
| Gemini key | Not defined as env (`CANON:89` "Gemini / Vertex embeddings") | `GOOGLE_GENAI_API_KEY` (`PRD:143`) | **New env name.** |
| Embedding model code | `gemini-embedding-2-1536` seed (`CANON:35`) | `PRD:223` default | Match |
| Embedding env | `GOOGLE_EMBEDDING_MODEL=gemini-embedding-2` (`CANON:71`) | not present | **Missing.** |
| Qwen base URL pod | `QWEN_BASE_URL_POD=http://127.0.0.1:8000/v1` (`CANON:55`) | not named. Prose says `127.0.0.1:8000/v1` (`PRD:402`, `PRD:585`) | **Env name missing.** |
| Qwen base URL control | `QWEN_BASE_URL_CONTROL=http://wfdj-music:8000/v1` (`CANON:56`) | `PRD:511` | Match |
| Bare `QWEN_BASE_URL` | Deprecated (`CANON:57`) | not used | Match |
| Stock retry env | `RUNPOD_STOCK_RETRY_MAX=3` (`CANON:62`) | `PRD:508` | Match name; backoff differs (Section 3.2 S1) |
| Health timeout env | `RUNPOD_HEALTH_TIMEOUT_SEC=300` (`CANON:63`) | `PRD:511` | Match |
| Lease TTL env | `WORKER_LEASE_TTL_SEC=900` (`CANON:64`) | `PRD:503` | Match |
| Overnight | 02:00 `America/Chicago` required (`CANON:65`) | `PRD:517` | Match. PRD adds 01:45 drain window (`PRD:517`, `PRD:584`). Not canonical. |
| `music_agent_proxy` | Logical name, not a unit (`CANON:66`) | not present | Omission is acceptable. |
| dsh profile | **WFDJ Music** (`CANON:67`) | not present | Missing. |
| Neon roles | `wfdj_app`, `wfdj_music`, `wfdj_readonly` (`CANON:28`) | `PRD:178-180` | Match. `neon_owner` is new (`PRD:177`). |
| Neon DB env | `DATABASE_URL`, `DATABASE_URL_MUSIC`, `DATABASE_URL_READONLY` (`CANON:54`) | `PRD:144`, `PRD:180` | Match |
| Neon project | `worldfamousdj` (`CANON:52`) | not stated | Missing |
| Slack app | **WFDJ Bot** display; `wfdj-bot` internal (`CANON:49-50`) | `wfdj-bot` only (`PRD:73`) | Display name missing. |
| Slack channels | `#wfdj-ingest`, `#wfdj-grades`, `#wfdj-gen`, `#wfdj-stats`, `#wfdj-ops`, `#wfdj-brain` (`CANON:29`, `CANON:51`) | `PRD:660` (T4) and throughout | Match |
| Slack channel env keys | `SLACK_CHANNEL_INGEST`, `_GRADES`, `_GEN`, `_STATS`, `_OPS`, `_BRAIN` (`CANON:121-126`) | not present | Missing (PRD uses channel names only). |
| Slack user env keys | `SLACK_USER_BRYSON`, `SLACK_USER_GRAYSON` (`CANON:154`) | `PRD:92-93`, `PRD:660` | Match |
| Slack secret env | not in canonical | `SLACK_BOT_TOKEN`, `SLACK_APP_TOKEN`, `SLACK_SIGNING_SECRET` (`PRD:143`) | New; not canonical, not conflicting |
| Tailscale auth key env | `TAILSCALE_AUTHKEY_CONTROL`, `TAILSCALE_AUTHKEY_STUDIO` (`CANON:58`) | not present | Missing |
| RunPod template | `wfdj-pro6000-qwen-dsh` (`CANON:60`) | `PRD:272` (DDL default), `PRD:580` | Match |
| RunPod volume | `wfdj-qwen-weights` (`CANON:59`) | `PRD:508`, `PRD:581` | Match |
| GPU SKU | RTX PRO 6000 (`CANON:31`) | `PRD:273` | Match |
| Slash commands | `/music start\|stop\|status\|make [brief]\|extend`, `/review add\|next\|status`, `/goals`, `/work`, `/work add`, `/blocked`, `/checkin` (`CANON:99-113`) | `PRD:72`, `PRD:523`, `PRD:570`, `PRD:593` | Missing `/review next`, `/work add`. |
| Disk paths | `/opt/wfdj/app`, `/etc/wfdj/env`, `/etc/wfdj/gdrive-sa.json`, `/var/lib/wfdj/media`, `/var/cache/wfdj/{slack-files,exports,http}`, `/var/log/wfdj` (`CANON:25`) | `PRD:476` | **Extra**: `/var/cache/wfdj/video`. |
| Pod dirs | `/studio/{projects,renders,manuals}`, `/opt/studio/bin` (`CANON:26`) | `PRD:403` (`projects,renders,templates,samples,references,manuals`), `PRD:579` | **Extra**: templates, samples, references. `/tmp/wfdj-staging` also new. `/opt/studio/bin` absent. |
| Drive root | `WorldFamousDJ/media`, `WorldFamousDJ/datasets/v…` (`CANON:27`) | `PRD:367` (`WorldFamousDJ/media/camera_broll/`) | `datasets/v…` not present. |
| Object storage | **Not in canonical or ADR** (ADR:57 Drive only) | `r2://wfdj-media/masters/` (`PRD:367`), R2 in `PRD:143`, `PRD:650`, CP6 `PRD:557` | **Extra.** |
| Actor enum | `curator\|collaborator\|crowd\|system\|agent` (`CANON:134-136`) | `PRD:85` | Match |
| Actor id map | `wfdj-bot`, `wfdj-worker`, `wfdj-watchdog`, `qwen_dsh`, `claude:{linux_user}`, `codex:{linux_user}`, `jev` (`CANON:145-149`) | `PRD:95-96` | Match. `wfdj-pod-worker` added. Uses `claude:bryson`, `codex:bryson` (matches template). |
| Jev recipe IDs | `rerank`, `answerability`, `route`, `tool-call-gate`, `noul`, `choice`, etc. (`JEV:29-34`) | `jev.rerank_and_answerability`, `jev.explore_exploit_route`, `jev.gpu_start_gate`, `jev.tool_call_gate` (`PRD:346-351`) | **Names differ.** `gpu_start_gate` and `explore_exploit_route` are not in JEV recipes. |
| Tailscale ACL ids | Impl plan `T1–T5` (`PLAN:68`) | PRD `T1–T11` (Bryson) (`PRD:656`) | **ID collision.** |
| Timezone | `America/Chicago` (`CANON:38`) | `PRD:517` | Match |
| Hard cap | 4 h (`CANON:37`) | `PRD:282`, `PRD:515` | Match |
| Idle | 20 m, warn 5 m (`CANON:37`) | `PRD:514` | Match |

---

## 6. Jev decision engine: exact contract, scoring, and gaps

### 6.1 What the PRD specifies (`PRD:342-353`)

Version: "Jev 1.14" (`PRD:5`, `PRD:76`, `PRD:297`, `PRD:342`, `PRD:344`). Transport: HTTPS via Neon AI Gateway with `NEON_AI_GATEWAY_BASE_URL` + `NEON_AI_GATEWAY_KEY` (`PRD:344`). Model string: none. Four call sites:

| # | Call | Input (PRD) | Output (PRD) | Thresholds (PRD) | Outage behavior (PRD) |
| --- | --- | --- | --- | --- | --- |
| 1 | `jev.rerank_and_answerability` (`PRD:348`) | Brief + top 30 RRF chunks | `{"answerable_prob": 0.91, "ranked_ids": [{"id", "relevance": 0.94}]}` | Keep top 8 with `relevance >= 0.55`. If `answerable_prob < 0.35` on a library-dependent make, warn Slack before booting GPU. | FAIL-OPEN to RRF top 8 + notice to `#wfdj-brain`. |
| 2 | `jev.explore_exploit_route` (`PRD:349`) | Brief + active experiments + recent post count | `{"mode": "exploit" \| "explore", "explore_prob": 0.18, "variant_id": "..."}` | Target 15–20% exploration. | Deterministic modulo fallback: every 6th generation = explore. |
| 3 | `jev.gpu_start_gate` (`PRD:350`) | Slash context + daily spend (`cost_daily`) | `{"allow": true, "risk_score": 0.04, "reason": "valid_curator_make"}` | None numeric. | FAIL-CLOSED for automated triggers. Allow explicit human `/music start` if lock is clear. |
| 4 | `jev.tool_call_gate` (`PRD:351`) | dsh tool call (`delete_track`, `render_overwrite`, `execute_lua`) + session diff | `{"decision": "allow" \| "deny" \| "ask_human", "risk_prob": 0.82, "reason": "..."}` | None numeric. | FAIL-CLOSED (`deny`) on all destructive verbs. Post approval button to `#wfdj-ops`. |

Enforcement point for call 4: mandatory `wfdj-reaper-proxy` (`PRD:401-405`, `PRD:640`). Gated verbs: `track.delete`, `render.overwrite`, `lua.execute`, `project.clear` (`PRD:405`).

### 6.2 Scoring

- The PRD defines no scoring function, calibration, or reward rule. Outputs are probabilities in the JSON (`PRD:348-351`). Thresholds: 0.55 (keep), 0.35 (warn), explore_prob 0.18 (value, not a threshold), risk_prob 0.82 (value).
- `decision_outcomes.reward_score NUMERIC(6,3)` exists (`PRD:201`). No rule maps Slack grade or 72h score to reward.
- JEV:177 says "calibrate on your labeled grades". No calibration procedure exists in either doc.

### 6.3 Contract points that are underspecified

1. **Model pin and version.** Only `JEV:3`/`JEV:216` specify `typesafeai-jev-1-14-0`. The PRD does not. No rule for what happens when Gateway changes the model under the same name.
2. **Request envelope.** No auth header, timeout, retry count, rate limit, or max input tokens. JEV:32 says ~65K context on Jev 1.14. PRD sends 30 chunks with no size cap or truncation rule.
3. **Output validation.** No rule for malformed JSON, `ranked_ids` containing ids not in input, or missing `answerable_prob`. Unknown whether malformed output counts as an outage (fail-open/closed) or a valid denial.
4. **Recipe typing.** JEV:29 defines outputs as `choice | score | noul | box`. PRD outputs are bespoke JSON. Mapping is missing.
5. **Threshold conflict.** `JEV:217` sets `JEV_MIN_RELEVANCE=0.35`. PRD keeps items at `relevance >= 0.55` (`PRD:348`). 0.35 is used by PRD for answerability warning. Three different roles for 0.35/0.55 with no reconciliation.
6. **Candidate count conflict.** `JEV:218` sets `JEV_RERANK_CANDIDATES=40`. PRD sends top 30 RRF chunks (`PRD:348`), while the candidate fetch is K=40 (`PRD:314`, `PRD:322`).
7. **Answerability blocking.** `JEV:233` says low answerability **blocks** a blind make. PRD says **warn** before booting GPU (`PRD:348`). Gap says Jev down means **abort** make (`GAP:65`). Three rules.
8. **Explore/exploit fallback.** PRD: modulo every 6th generation (`PRD:349`). No doc specifies the counter's storage (no column in `planning_sessions` DDL `PRD:198`). Explore flag is `planning_sessions.is_exploration` (`PRD:198`) but the modulo counter source is unnamed.
9. **Explore/exploit variant selection.** `variant_id` source is `experiments` (`PRD:203`). No rule for choosing among variants or minimum N per arm beyond "N ≥ 8" (`PRD:539`).
10. **gpu_start_gate.** No budget threshold for `cost_daily`. No risk-score cutoff. No enumerated `reason` values. "Automated trigger" is undefined. Jev doc J8 is a tool-call-gate before `/music start` (`JEV:118`), not a separate recipe. PRD adds a separate recipe.
11. **Outage conflict for `/music start`.** `GAP:61` says `/music start` fails closed when Jev is down. `PRD:350` allows a human `/music start`. This is a direct contradiction of B13.
12. **Destructive-verb list conflict.** `PRD:351` lists `delete_track`, `render_overwrite`, `execute_lua`. `PRD:405` lists `track.delete`, `render.overwrite`, `lua.execute`, `project.clear`. `project.clear` is missing from `PRD:351`. Naming differs in form.
13. **ask_human flow.** PRD says post an approval button to `#wfdj-ops` (`PRD:351`). No timeout, no default on timeout, no Slack interaction handler spec. `ask` in J8 (`JEV:118`) vs `ask_human` in PRD.
14. **Session diff format.** Input to tool-call gate includes "session diff" (`PRD:351`). No schema.
15. **decision_log fields.** `JEV:179` requires `decision_log.payload = { model, answers, threshold }`. PRD `decision_log` has `candidates_json`, `chosen_option`, `jev_probabilities`, `rationale` (`PRD:200`). No `payload`, `threshold`, or `model` column. Gap B13 requires `jev_degraded=true` on `decision_log` (`GAP:63`). No such column in PRD (grep returns 0).
16. **J-series coverage.** PRD specifies only 4 call sites. Jev doc has J1–J21 (Section 1.5). Not in PRD: J3 (route before retrieve), J5 (weekly lesson worth proposing), J6 (work priority), J7 (rubric assist), J9 (model-route), J10 (idempotency gate before Drive upload), J11 (playlist review_now/defer/junk), J12 (highlight labels), J13 (accept library-worthy), J14–J17 (music loop, Phase 1), J18–J19 (learning verify), J20 (Slack route), J21 (checkin quality).
17. **Degraded retrieve.** `JEV:178` says fail open "never freeze /music". `GAP:43` says `/music make` fails closed on Jev outage. Conflict inside the docs. PRD follows GAP for tool gate and make, but for rerank it fails open, which matches GAP:63.
18. **Explicit "none" option.** `JEV:176` says always offer `none`/`unclear`/`review`. PRD explore/exploit has no abstain. Rerank has no "no answer" path beyond `answerable_prob`. Gap `JEV:183` requires a "no answer" path.
19. **Where Jev runs.** PLAN:171 says Jev client on ttt-ci and pod. PRD `:144` gives pod the Gateway key. OK, but no network path or timeout spec for pod to Gateway.

---

## 6b. Other gaps, contradictions, and unverified claims

### 6b.1 Internal PRD contradictions

- **Slack ack:** 1,500 ms (`PRD:523`) vs 3 s (`PRD:478`, `PRD:567`).
- **Stock retry backoff:** 0/15/45 s (`PRD:508`) vs gap 30/60/120 s (`GAP:73`).
- **Jev 0.35 vs 0.55** (see 6.3 item 5).
- **Migrations vs PRD DDL** (Section 7.1). PRD says migrations are the source of truth (`PRD:150`) and its own DDL is the authority (`PRD:152`).
- **Phase numbering:** PRD gates to Phase 8 (`PRD:547`), impl plan to Phase 10 (`PLAN:232-244`).
- **Reaper S2:** `PRD:480` uses "Stale Reaper `S2`" for lease TTL. `PRD:598` uses `S2` for RMVPE.
- **Official Sound gate applied to Gear 1 only?** `PRD:207` says any Gear 1 post via `clip_elements` requires `live_on_tiktok`. `PRD:458` makes the wfdj-video-prep stamp a red HOLD badge but does not block. "Hard DB publish check" (`PRD:635`) says it is a hard check. "Stamp" is not "block". Inconsistent enforcement.
- **Pod worker count vs deploy:** `PRD:73` says control services include `wfdj-video-prep` and OCR stats. ADR:91 and CANON:24 say three units.
- **Canonical T-series vs impl plan Tailscale T-series:** `PRD:656` (Bryson T1–T11) vs `PLAN:68,72` (Tailscale T1–T5). Same label, different meaning.
- **Gear 1 publish gate:** `PRD:24` says official sound must be live before Gear 1 clips are "queued". `PRD:207` says before "posting". Different gate points.
- **Relative doc links** in the Downloads copy (see top of file).

### 6b.2 Claims the PRD makes that I could not verify

- `PRD:363`: "unofficial stream ripping/scraping is explicitly rejected in `ADR.md`". ADR:175 rejects api-v2 scraping as primary. No mention of stream ripping. Misquote.
- `PRD:362-363`: `/tracks` returns `download_url` only when `downloadable: true`, "set on <10% of commercial tracks". No source in repo. UNVERIFIED.
- `PRD:375`: Whisper large-v3-turbo + WhisperX forced alignment. No doc in repo. UNVERIFIED.
- `PRD:378`: BTC chords + music21 key correlation. UNVERIFIED.
- `PRD:440`: Matchering 2.0 `matchering-cli` GPLv3. Licensing note. UNVERIFIED.
- `PRD:441`: LUFS targets and ITU-R BS.1770-4. Standard reference, UNVERIFIED in repo.
- `PRD:569` & `PRD:561`: CP table and progression table "Done When" items. Bootstrap CP1–CP10 not read. UNVERIFIED against `docs/ttt-ci-bootstrap.md` (ADR:99).
- `PRD:579-585` R-series: `dsh-reaper-mcp` (~187 tools) and `dsh-llm-qwen-local` pinned names. ADR:75-76 and PLAN:139, 151. UNVERIFIED against `docs/agent-daw-manual.md` and `docs/runpod-ops.md`.
- `PRD:382-395` theory rules: Camelot relations, tempo ratio, 82.4 Hz (E2). Math checks out; no repo doc. UNVERIFIED as music theory.
- `PRD:400`: REAPER license code `T10` at `/opt/REAPER/reaper`. Path not in canonical. UNVERIFIED.
- `PRD:517`: 01:45–02:00 drain window. Not in ADR, gap, impl plan, or canonical. Extension.
- `PRD:533`: nightly rollup at 03:00 America/Chicago on ttt-ci. Not in ADR or canonical. Extension.
- `PRD:534`: weekly Sunday 18:00 brain synthesis. Not in ADR. Extension.
- `PRD:538`, `PRD:539`, `PRD:541`: 15-post floor, N≥8, 60-post pivot. Not in ADR (ADR:29 says "until N met" without N). Extension with numbers.
- `PRD:14-16` / `PRD:609-617`: festival timeline. Market claims, not checked. Out of audit scope.
- `PRD:30`: Fish56Octagon example. Not verified.
- `PRD:2 "5-Sound Ready Buffer"` (`PRD:26`): ADR does not mention. Extension.

### 6b.3 Things the PRD says are "locked" that are not in ADR

- Official Sound gate (`PRD:24`, `PRD:207`). ADR:31 is manual TikTok tap only.
- 5-sound buffer (`PRD:26`).
- Pre-release distribution gate (`PRD:24`).
- Gear 1 / Gear 2 vocabulary (`PRD:19-20`). ADR:23 and ADR:30 do not use it.
- `official_sounds`, `clip_elements`, `releases`, `posts`, `post_stat_snapshots`, `post_scores` DDL (`PRD:206-211`). ADR lists them (`ADR:136`) without DDL.
- Pop sprint thresholds (`PRD:540`): 2.5× save_share_per_view, `views >= 1,000`. ADR says KPI but no threshold.

---

## 7. Migration DDL vs PRD DDL

### 7.1 Verified mismatches (`migrations/` vs `PRD` §4)

| Object | Migration (file:line) | PRD (line) | Mismatch |
| --- | --- | --- | --- |
| `actor_type` enum | `0001_extensions_and_enums.sql:14-20` (curator, collaborator, crowd, system, agent) | `PRD:85`, `PRD:161` | **Match** |
| `commercial_track` enum | `0001:120-125` (research_only, commercial_clear, unknown) | `PRD:169` | Match values. Default `unknown` in `0002:83`, `0003:21`, `0005:22`. Matches PRD defaults. |
| `job_status` enum | `0001:108-115` (pending, claimed, running, succeeded, failed, cancelled) | `PRD:171` (queued, claimed, running, succeeded, failed, dead_letter, canceled) | **Mismatch.** Default `pending` vs `queued`. No `dead_letter`. Spelling `cancelled` vs `canceled`. |
| `progression_status` enum | `0010_progression_pipeline.sql:5-17` (captured, ingested, awaiting_grades, scored, indexed, in_library, ready_to_create, created_from, rejected) | `PRD:162-164` (discovered, in_review, pending_curator, in_library, rejected, archived) | **Mismatch.** Only `in_library` and `rejected` in common. Default `captured` (`0010:176`) vs `discovered`. |
| `hydration_status` enum | not found in `migrations/` | `PRD:165-167` | **Missing from migrations.** |
| `gpu_session_status` enum | `0009_gpu_sessions.sql:5-13` (starting, on, stopping, off, failed) lowercase | `PRD:170` uppercase incl. DRAINING, ERROR, ORPHAN_KILLED | **Mismatch** |
| `gpu_stop_reason` | `0009:15-22` (manual, idle, hard_cap, nightly_force, health_fail, error) | `PRD:284` comment (manual_stop, idle_20m, hard_cap_4h, force_0200_cst, health_timeout, orphan_reconcile) | **Mismatch** |
| `gpu_sessions` columns | `0009:29-48`: `pod_id`, `template_id`, `gpu_type`, `started_by_slack_user`, `idle_minutes`, `hard_cap_minutes`, `endpoint_base_url`, `meta` | `PRD:269-287`: `runpod_pod_id`, `template_name`, `gpu_sku`, `started_by_actor_type/id`, `vllm_ready_at`, `reaper_ready_at`, `hard_cap_at`, `hourly_rate_usd` | **Mismatch.** |
| Single-active index (B1) | not present | `PRD:289-291` | **B1 not in migrations.** |
| `jobs` table | `0007_slack_jobs_exports.sql:65-82`: `job_type` free text, `run_on`, `run_after`, `error_message` | `PRD:241-265`: `queue_name`, CHECK job_type list, `auto_boot_gpu`, `lease_expires_at`, `heartbeat_at`, `actor_type`, `actor_id`, `slack_channel_id` | **Mismatch.** Lease (S2) and `auto_boot_gpu` (B4, P9) absent from migrations. `grep lease_expires_at` returns nothing. |
| `embedding_registry` | `0006_lessons_embeddings.sql:51-66`: `model_id` FK → `embedding_models`, `source_table`, `source_id`, `content_hash`, `dimensions`, `qdrant_point_id`, `superseded_by`; vectors in separate table (`0006:76-77`) | `PRD:214-233`: `entity_type`, `entity_id`, `chunk_index`, `model_code`, `content_text`, `search_tsv`, `embedding VECTOR(1536)` in same table | **Mismatch.** Unique key differs (`0006:64` vs `PRD:230`). Modality enum (`0001:91` text/audio/multimodal) lacks image/pdf that PRD allows (`PRD:222`). |
| `dataset_exports` | `0007_slack_jobs_exports.sql:134` | `PRD:293` placed under 0012 | Table exists in 0007. PRD says 0012. |
| `source_events` | `0010_progression_pipeline.sql:111` | not listed in PRD `0012` row (`PRD:293`) | Omitted from PRD. ADR:136 requires it. |
| `learning_events` | `0012_learning_and_work_ledger.sql:128` | not listed in PRD (`PRD:293`) | Omitted from PRD. ADR:136 requires it. |
| `taste_snapshots` | `0012_learning_and_work_ledger.sql:186` | not listed in PRD (`PRD:293`) | Omitted from PRD. ADR:102 and ADR:136 require it. |
| `clip_elements` | `0005_owned_releases_posts.sql:59` | referenced `PRD:207`, no DDL | No DDL in PRD. |
| `judges` stub | `0008_stubs_judges_trends.sql:3` | not mentioned in PRD | Stub exists. PRD does not reference 0008 at all. |
| `rules` | `0002_genres_rules_songs.sql:53` | `PRD:185` | Field list not compared in this pass (UNVERIFIED). |
| `songs` | `0002_genres_rules_songs.sql:68` and `0010` | `PRD:191` | Structure not compared (UNVERIFIED). |
| `generations` | `0003_generations_planning_decisions.sql:14` | `PRD:199` | Structure not compared (UNVERIFIED). |
| `decision_log` | `0003:40` | `PRD:200` | Structure not compared. `payload` absent in PRD (JEV:179). |

Filename check: `migrations/` contains `0001`–`0012` plus `apply.sh` and `apply.ps1`. PRD names (`PRD:150`, `PRD:176`) match. No `0013` file exists yet.

### 7.2 Consequence

The PRD says its DDL is "the single source of truth" (`PRD:150`). Applying the PRD's DDL as written would produce a different schema from `migrations/0001–0012`. The senior auditor should pick one. ADR:136 implies migrations are the source. The PRD's DDL sections (`PRD:152-293`) should be treated as aspirational until diffed.

### 7.3 Other DDL items

- `PRD:289-291`: `CREATE UNIQUE INDEX ... ON gpu_sessions ((1)) WHERE status IN (...)`. Expression index on a constant. Unverified against Postgres. Not tested in this pass. Idiomatic form for a single-row lock is the same, but confirm before shipping.
- `PRD:316-340`: RRF SQL. Syntax reads as valid. Pre-filter (`PRD:312`: `is_active`, Camelot, `commercial_track`) is not in the SQL. Needs a join to `library_assets` that is absent.
- `PRD:504-505` / `PRD:483-501`: claim query uses `($2 || ' seconds')::interval`. Works if `$2` is integer. Not tested.
- `PRD:207` (`official_sounds`) gate is an app-level check per text. No trigger or constraint in DDL.
- `PRD:178`: append-only trigger on `feedback_events`, `decision_log`, `post_stat_snapshots`, `provenance_events` says "except status columns explicitly whitelisted". No whitelist given.

---

## 8. Priority items for the senior auditor

1. Decide PRD of record: Downloads (667 lines) vs repo `Main Stage PRD.md` (468 lines). Diff them.
2. Reconcile PRD DDL with `migrations/0001–0012` (Section 7.1). Either fix the PRD or add migrations. B1 and S2 are not in migrations today.
3. Lock Jev contract (Section 6.3): model pin, thresholds (0.35 vs 0.55), candidate count (30 vs 40), `/music start` outage rule, answerability block vs warn, decision_log fields.
4. Fix B8: enforce `research_only` / `commercial_clear` on all render egress, including Gear 1.
5. Resolve ID collisions: `S1–S11`, `T1–T11` vs `T1–T5`, `R1–R7` vs `R1–R8`, `A1–A10` vs `A2–A8`.
6. Decide the CDM phase (ADR:61) and object storage (ADR:57 vs R2).
7. Canonical names: add `wfdj-pod-worker`, `wfdj-reaper-proxy`, `wfdj-theory-check`, `wfdj-audio-qa`, `wfdj-video-prep`, `GOOGLE_GENAI_API_KEY`, `r2://wfdj-media`, `/var/cache/wfdj/video`, `neon_owner` to canonical, or rename in PRD. Rename `NEON_AI_GATEWAY_KEY` to canonical `NEON_AI_GATEWAY_TOKEN` or update canonical.
8. Add missing canonical items to PRD: `/review next`, `/work add`, `QWEN_BASE_URL_POD`, `TAILSCALE_AUTHKEY_*`, `SLACK_CHANNEL_*` env keys, `typesafeai-jev-1-14-0`, `GOOGLE_EMBEDDING_MODEL`, dsh profile `WFDJ Music`.
9. Fix S1 backoff to match gap (30/60/120 s) or update gap.
10. Fix Slack ack to 3 s everywhere (or 1.5 s everywhere).
11. Add S3 rollback to PRD CP7 (`PRD:558`).
12. Add S4 bot-disconnect monitor, S7 version pins, S6 Agent Manual 02–07 deliverable with a named owner.
13. Add B2 boot-time reconcile.
14. Specify B6 contract: optional inputs, Drive generations path, failure contract.
15. Add `jev_degraded` column to `decision_log` (B13).
16. Resolve E1–E8 vs E1–E9 (gap P2) or remove the reference; PRD has no E-IDs.
17. Confirm bootstrap CP1–CP10 content matches `docs/ttt-ci-bootstrap.md` (not read here).
18. Human TBD T1–T11: still open. B14 is open. Do not invent values.

**Unverified in this pass:** all content of `ttt-ci-bootstrap.md`, `agent-daw-manual.md`, `tailscale-acl.md`, `slack-ops.md`, `runpod-ops.md`, `rag-embeddings.md`, `learning-and-ledger.md`, `music-brain-spec.md`, `progression-pipeline.md`, `neon-ai-gateway.md`, `access-and-cli-profiles.md`; migration column-level details beyond those cited; Postgres behavior of `((1))` unique index; PRD audio/music/DSP technical claims (Section 6b.2).
