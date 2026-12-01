# Architecture Decision Record — World Famous DJ

**Status:** Locked (authoritative)  
**Date:** 2026-11-29  
**Owners:** Bryson Stevens (curator), Grayson (collaborator)  
**Supersedes:** Prior PRD assumptions that conflict with this document (custom curator app mandatory, Clerk, public crowd day-one, “no audio leaves PC”, RTX 5080, 12-piece-only build list, 50/50 crowd publish gate on day one).

When this ADR and [`Main Stage PRD.md`](../Main%20Stage%20PRD.md) disagree, **this ADR wins**.

**Build blockers / names:** [`gap-audit-final.md`](gap-audit-final.md) · [`canonical-names.md`](canonical-names.md)

---

## 1. Product / ops

| Decision | Choice |
| --- | --- |
| Collab / ingest / grading | **Slack** — no custom chat infra; no mandatory curator native app |
| Progression pipeline | **Playlist `WFDJ Review` or Slack paste/`/review add` → rubric (score + hot moments + why) → library → later `/music make`** — playlist-only poll (not hearts/Likes) — [`progression-pipeline.md`](progression-pipeline.md) |
| SoundCloud accounts | **One Artist Pro** = DJ / release identity + API app + owns playlist **`WFDJ Review`** |
| SoundCloud auto-ingest | Poll **playlist** tracks (not every heart); Slack `/review add` uses Pro token so Grayson can contribute (SC has no collab playlists) |
| Library vs create | Rubric → **`library_assets`** + mix notes + song state (**library build**). `/music make` is **separate** and reads the library |
| Flow | Playlist/add → ingest → rubric → highlights + library_assets → index → later generate |
| Access (MVP) | Tailscale grants + Slack membership only — **no Clerk** — [`tailscale-acl.md`](tailscale-acl.md) |
| Tailscale tags | `tag:wfdj-control` (ttt-ci) · `tag:wfdj-studio` (music pod) · groups owners/crew |
| Public crowd judge page | **Deferred** |
| Day-one publish gate | Slack/curator (+ collaborator) grades only until enough data; **no 50/50 crowd yet** |
| KPI Phase 1 | Saves/share efficiency + owned-sound fan videos (not raw views) |
| Exploration | ~15–20% labeled experiments; excluded from lesson proof until N met |
| Signature element | Later; schema must support it |
| TikTok | Manual tap; agent prepares draft/caption in Slack |
| MVP loop | Capture → score+why+moments → index → one generate loop → stats back to Slack |
| Partners | Bryson + Grayson |

### Day-one rubric

- Hook strength  
- Dancefloor energy  
- Brand / signature fit  
- Release-ready?  
- Overall 1–5  
- **Why we picked this** (`why_picked`)  
- **Best moments** (drops/sounds → `song_highlights` → **`library_assets`**)  
- **Mix setup notes** (how to use in a mix → `mix_setup` jsonb)  
- Intended use (`learn` / `cover_inspire` / `mix_fuel` / `skip_create`)  
- Accept / reject (accept promotes into library; does **not** auto-start GPU)  

---

## 2. Data / infra

