# World Famous DJ — implementation plan (v0)

**Status:** Planning skeleton from locked ADR/PRD + gap audit.  
**Rule:** ADR wins conflicts. Grayson UX = Slack slash only. No overnight GPU.  
**Required reading before implement:** [`gap-audit-final.md`](gap-audit-final.md) · [`canonical-names.md`](canonical-names.md)

**Granular foundation:** [`access-and-cli-profiles.md`](access-and-cli-profiles.md)  
**Also:** [`ttt-ci-bootstrap.md`](ttt-ci-bootstrap.md), [`runpod-ops.md`](runpod-ops.md), [`neon-ai-gateway.md`](neon-ai-gateway.md), [`agent-daw-manual.md`](agent-daw-manual.md), [`progression-pipeline.md`](progression-pipeline.md), [`rag-embeddings.md`](rag-embeddings.md), [`jev-decisions.md`](jev-decisions.md), [`learning-and-ledger.md`](learning-and-ledger.md), [`tailscale-acl.md`](tailscale-acl.md), [`slack-ops.md`](slack-ops.md).

---

## How to use this plan

- Phases are **sequential gates** — do not start Phase N+1 until Phase N acceptance is green.  
- Each phase lists **deliverables**, **owners** (Eng / Bryson ops / both), and **exit criteria**.  
- “Eng” = code in this repo + pod image. “Ops” = Neon/Slack/1Password/RunPod console clicks.  
- **Claude** owns control + identity. **Codex** owns music + data. Both re-verify gap-audit + canonical-names each session.

---

## Phase −1 — Close gap-audit P0 + lock canonical TBD

**Goal:** Docs and human TBDs no longer block a faithful build.

| Task | Owner | Notes |
| --- | --- | --- |
| Merge P0s from [`gap-audit-final.md`](gap-audit-final.md) into this plan | Eng | Done in v0 update |
| Fix doc contradictions (accept≠make, migration **0012**, SC playlist-only, `dataset_exports`, E1–E9) | Eng | ADR wins |
| Bryson fills BLOCKER TBD in [`canonical-names.md`](canonical-names.md) (artist, Slack/TS IDs, Neon region, SC playlist, GitHub org, Helium vs personal, REAPER license) | Ops | Cannot invent |
| Lock overnight **02:00** force-stop as required | Ops/Eng | Confirm hour OK |
| Agree Neon roles via `0013` vs ops SQL runbook | Both | Before pod `DATABASE_URL_MUSIC` |

**Exit:** All P0 rows have an owner + remediation; TBD table has values or explicit “defer with placeholder”; Claude/Codex handoff section acknowledged.

---

## Phase 0.5 — Spec remediations that must exist before coding happy path

**Goal:** Design/spec the silent-failure and billing guards so Phase 2–3 don’t ship orphans.

| Task | Owner | Notes |
| --- | --- | --- |
| Single-active GPU lock + orphan reconciler design | Eng (Claude) | gap B1–B2 |
| `health_gate` timeout + stock retry N | Eng | B3, S1 |
| Idle vs in-flight race rules | Eng | B4 |
| Worker lease TTL | Eng | S2 |
| `/music make` I/O contract (documented) | Eng (Codex) | B6 — already in gap-audit |
| Jev outage matrix (fail-closed make / fail-open retrieve) | Eng | B13 |
| Neon roles SQL/runbook | Eng/Ops | B9 |
| `commercial_track` enforcement rules | Eng | B8 |
| Deploy rollback note in bootstrap CP7 | Eng | S3 |
| Bot disconnect / heartbeat approach | Eng | S4 |

**Exit:** Specs accepted in gap-audit + this phase checklist green; no dual-pod path left unspecified.

---

## Phase 0 — Control plane identity & secrets

**Goal:** ttt-ci is a clean WFDJ host with correct users and zero secret sprawl.

| Task | Owner | Notes |
| --- | --- | --- |
| Wipe TTT/CI Docker/Postgres/runners | Ops | Free RAM/disk |
| Create users `wfdj`, `bryson`, `grayson` + groups `wfdj`, `wfdj-deploy`, `wfdj-media` | Ops | [`access-and-cli-profiles.md`](access-and-cli-profiles.md) §2.1 |
| Disk layout `/opt/wfdj` `/etc/wfdj` `/var/lib/wfdj` `/var/cache/wfdj` | Ops | bootstrap §3 |
| 1Password `WorldFamousDJ` + inject `/etc/wfdj/env` (item titles in canonical-names) | Ops | Gateway + DB splits + Slack |
| Apply Tailscale grants + tags ([`tailscale-acl.md`](tailscale-acl.md)); `AUTHKEY_CONTROL` + `AUTHKEY_STUDIO` | Ops | T1–T5; crew≠studio; control→`:8000` |
| Packages: Node 20, git, psql, jq, tmux, Claude, Codex | Ops | bootstrap §2 |
| Verify `grayson` cannot read RunPod key file | Eng | acceptance A2 |

**Exit:** Tailscale T1–T5; SSH works for both humans on control; `wfdj` can read env; Grayson denied billing secrets + studio Tailscale.

