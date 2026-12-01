# Claude session handoff — World Famous DJ

**Audience:** Fresh Claude session (control plane + identity owner)  
**Date:** 2026-11-30  
**Repo:** `C:\worldfamousdj`  
**Companion archive:** [`wfdj-claude-handoff.zip`](wfdj-claude-handoff.zip) (same contents as this briefing pack)

Read this file first. Then follow **Required reading order** below before writing code or inventing IDs.

---

## What this project is

World Famous DJ (WFDJ) is a Slack-first music + ops system for **Bryson** (curator) and **Grayson** (collaborator): ingest/review tracks → rubric grades → library → later on-demand GPU generate on RunPod. Always-on control lives on Hostinger **ttt-ci**; music GPU is on-demand only. Product vision is in `Main Stage PRD.md`; **when PRD and ADR conflict, ADR wins.**

---

## Locked stack (do not reopen casually)

- **DB:** Neon Postgres + pgvector + PITR; roles intent `wfdj_app` / `wfdj_music` / `wfdj_readonly`
- **AI Gateway / decisions:** Neon AI Gateway → **Jev 1.14** (gates/rerank/tool-gate; not a generator)
- **Embeddings:** Google **`gemini-embedding-2`** @ **1536** (DB seed code `gemini-embedding-2-1536`)
- **Control host:** Hostinger `srv2077148` / Tailscale **`ttt-ci`** (bot + queue + watchdog + Claude/Codex remotes)
- **GPU:** RunPod **RTX PRO 6000** on-demand; network volume for weights
- **Music LLM:** **Qwen3.8-27B** official **FP8 + MTP**, ≥256K, via **vLLM** on pod
- **Agent harness:** DeepSeek Harness (**`dsh`**) on pod; REAPER via MCP/CLI tools
- **Access:** Tailscale grants/ACL + Slack membership only (no Clerk)
- **Cache:** No Redis; FS TTL under `/var/cache/wfdj`
- **Secrets:** 1Password Environment `WorldFamousDJ` → `/etc/wfdj/env`

### Grayson UX rule

**Slack slash commands only** for the music GPU (`/music start|stop|status|make|extend`). No RunPod UI, no studio Tailscale SSH, no overnight GPU (idle 20m / warn 5m / hard cap 4h + required 02:00 `America/Chicago` force-stop).

---

## Ownership split

| Owner | Owns | Does not own |
| --- | --- | --- |
| **Claude** (you) | Control plane + identity: ttt-ci bootstrap, Slack bot/queue/watchdog, RunPod lifecycle, Tailscale, secrets layout, single-active GPU + orphan reconciler, health timeout, idle/in-flight, slash 3s ack, accept≠make in control paths | Full DAW `/music make` golden path / REAPER as primary |
| **Codex** | Music + data: pod image (vLLM/dsh/REAPER), Agent Manual 02–07, make I/O, RAG retrieve + Jev client, Neon roles SQL, embeddings, `commercial_track`, library/progression | Tailscale ACL / Slack app ownership without Claude/Bryson |
| **Bryson** | Ops locks: BLOCKER TBD values, console clicks, licenses, billing/legal | Invented by agents |

---

## Doc map (paths)

| Doc | Path |
| --- | --- |
| PRD | `Main Stage PRD.md` |
| ADR (authoritative) | `docs/ADR.md` |
| Gap audit final | `docs/gap-audit-final.md` |
| Canonical names / TBD | `docs/canonical-names.md` |
| Implementation plan | `docs/impl-plan.md` |
| Access + CLI profiles | `docs/access-and-cli-profiles.md` |
| Tailscale ACL | `docs/tailscale-acl.md` |
| RunPod ops | `docs/runpod-ops.md` |
| Slack ops | `docs/slack-ops.md` |
| RAG embeddings | `docs/rag-embeddings.md` |
| Jev decisions | `docs/jev-decisions.md` |
| Agent DAW manual | `docs/agent-daw-manual.md` |
| Progression pipeline | `docs/progression-pipeline.md` |
| Learning + ledger | `docs/learning-and-ledger.md` |
| Neon AI Gateway | `docs/neon-ai-gateway.md` |
| ttt-ci bootstrap | `docs/ttt-ci-bootstrap.md` |
| Agent Manual (dsh skills) | `docs/agent-manual/` |
| Music brain (extra) | `docs/music-brain-spec.md` |
| This handoff | `HANDOFF_CLAUDE.md` (repo root) |

