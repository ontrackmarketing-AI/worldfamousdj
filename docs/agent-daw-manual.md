> [!NOTE]
> Superseded on conflicts by WFDJ-PRD.md v2.1 and docs/impl-plan.md.

# Day-1 agent DAW manual — REAPER + CLI-Anything

**Goal:** From day one, Qwen (and Claude/Codex for ops) must not only *call* REAPER — they must **fully understand how to use it**: inspect state, plan legal moves, execute tools, verify renders, undo mistakes. That requires a **full agent manual** + a **machine-native control surface**, not screenshots/clicks.

**Locked approach:**

1. **Agent loop / skills / tool invocation:** **DeepSeek Harness (`dsh`)** on the music pod — this is what knows which skill/tool to run (not a hand-rolled loop).  
2. **Model behind dsh:** local **vLLM → Qwen3.8-27B** (OpenAI-compatible adapter in dsh).  
3. **DAW verbs:** REAPER **ReaScript bridge** + CLI-Anything-style `cli-anything-reaper --json` (or MCP) registered as **dsh plugins/tools**.  
4. **Understanding layer:** Day-1 **Agent Manual** as **dsh skills** + Neon RAG/`playbooks`.  
5. **Guards:** Theory `rules` + **Jev** tool-call-gate; ttt-ci still owns Slack `/music` + idle GPU stop.

**Yes — skills/scripts/tool choice is dsh’s job.** We still author REAPER tools + manuals; we do **not** rebuild Claude-Code-like plumbing ourselves.

Companion: [`access-and-cli-profiles.md`](access-and-cli-profiles.md) (CLI rewrite + users), [`impl-plan.md`](impl-plan.md), [`jev-decisions.md`](jev-decisions.md), [`runpod-ops.md`](runpod-ops.md), [`learning-and-ledger.md`](learning-and-ledger.md).

---

## 0. Research: Can Qwen live *inside* DeepSeek Harness?

**Yes.** Confirmed paths (community + official):