---

## Phase 1 — Neon + Gateway + schema

**Goal:** Source of truth + AI Gateway live; migrations applied through **0012**.

| Task | Owner | Notes |
| --- | --- | --- |
| Neon project `worldfamousdj` + PITR + region with AI Gateway | Ops | prepaid credits; region from TBD |
| Roles `wfdj_app`, `wfdj_music`, `wfdj_readonly` + env URL split | Ops/Eng | B9; access §5 |
| Migrations `0001`→`0012` | Eng | Ceiling locked |
| Actor map uses migration enum only | Eng | B10 / canonical-names |
| `NEON_AI_GATEWAY_*` smoke → Jev ping | Eng | [`neon-ai-gateway.md`](neon-ai-gateway.md) |
| Neon MCP for Bryson (broader) / Grayson (`readonly`) | Ops | coding agents only |

**Exit:** `psql` as `wfdj_app` OK; Jev HTTP 200; music role cannot DROP; schema through 0012.

---

## Phase 2 — Slack bot + queue skeleton

**Goal:** Always-on bot/worker/watchdog without GPU.

| Task | Owner | Notes |
| --- | --- | --- |
| Slack app **WFDJ Bot** Socket Mode + **full slash set** | Ops/Eng | [`slack-ops.md`](slack-ops.md); canonical-names |
| 3s ack on all slash; async handlers | Eng | control audit |
| Channels including `#wfdj-brain` | Ops | `SLACK_CHANNEL_*` |
| systemd `wfdj-bot` `wfdj-worker` `wfdj-watchdog` as user `wfdj` | Eng | |
| Neon job queue + **lease TTL** | Eng | S2 |
| `/music status` → OFF; **accept never enqueues make** | Eng | B5 |
| Cache TTL cron | Eng | bootstrap §6 |
| Heartbeat / bot disconnect alert | Eng | S4 |

**Exit:** CP smoke from bootstrap; slash commands respond; no pod required; accept≠make tested.

---

## Phase 3 — RunPod lifecycle

**Goal:** Start/stop PRO 6000 from Slack; idle + hard cap + no orphans.

| Task | Owner | Notes |
| --- | --- | --- |
| `runpod_client` + template + network volume `wfdj-qwen-weights` | Eng/Ops | [`runpod-ops.md`](runpod-ops.md) |
| **Single-active GPU** + **orphan reconciler** | Eng | B1–B2 |
| `gpu_sessions` + actor fields | Eng | |
| `/music start\|stop\|status` | Eng | |
| Idle 20m / warn 5m / hard cap 4h; **pause idle while jobs running** | Eng | B4 |
| Health gate + **timeout 300s** + stock retry 3 | Eng | B3, S1 |
| Overnight **02:00** force-stop required | Eng | P2 lock |
| `QWEN_BASE_URL_CONTROL` for health; pod strip secrets | Eng | B12; A3 |
| Logical music proxy = worker client (no extra unit) | Eng | P2 |

**Exit:** Grayson can start/stop from Slack; dual-pod impossible; overnight leave auto-stops.

---

## Phase 4 — Pod studio image (Qwen + dsh)

**Goal:** Music agent loop boots with Qwen; no full DAW make yet.

| Task | Owner | Notes |
| --- | --- | --- |
| Image: vLLM Qwen3.8-27B FP8+MTP ≥256K + parsers | Eng (Codex) | |
| OS user `studio`; dirs `/studio/{projects,renders,manuals}` | Eng | access §2.2 |
| **REAPER** license + headless + null audio | Ops/Eng | B7 |
| Install **dsh** + pins + `dsh-llm-qwen-local` | Eng | S7 |
| `QWEN_BASE_URL_POD` + `DATABASE_URL_MUSIC` + Gateway for Jev | Eng | |
| `/music make` stub → dsh job → Slack “ok” text | Eng | I/O contract B6 |

**Exit:** On-pod Qwen tool-call smoke; dsh session survives; stop still works.

---

## Phase 5 — CLI-Anything / MCP DAW surface

**Goal:** Rewritten REAPER verbs available to dsh with path jail + schemas.

| Task | Owner | Notes |
| --- | --- | --- |
| Evaluate `dsh-reaper-mcp` on Linux pod | Eng | primary |
| If needed: generate/contribute `cli-anything-reaper` | Eng | CLI-Anything SOP |
| Commit `tools/schemas/reaper.json` + version pins | Eng | S7 |
| Build `wfdj-reaper` wrapper (path jail, audit, --json) | Eng | R1–R8 |
| Agent Manual **02–07** stubs + install as dsh skills | Eng | S6 |
| MTP/OOM playbook in manual 08 | Eng | S5 |
| Dual smoke: MCP tool + CLI `--json` | Eng | A4–A5 |

**Exit:** Inspect project / add track / undo via agent tools; path escape fails; manuals 00–09 present.

---

## Phase 6 — Jev gates + RAG retrieve

**Goal:** Cheap decisions protect GPU; library context cited.