| Decision | Choice |
| --- | --- |
| Postgres | **Neon** (new project) + PITR backups |
| AI Gateway | **Neon AI Gateway** — universal cloud-model entry (Jev + optional chat/ops models); one token/base URL — [`neon-ai-gateway.md`](neon-ai-gateway.md) |
| Neon MCP | **Neon MCP** (`mcp.neon.tech`) for coding agents managing DB/schema — **not** the LLM router; AI Gateway is |
| Media | Local disk + **Google Drive** (`WorldFamousDJ/media`, `datasets/v…`) |
| Embedding model | Google **`gemini-embedding-2`** multimodal (text, image, audio, PDF, video) @ **1536** dims (MRL) — Gateway embed catalog is separate/text |
| Vector store | **Neon pgvector only** for multimodal RAG — see [`rag-embeddings.md`](rag-embeddings.md) |
| Decision model | **Jev 1.14** via Neon AI Gateway — gates/rerank/route/tool-gate around Qwen+Claude; not a generator — [`jev-decisions.md`](jev-decisions.md) |
| CDMs (ScaleDown) | Phase 1: **Compress / Extract** (and optional Classify) for long context; same “typed task” instinct as Jev, different product — not TypeSafe |
| Small-model rule | Qwen generates music; Jev/CDM decide/filter/compress so 27B + GPU aren’t wasted on bad context |
| RAG | Embed → hybrid → **Jev rerank + answerability** (RRF fallback) → optional CDM compress → cited rows |
| Qdrant | **Deferred** — only if Neon ANN fails at scale **or** a separate audio-fingerprint matcher is added later |
| Always-on control plane | **ttt-ci** (Hostinger `srv2077148`, Tailscale `ttt-ci` / `ci-runner`) — **dedicated** to World Famous DJ after TTT/CI workloads are removed |
| ttt-ci roles | Slack bot + Neon queue + **Claude Code & Codex remotes for Bryson + Grayson** (**not** the music LLM / Qwen) |
| ttt-ci measured | **4 vCPU · ~15 GB RAM** — **enough** once CI Postgres/Docker is gone (was ~7 GB used by TTT CI at probe) |
| ttt-ci prerequisite | **Remove all TTT/CI stacks** from this host before WFDJ cutover; then rename/repurpose mentally as WFDJ control plane (hostname may stay `ttt-ci` until renamed) |
| Agent remotes | Both partners SSH/Tailscale in; agents as non-root users (`bryson`, `grayson`); tmux/`claude --bg` so sessions survive disconnect |
| Access / CLI profiles | OS users + agent identities + CLI rewrite rules — [`access-and-cli-profiles.md`](access-and-cli-profiles.md); plan: [`impl-plan.md`](impl-plan.md) |
| Pod OS user | **`studio`** owns dsh/REAPER/cli-hub; no Slack token / no RunPod API key on pod |
| Neon DB roles | `wfdj_app` (bot) · `wfdj_music` (pod) · `wfdj_readonly` (Grayson MCP) — not one shared owner URL |
| Music LLM (Activity 1) | **Qwen3.8-27B official FP8** + **MTP** + **≥256K** context — make & mix |
| Music agent harness | **DeepSeek Harness (`dsh`)** on RunPod — skills/tools/loop |
| Qwen inside dsh | **Yes** — built-in Custom OpenAI provider → `http://127.0.0.1:8000/v1`, or community **`dsh-llm-qwen-local`** / **`dsh-llm-openai-compatible`**; vLLM needs Qwen tool-call + reasoning parsers |
| REAPER inside dsh | Start from community **`dsh-reaper-mcp`** (TwelveTake ~187 tools) + our Agent Manual skill; verify on Linux pod |
| Ranking (Activity 2) | **Claude / Codex** (prose/rubric help) + **Jev** (structured probabilities for retrieve/route); humans own final grades |
| System / recursive ops (Activity 3) | **Claude / Codex** — Neon, infra, RAG plumbing, learning-loop engineering |
| GPU hosting | **On-demand only** — never leave music GPU up overnight by accident |
| GPU provider / SKU | **RunPod RTX PRO 6000** (~**$2.69/hr** Secure; Community ~**$1.69/hr** if available) — 96 GB VRAM + large host RAM for DAW/audio beside the LLM |
| Why PRO 6000 (not 4090) | FP8 + **256K** context + path to **≥100 tok/s** with MTP; host RAM for REAPER/renders; 4090 cannot hold this precision+context stack |
| Human UX | **Slack slash commands** (`/music start\|stop\|status\|make\|extend`) — Grayson never uses RunPod UI |
| Idle / billing guards | Default **20 min** idle → auto-stop; **5 min** warning; **4 h** hard cap; **required** 02:00 `America/Chicago` force-stop |
| Audio egress | Audio **can leave** the machine (old constraint revoked) |
| Commercial music | Dual-track — research models OK for learning; releases only from commercial-clear tools |
| Fine-tune-ready | Neon exports → versioned Drive packages with manifests (`preferences`, `accept_reject`, `audio_pairs`, `lesson_outcomes`) |
| Queue | Neon-backed on ttt-ci; `/music make` → ensure session ON → Qwen on pod → Drive + Slack → idle watchdog |
| Ownership | Personal Neon + GitHub |
| Secrets | 1Password vault/env `WorldFamousDJ` → `/etc/wfdj/env` (`0640` `root:wfdj`); Drive SA JSON at `/etc/wfdj/gdrive-sa.json`; GitHub Actions secrets only if CI deploy |
| Cache (MVP) | **No Redis** — Neon durable state; `/var/cache/wfdj/{slack-files,exports,http}` with TTL; model weights on **RunPod network volume only** |
| Process model | systemd `wfdj-bot` / `wfdj-worker` / `wfdj-watchdog` as user `wfdj` |
| ttt-ci software | Node 20, git, psql, curl, jq, tmux, Claude Code + Codex CLIs — **no** Docker/Postgres/vLLM/Qdrant on this host (MVP) |
| RAG runbook | [`rag-embeddings.md`](rag-embeddings.md) (E1–E9) |
| Disk layout | `/opt/wfdj/app`, `/var/lib/wfdj/media`, `/var/cache/wfdj`, `/etc/wfdj/` |
| Local `bryson-pc` (5060 Ti 16GB) | Optional light peer — **not** primary music LLM host for locked FP8+256K stack |
| Inference runtime on pod | **vLLM** serving official FP8 + MTP; `max_model_len ≥ 262144` |
| DAW control | **REAPER** via ReaScript bridge + CLI/MCP tools registered as **dsh plugins** (CLI-Anything-style `--json` OK underneath) — [`agent-daw-manual.md`](agent-daw-manual.md) |
| Agent understanding | Day-1 **Agent Manual** loaded as **dsh skills** + Neon RAG/`playbooks`; dsh invokes skills/tools — we still author the REAPER content |
| Bootstrap runbook | [`ttt-ci-bootstrap.md`](ttt-ci-bootstrap.md) (CP1–CP10) |
| Recursive learning | Close loop: decisions → outcomes → lesson_applications → lessons → RAG → next act; decay/contradictions monthly |
| Work ledger | `goals` / `initiatives` / `work_items` / check-ins — Slack `/goals` `/work` `/checkin` |
| Related registers | open_questions, ship_calendar, ops_incidents, cost_daily, playbooks, taste_snapshots — [`learning-and-ledger.md`](learning-and-ledger.md) |