---

## Required reading order (before coding)

1. **This file** (`HANDOFF_CLAUDE.md`)
2. [`docs/gap-audit-final.md`](docs/gap-audit-final.md) — verdict + P0s
3. [`docs/canonical-names.md`](docs/canonical-names.md) — locked names + BLOCKER TBD
4. [`docs/ADR.md`](docs/ADR.md) — architecture locks
5. [`docs/impl-plan.md`](docs/impl-plan.md) — phases; stay in −1 / 0.5
6. Skim as needed for your spike: `access-and-cli-profiles.md`, `ttt-ci-bootstrap.md`, `tailscale-acl.md`, `slack-ops.md`, `runpod-ops.md`, `neon-ai-gateway.md`

Do **not** invent artist name, Slack IDs, Tailscale emails, Neon region, SC playlist ID, GitHub org, Helium vs personal, or REAPER license — leave placeholders / ask Bryson.

---

## Gap audit verdict

**Can we fully build from the PRD today? NO.**

| Severity | Count | Meaning |
| --- | --- | --- |
| **P0 blockers** | **14** | Close in docs/specs (Phase −1 / 0.5) before happy-path coding |
| P1 silent failures | 11 | Spec before Phase 2–3 |
| P2 contradictions | 8 | Several fixed; ADR wins remainder |
| Human TBD | 11 | Bryson-only — `canonical-names.md` §4 |

**Do not start Phase 1+ implementation** until Phase −1 closes P0s and Bryson fills BLOCKER TBD (or explicitly defers with placeholders).

**Migration ceiling (locked):** apply `0001` → **`0012`** (`0012_learning_and_work_ledger.sql`). Neon roles may land as `0013` or ops runbook — that does **not** rename the ceiling.

---

## Top P0 blockers (summary)

From [`docs/gap-audit-final.md`](docs/gap-audit-final.md):

| ID | Blocker | Claude relevance |
| --- | --- | --- |
| **B1** | No single-active GPU lock → dual pods / orphan billing | **Own** — one `gpu_sessions` ON; refuse start if ON/STARTING |
| **B2** | No orphan reconciler if ttt-ci dies mid-session | **Own** — watchdog + RunPod tag reconcile → `#wfdj-ops` |
| **B3** | `health_gate` no timeout | **Own** — `RUNPOD_HEALTH_TIMEOUT_SEC=300` |
| **B4** | Idle vs in-flight race | **Own** — pause idle while jobs `claimed\|running` |
| **B5** | accept ≠ make contradicted in places | **Own** — accept → library only; **never** enqueue GPU |
| **B6** | `/music make` I/O contract | Codex primary; already locked in gap-audit |
| **B7** | REAPER license / headless / null-audio | Bryson + Codex |
| **B8** | `commercial_track='unknown'` forever | Codex |
| **B9** | Neon roles not in migrations | Both / ops runbook or `0013` |
| **B10** | `actor_type` triple conflict | **Own** identity — migration enum + canonical map |
| **B11** | Migration ceiling inconsistent | **Own** — ceiling **0012** everywhere |
| **B12** | Dual `QWEN_BASE_URL` unspecified | **Own** — `QWEN_BASE_URL_POD` + `QWEN_BASE_URL_CONTROL` |
| **B13** | Jev outage matrix | Spec: fail-closed make/start; fail-open RRF retrieve |
| **B14** | Human/SaaS IDs missing | **Bryson only** — do not invent |