| Path | What | Fit for WFDJ |
| --- | --- | --- |
| **Built-in Custom model API** | Settings → Models → Custom → OpenAI Chat Completions → `http://127.0.0.1:8000/v1` + Fetch models | **Easiest** — no extra plugin |
| **`dsh-llm-qwen-local`** ([QiE2035](https://github.com/QiE2035/dsh-llm-qwen-local)) | Adapter aimed at **local Qwen3.8-27B on vLLM**; reasoning + tool-call knobs | **Preferred named plugin** for our stack |
| **`dsh-llm-openai-compatible`** ([cqnxnzg](https://github.com/cqnxnzg/dsh-llm-openai-compatible)) | Universal “plug” for any OpenAI-compatible endpoint (vLLM / Ollama / OpenRouter) | Good fallback |
| **`dsh-llm-qwen`** ([QvShui](https://github.com/QvShui/dsh-llm-qwen)) | **DashScope cloud** Qwen API (not our self-hosted FP8 pod) | Skip for music GPU path |

**Required vLLM flags** (from `dsh-llm-qwen-local` docs):  
`--reasoning-parser qwen3` · `--enable-auto-tool-choice --tool-call-parser qwen3_coder` · `--max-model-len 262144` (or higher).

### Plugin ecosystem (what people already built)

Markets: [dsh-market](https://dshmarket.com) / [dshfind](https://dshfind.com) — **thousands** of community plugins (indexes claim 10k+). Relevant buckets:

| Area | Examples | Notes |
| --- | --- | --- |
| **LLM / OpenAI-compatible** | 100+ tags: local vLLM, Qwen, gateways, vision bridges | Use for model wiring |
| **REAPER / DAW** | **[`dsh-reaper-mcp`](https://github.com/Luke-lujunxian/dsh-reaper-mcp)** wraps [TwelveTake reaper-mcp](https://github.com/TwelveTake-Studios/reaper-mcp) (~187 tools) + installs a DSH skill | **Primary DAW candidate** — evaluate on Linux pod |
| **#music / #audio** | dozens (Suno, ACE Music, local analysis, playlists…) | Mostly listening/gen toys — **not** a substitute for REAPER; cherry-pick analysis later |
| **MCP / tools** | MCP clients, bash, skills | Wire Neon/Jev helpers as tools if needed |

**Locked WFDJ music session composition:**

```
dsh (agent loop + skills)
  ├─ model: dsh-llm-qwen-local  OR  built-in Custom → vLLM Qwen FP8
  ├─ daw:   dsh-reaper-mcp (TwelveTake) + our Agent Manual skill
  └─ ops:   Slack/GPU still driven from ttt-ci (/music start|make|stop)
```

Vet community plugins before production (preview harness; plugins = trusted code). Prefer pin versions on the pod image.

---

## 1. Research summary

### CLI-Anything ([HKUDS/CLI-Anything](https://github.com/HKUDS/CLI-Anything))

- Turns GUI apps into **agent-native CLIs**: commands, explicit state, JSON out — not pixel clicking.  
- **cli-hub**: search / install / launch harnesses; matrices by capability.  
- SOP: archaeology of backend → dual-mode CLI (REPL + subcommands) → real backend for render/export → generate **SKILL.md** so agents know the tool.  
- Works best when the app has a **real API/scripting surface** (REAPER does). Pure binary GUIs without APIs degrade.  
- Creative stack already has audio-ish neighbors (Audacity etc. on hub); **REAPER harness may need to be built/contributed** if not already in registry.

### REAPER control paths

| Path | Coverage | Verdict |
| --- | --- | --- |
| **ReaScript (Lua/Python) + bridge/MCP** | Tracks, FX, MIDI, items, render, actions, undo | **Primary** — full DAW |
| OSC | Transport / mixer basics | Too thin alone |
| GUI agent (click screenshots) | Brittle | **Rejected** for production |

Existing open MCP servers (e.g. reaper-daw-mcp / reaper-linux-mcp) prove the bridge pattern: AI → MCP/CLI → Lua bridge inside REAPER → `reaper.*`.

---

## 2. What “fully understands REAPER” means

Not a PDF dumped in context. Three layers, all day-one:

| Layer | What it is | Where it lives |
| --- | --- | --- |
| **L1 Tool contract** | Exact commands/tools, args, JSON schemas, errors, undo | Harness `--help` + OpenAPI-ish tool defs for Qwen |
| **L2 Agent Manual** | How to *work*: session bootstrap, inspect-before-mutate, mix bus norms, render checklist, failure recovery | `docs/agent-manual/` + `playbooks` rows + SKILL.md |
| **L3 Domain brain** | Theory rules, library_assets, lessons, Jev gates | Neon RAG (already planned) |

If L1 exists without L2, the model flails. If L2 exists without L1, it “knows” but can’t act. Day 1 requires **both**.

---

## 3. Day-1 deliverables (must build)

### D1 — REAPER on the music pod

- REAPER (licensed) on RunPod PRO 6000 image **or** persistent network volume + template.  
- Headless/project path conventions: `/studio/projects/…`, renders → Drive.  
- Lua **mcp_bridge** (or equivalent) always running in the session.  
- Health check: bridge heartbeat + `project.info` JSON.

### D2 — Control harness (CLI-Anything pattern)

Build or adopt `cli-anything-reaper` (or wrap MCP as CLI):

```
cli-anything-reaper --json project status
cli-anything-reaper --json track list
cli-anything-reaper --json track create --name Kick
cli-anything-reaper --json midi write --track 2 --notes …
cli-anything-reaper --json fx add --track 2 --fx ReaComp
cli-anything-reaper --json render --out /studio/renders/x.wav
cli-anything-reaper --json undo
```

Requirements:

- Stateful session (open project persists across commands).  
- **Probe before mutate** (`list` / `status` / `describe`).  
- Every mutation = named undo point.  
- `--json` always for agents.  
- Map to capability matrix: `daw.edit`, `daw.mix`, `daw.midi`, `daw.render`.

Optional: publish to cli-hub later; **internal package is enough for MVP**.

### D3 — Full Agent Manual (from day 1)

Repo path (committed, versioned):

```
docs/agent-manual/
  README.md                 # index + how agents load this
  SKILL.md                  # CLI-Anything-style skill for REAPER harness
  00-safety.md              # undo, no silent overwrite, Jev gates, commercial_track
  01-session-bootstrap.md   # start REAPER, open template, verify bridge
  02-inspect.md             # always describe_project before edit
  03-tracks-and-routing.md
  04-midi-and-harmony.md    # handoff to music21/rules before write
  05-audio-and-library.md   # import library_assets, time selection
  06-fx-and-mix.md
  07-render-and-loudness.md # LUFS targets from rules
  08-failure-recovery.md    # bridge down, render fail, undo stack
  09-wfdj-workflows.md      # “drop from library”, “double-down element”, DJ mix stub
  cheatsheet.json           # compact command→intent map for RAG
```

Also:

- Seed matching rows in Neon `playbooks` (code `reaper.*`).  
- Embed manual chunks with **gemini-embedding-2** so `/music make` retrieves the right chapter.  
- Qwen system prompt: “You operate REAPER only via harness tools; consult Agent Manual sections X before first mutate.”

### D4 — Wire into DeepSeek Harness

On the pod:

- Run **`dsh`** (headless/SDK or web) with model base URL → local vLLM Qwen.  
- Register REAPER CLI/MCP as **dsh tools/plugins**; install Agent Manual as **skills**.  
- `/music make` on ttt-ci starts/attaches a dsh session with the brief + retrieved RAG pack.  
- Jev **tool-call-gate** on: render, delete track, execute arbitrary Lua, start record.  
- Hard rules engine runs **before** MIDI write (illegal notes never offered).

### D5 — Golden path evals (prove “understands”)

Scripted acceptance (agent must pass without human clicks):

1. Open template → create 4 tracks → color drums → add FX → write 8-bar progression → render WAV → LUFS in range.  
2. Import a `library_asset` drop → place on timeline → render stub TikTok length.  
3. Intentional bad FX call → undo → project intact.  
4. Bridge kill → health fails closed → Slack ops incident.

---

## 4. Build sequence (what we need to do)

| Step | Work | Owner mindset |
| --- | --- | --- |
| 1 | Pick REAPER build + license for cloud image | Bryson |
| 2 | Install bridge Lua; verify heartbeat on pod template | Eng |
| 3 | Wrap bridge as CLI harness (CLI-Anything SOP) + `--json` | Eng |
| 4 | Author `docs/agent-manual/**` + SKILL.md (day-1, not “later docs”) | Eng + Bryson review |
| 5 | Seed `playbooks` + embed manual into Neon RAG | Eng |
| 6 | Wire Qwen tools → harness; Jev gates | Eng |
| 7 | Golden path CI/smoke on RunPod | Eng |
| 8 | Optional: `cli-hub` publish / matrix capability | Later |

**Do not wait for “agent figures out REAPER from vibes.”** Manual + harness ship with first make that touches the DAW.

---

## 5. Architecture (music session)

```
/music make
    │
    ▼
ttt-ci: ensure RunPod ON + enqueue brief
    │
    ▼
Pod: DeepSeek Harness (dsh)
    │  model → vLLM Qwen 27B
    │  skills ← Agent Manual
    │  tools  ← REAPER plugin (+ shell as needed)
    │  context ← Neon RAG (Jev-reranked)
    │
    ├─► cli-anything-reaper --json …  ──► Lua bridge ──► REAPER
    │         ▲
    │         └── Jev tool-call-gate on destructive/expensive tools
    │
    ▼
render → Drive → Slack candidate → feedback → learning ledger
```

---

## 6. Backlog (A1–A10)

| ID | Component | Done when |
| --- | --- | --- |
| A1 | REAPER + bridge on pod template | Heartbeat + `project status` JSON |
| A2 | `cli-anything-reaper` MVP commands | track/midi/fx/render/undo |
| A3 | `docs/agent-manual/` + SKILL.md | Complete enough for golden path #1 |
| A4 | Manual in RAG + playbooks | Retrieve returns correct chapter |
| A5 | dsh + vLLM Qwen + REAPER tools/skills | Golden path #1 via dsh session |
| A6 | Jev gates on dangerous tools | Deny/ask logged |
| A7 | Theory pre-filter before MIDI tools | Illegal candidates never sent |
| A8 | Golden paths #1–3 automated | Pass on fresh pod |
| A9 | Failure recovery playbook tested | Bridge down → clear Slack error |
| A10 | cli-hub / matrix (optional) | Discoverable as `daw.*` capability |

---

## 7. Acceptance (product)

- From a cold `/music make`, Qwen can operate REAPER **only** through the harness.  
- Agent Manual is in-repo and in RAG **before** first production DAW make.  
- A non-technical partner never opens REAPER UI for the happy path.  
- Mistakes are undoable; GPU still auto-stops on idle.

---

## 8. Explicit non-goals (day 1)

- Teaching the model via GUI screenshots as primary control.  
- OSC-only “AI DJ.”  
- Assuming CLI-Hub already has a perfect REAPER package (we may build ours).  
- Unlimited `execute_lua` without Jev gate + audit log.