### On-demand music job wiring (RunPod ↔ ttt-ci)

```
/music start | /music make     (Slack — Bryson or Grayson)
        │
        ▼
ttt-ci: Slack bot + Neon queue + idle_watchdog
        │  RunPod API: start PRO 6000 + network volume (weights)
        ▼
RunPod pod:
        vLLM ←── DeepSeek Harness (dsh)  ←── skills + REAPER tools
        Qwen3.8-27B FP8+MTP (≥256K)
        REAPER + ReaScript bridge
        │  Neon HTTPS · Drive uploads · optional Tailscale
        ▼
#wfdj-gen candidate  →  idle/hard-cap/stop  →  GPU OFF (billing stopped)
```

**Split:** `dsh` = agent loop (skills/tools/scripts). `vLLM` = weights. `cli-anything-reaper` / MCP = DAW verbs. ttt-ci Slack/`/music`/idle = still ours.

Full build lists: [`runpod-ops.md`](runpod-ops.md) (R1–R7) · [`ttt-ci-bootstrap.md`](ttt-ci-bootstrap.md) (CP1–CP10) · [`agent-daw-manual.md`](agent-daw-manual.md).

**Cost discipline:** GPU compute only while a `gpu_sessions` row is ON. Network volume may persist; **never** leave PRO 6000 running overnight without activity.

**Ops discipline:** secrets only via 1Password→`/etc/wfdj/env`; temp caches TTL’d; VPS loss recoverable from Neon PITR + Drive + GitHub + re-inject secrets.

---

## 3. Schema principles (Phase 0)

Must include (stubs allowed where marked deferred):