### Accept ≠ make (non-negotiable)

Rubric **accept** promotes into `library_assets` / library state only. GPU starts **only** via `/music start` or `/music make`. Never enqueue a make job on accept.

---

## Bryson TBD list (BLOCKER)

From [`docs/canonical-names.md`](docs/canonical-names.md) §4 — agents use `.env.example` placeholders only:

| # | Item |
| --- | --- |
| T1 | Artist name + TikTok / IG / YT / Mixcloud / SoundCloud handles |
| T2 | Real Tailscale login emails for owners/crew |
| T3 | Tailnet FQDN / org name if not default MagicDNS |
| T4 | Slack Team ID + Channel IDs + User IDs (Bryson/Grayson) |
| T5 | SoundCloud playlist ID for `WFDJ Review` |
| T6 | SoundCloud OAuth callback production URL / host |
| T7 | Neon region (+ AI Gateway available) |
| T8 | GitHub org ownership: personal vs On Track |
| T9 | Helium Solutions vs personal billing/legal for commercial releases |
| T10 | REAPER license purchase/seat for cloud image |
| T11 | Confirm overnight 02:00 force-stop hour OK (required; hour may move) |

---

## How to use `docs/impl-plan.md`

- Phases are **sequential gates** — do not start Phase N+1 until Phase N exit is green.
- Each phase lists deliverables, owners (Eng / Ops / both), and exit criteria.
- **Claude** = control + identity. **Codex** = music + data.
- Current focus: **Phase −1** (close P0 + TBD) then **Phase 0.5** (billing/guard specs) before Phase 0 host wipe / Phase 1 Neon happy path.
- Near-term spikes listed at end of impl-plan (single-active GPU, orphan reconciler, health timeout, Tailscale policy paste, actor map, doc drift).

---

## First concrete tasks this session (Claude / eng-owned)

Close **Phase −1 remediations that are engineering-owned**. Do **not** invent T1–T11 values.

Suggested order:

1. Confirm / fix remaining doc drift: **accept ≠ make**, migration ceiling **0012**, `QWEN_BASE_URL_*` split, `actor_type` map vs access-doc logging language.
2. Draft Phase **0.5** control specs (or tighten existing ops docs) for: single-active GPU (B1), orphan reconciler (B2), health timeout (B3), idle vs in-flight (B4), stock retry / lease TTL pointers (S1–S2).
3. Align `.env.example` + README acceptance language with ceiling **0012** and channel env keys (incl. `SLACK_CHANNEL_BRAIN`) if still drifting.
4. Leave Bryson ops checklist items as asks — Tailscale emails, Slack IDs, artist name, etc.

**Out of scope this session:** production DAW make, inventing secrets, committing real `.env`, starting Phase 1+ “full build.”

---

## Zip contents (`wfdj-claude-handoff.zip`)

Archive at repo root. Includes:

- `HANDOFF_CLAUDE.md` (this file)
- `Main Stage PRD.md`
- `README.md`
- `.env.example` (template only — **no** real secrets)
- `package.json`, `package-lock.json`, `tsconfig.json` (if present)
- `docs/**` (all markdown, including `docs/agent-manual/**`)
- `migrations/**` (SQL + `apply.sh` / `apply.ps1`)
- `src/**` (stubs)

**Excluded:** `node_modules`, `.git`, real `.env`, secrets, large binaries, agent-transcripts.

---

## Quick rules card

- ADR > PRD on conflict; gap-audit + canonical-names > older ops prose on accept/make and migration ceiling.
- Grayson = Slack slash only; no overnight GPU.
- Accept ≠ make.
- Migration ceiling = **0012**.
- Claude = control + identity; Codex = music + data.
- Never invent BLOCKER TBD.
- Re-read gap-audit + canonical-names at the start of every coding session until Phase 0.5 is closed.