| Task | Owner | Notes |
| --- | --- | --- |
| Jev client via Gateway on ttt-ci + pod | Eng | |
| Outage matrix: fail-closed make/start; RRF fallback retrieve | Eng | B13 |
| Tool-call-gate on destructive REAPER verbs | Eng | A6 |
| Gemini embedding pipeline → pgvector (`gemini-embedding-2` → seed `…-1536`) | Eng | S11 |
| Hybrid retrieve → Jev rerank → citations (replace stub) | Eng | |
| `index_failed` / failed index hygiene | Eng | S10 |
| Gateway credit low alert → `#wfdj-ops` | Eng | S11 |

**Exit:** E1–E9 + Jev acceptances; denied tools logged; degraded flag when Jev down.

---

## Phase 7 — Progression pipeline (review → library)

**Goal:** Capture path separate from make.

| Task | Owner | Notes |
| --- | --- | --- |
| Artist Pro + `WFDJ Review` playlist (ID from Bryson) | Ops | TBD |
| `/review add` dual-write + poll/score → `library_assets` | Eng | SC refresh token job |
| Rubric grades → Neon; **no** auto `/music make` | Eng | B5 |
| Accept without moments → warn, still library | Eng | gap note |
| SC OAuth callback host | Ops | TBD |

**Exit:** P-series green; library grows without spinning GPU.

---

## Phase 8 — First real `/music make` (golden path)

**Goal:** One end-to-end track path with REAPER render + Drive + Slack.

| Task | Owner | Notes |
| --- | --- | --- |
| Make job per I/O contract (retrieve → plan → dsh → REAPER → render) | Eng | B6 |
| **`commercial_track` must be set** before egress (`research_only` \| `commercial_clear`) | Eng | B8 |
| Drive egress: pod `studio` uploads renders | Eng | S8 |
| Slack link in `#wfdj-gen` | Eng | |
| Work ledger + lessons hooks; planning↔work link | Eng | S9; [`learning-and-ledger.md`](learning-and-ledger.md) |

**Exit:** A6 golden path from agent-daw-manual; human grades result; no `unknown` commercial on shipped artifacts.

---

## Phase 9 — Claude/Codex ops profiles (harden)

**Goal:** Humans’ coding agents correctly scoped.

| Task | Owner | Notes |
| --- | --- | --- |
| Per-user Claude/Codex config + Neon MCP scopes | Ops | access §6.2 |
| Ops skills in repo (migrate help, ranking, no DAW make) | Eng | |
| Confirm Claude cannot start GPU except via queue/bot | Eng | A8 |
| Deploy rollback practiced once | Ops/Eng | S3 |

**Exit:** Both partners productive on ttt-ci without secret bleed.

---

## Phase 10 — Learning loop + polish

**Goal:** Recursive improvement + cost hygiene.

| Task | Owner | Notes |
| --- | --- | --- |
| Goals/work items/blockers UX in Slack | Eng | |
| Fine-tune export packages to Drive (`dataset_exports`) | Eng | |
| CDM Compress/Extract Phase 1 (optional) | Eng | |
| Cost dashboards from `gpu_sessions` + orphan metrics | Eng | |
| lesson_applications dual-cite hygiene | Eng | data audit |

**Exit:** L-series; weekly lesson visible in retrieve.

---

## Dependency graph (short)

```
P−1 gap P0 + TBD
 └─ P0.5 billing/guards specs
     └─ P0 users/secrets
         └─ P1 Neon/Gateway (→0012)
             └─ P2 Slack/queue
                 └─ P3 RunPod lifecycle (single-active + orphan)
                     └─ P4 Qwen+dsh image (+ REAPER license)
                         └─ P5 CLI/MCP rewrite + manuals 02–07
                             ├─ P6 Jev+RAG
                             │   └─ P8 /music make golden
                             └─ P7 review→library (can parallel P5–P6)
 P9 Claude profiles (after P1; harden after P3)
 P10 learning polish (after P8)
```

---

## Near-term “start shaping” focus (next eng spikes)

1. **Close Phase −1** — Bryson TBD + contradiction pass (this doc set).  
2. **Phase 0.5 specs** — single-active GPU, orphan reconciler, health timeout, make I/O, Jev matrix.  
3. **Tailscale policy** — paste/adapt grants from [`tailscale-acl.md`](tailscale-acl.md); real emails; tag `ttt-ci`; ephemeral studio auth key in 1P.  
4. **User/ACL script** for ttt-ci (idempotent) + ufw on `tailscale0`.  
5. **Neon role SQL** + Gateway smoke script + `DATABASE_URL_*` split.  
6. **Wrapper prototype** `wfdj-reaper` path jail + schema dump (even before full MCP).  
7. **Pod Dockerfile/template** skeleton: `studio` user + dsh + vLLM + `tailscale up` on start.  
8. **Actor map** — migration enum only; fix access-doc logging to match canonical-names.  
9. **Fix remaining doc drift** if any accept≠make / migration ceiling leftovers.

Do not implement production DAW make before P0–P5 gates **and** Phase −1/0.5 exit.