`generations`, `feedback_events`, `planning_sessions`, `decision_log`, `decision_outcomes`, `experiments` (+ variants/assignments), embeddings / `embedding_registry`, `owned_elements` (+ versions), `official_sounds`, `clip_elements`, `releases`, `posts`, `post_stat_snapshots`, `post_scores`, `lessons`, `lesson_evidence`, `learning_events`, `lesson_applications`, `learning_contradictions`, `playbooks`, `taste_snapshots`, `goals`, `initiatives`, `work_items`, `work_checkins`, `open_questions`, `ship_calendar_entries`, `ops_incidents`, `cost_daily`, `songs` (+ `progression_status`, analysis children), `song_highlights`, **`library_assets`**, `source_events`, `soundcloud_accounts`, `soundcloud_playlist_tracks`, `genres` / `genre_cards` / `genre_bridges`, `rules`, judges deferred or stub, trend/shopping can be stub, `provenance_events`, `collab_events`, `learning_metrics_daily`, `dataset_exports`, Slack ingest tables as needed. Migration ceiling: **`0012`**.

**Append-only:** `feedback_events`, `decision_log`, snapshots, provenance.  
**Training purity:** curator vs crowd never mixed (`actor_type` enum + map in [`canonical-names.md`](canonical-names.md)).

See [`music-brain-spec.md`](music-brain-spec.md) and `migrations/`.

---

## 4. Consequences

- Human UI is Slack; investment goes into bot + Neon + workers, not a mobile app.  
- Crowd product and dual-gate ranking wait until curator data volume justifies them.  
- GPU cost stays bursty (RunPod on-demand only); VPS stays cheap and always on.  
- One music LLM (Qwen 27B); Claude/Codex own ranking + system ops — not three competing brains.  
- Research vs commercial model paths must be tagged in provenance so releases stay clear.  
- Multimodal knowledge (including audio clips from library) lives in Neon via Gemini embeddings; Qdrant is not part of the default path.

---

## 5. Explicitly rejected (for now)

- Clerk / public auth product for MVP  
- Mandatory curator native app  
- Custom chat infrastructure  
- Day-one public crowd judge + 50/50 publish gate  
- “No audio leaves PC”  
- Always-on GPU cloud for Qwen — too expensive; idle watchdog mandatory  
- Community 4090 as primary for locked FP8+256K+≥100 tok/s path (insufficient for that stack)  
- Qwen Flash as primary music agent (worse tool-calling than 27B on current benches)  
- Vast.ai as primary (cheaper sometimes, worse for automated queue reliability)  
- Mixing curator and crowd rows in fine-tune extracts  
- Using Claude/Codex as the primary music-making agent (refusal / policy mismatch)  
- Requiring Grayson to use RunPod console or SSH for music sessions  
- Redis/Valkey on ttt-ci for MVP queue/cache  
- Docker or local Postgres on ttt-ci after TTT wipe (MVP)  
- Storing Qwen weights on the VPS  
- Committing `.env` / Drive SA JSON / RunPod keys to git  
- Assuming SoundCloud pushes like-webhooks (must poll)  
- Unofficial SoundCloud `api-v2` scraping as the primary path (Artist Pro official API first)  
- Qdrant as default multimodal store while Neon already holds entities + citations  
- Text-only embeddings when the product needs photos/sounds/docs in one space  
- Treating Jev as a chat/music generator (it is a **decision** model only)  
- Shipping RAG without Jev rerank in the initial plan (RRF is fallback, not the design center)  
- Confusing ScaleDown **CDM** products with Jev, or with the community “causal CDM” nickname for Jev’s architecture  
- Asking Jev to pick illegal music moves (theory/`rules` filter candidates first)  
- Calling **Neon MCP** the universal AI gateway — MCP manages Neon; **AI Gateway** routes models  
- Routing music **Qwen** through Neon AI Gateway instead of on-pod vLLM  
- GUI/screenshot agents as primary REAPER control  
- Shipping first DAW make without Agent Manual + dsh/REAPER golden path  
- Building a custom music agent loop when **DeepSeek Harness** already provides skills/tools (use dsh; keep WFDJ only for Slack/GPU/Neon/REAPER plugins)  

---

## 6. Amendments Applied (2026-12-01)

The following twelve amendments from [`WFDJ-PRD.md`](../WFDJ-PRD.md) §19 supersede or clarify the original 2026-11-29 ADR locks above. Where this section and §§1–5 conflict, this section and `WFDJ-PRD.md` v2.1 win.

| # | Original ADR Lock | Amendment (v2.1) | Status |
| --- | --- | --- | --- |
| **1** | Media = Google Drive with a service-account JSON | Switch primary `MediaStore` to **Cloudflare R2** (`wfdj-media` + `wfdj-private`) with short-lived presigned URLs (resolves Business Starter 30 GB / no-Shared-Drive trap, removes standing pod credentials, protects Slack Free's 5 GB file cap). Optional `gdrive` adapter retained for portability. | **DECIDED 2026-12-01** (OQ-01) |
| **2** | Secrets at `/etc/wfdj/env` (`0640 root:wfdj`) | Four per-service files (`/etc/wfdj/{bot,worker,watchdog,alert}.env`, `0600 root:root`), rendered by static `/usr/local/sbin/wfdj-render-env` (`0755 root:root` outside `/opt/wfdj/releases`). `/etc/wfdj/env` kept as a comment-only marker file. | **Applied** (security fix) |
| **3** | Start from community `dsh-reaper-mcp`; `cli-anything-reaper` | Neither exists as described; wrap a vetted, vendored, stripped open-source REAPER MCP server behind our own `wfdj-reaper-proxy` (F-016 CI-verified, zero Lua/shell/path tools). | **DECIDED 2026-12-01** (OQ-21) |
| **4** | `QWEN_BASE_URL_CONTROL` and control→studio `:8000` grant | Retired and removed. vLLM binds to `127.0.0.1:8000` only; readiness is reported via Neon. | **Applied** (security fix) |
| **5** | Migration ceiling `0012` | Frozen Phase 0 base stays `0001`–`0012`; forward migrations **`0013`–`0018`** added with checksummed runner (`migrations/run-migrations.ts`). | **Applied** |
| **6** | Jev via Neon AI Gateway | Kept as default; `JevClient` is provider-agnostic so another provider is a config change + amendment if `A-06` fails. | **Default kept** |
| **7** | Three systemd units under single user `wfdj` | Three separate nologin service UIDs: **`wfdj-bot`**, **`wfdj-worker`**, **`wfdj-watchdog`** (shared group `wfdj-media`). | **DECIDED 2026-12-01** (OQ-19) |
| **8** | `ttt-ci` software list | Add `ffmpeg` (`libass`), `fonts-dejavu-core`, `age`, and `op` (1Password CLI ≥ 2.41). | **Applied** |
| **9** | Gap-audit B13 (fail closed on Jev outage for start and make) | Deterministic guards for GPU start (no Jev start gate); curator-only confirm override for make on Jev outage. | **Applied as default** (OQ-10) |
| **10** | Single-threaded `wfdj-worker` | Lane-bounded concurrency (**2 interactive + 1 batch + independent 1 s `tool_gate_requests` loop**) plus `gpu_start`, `hydrate_track`, `deliver_generation` job types. | **DECIDED 2026-12-01** |
| **11** | CI deferred to Scale (`SC12`) | Minimal GitHub Actions CI moved into MVP (`typecheck`, `build`, tests, PG16/`pgvector` `0001`–`0018` + role/RLS tests, Python `pytest`/`ruff`, `DAW7` parity, F-016 vendored MCP tool audit). | **DECIDED 2026-12-01** |
| **12** | Two-UID pod + Surge XT/Matchering baseline | **3-UID pod isolation** (`wfdjsvc`, `reaperd`, `studio`) + bass-music DAW/mastering/audio-critic depth (Vital/LSP/Airwindows eval in `SP-REAPER`, per-lane LUFS targets, `Dubstep_140` kick+snare sidechain, Phrygian/D1/legato theory rules, extended DAW verbs, quantitative draft audio-critic turn). | **DECIDED 2026-12-01** |

