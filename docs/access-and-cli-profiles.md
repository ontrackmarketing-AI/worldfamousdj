> [!NOTE]
> Superseded on conflicts by WFDJ-PRD.md v2.1 and docs/impl-plan.md.

# Access profiles + CLI-Anything wiring (granular)

**Purpose:** Nail the high-technical details that turn ADR locks into a **buildable** system: how CLI-Anything commands get rewritten/registered, which OS/agent profiles exist on each host, and who can touch what.

**Hosts:** `ttt-ci` (control plane) · RunPod PRO 6000 (music studio) · laptops (optional SSH/Tailscale only)

**Network ACL:** All who-can-reach-what is scoped in **Tailscale grants** — [`tailscale-acl.md`](tailscale-acl.md). Linux users/file perms are the on-box layer after Tailscale admits you.

Companion: [`tailscale-acl.md`](tailscale-acl.md), [`ttt-ci-bootstrap.md`](ttt-ci-bootstrap.md), [`agent-daw-manual.md`](agent-daw-manual.md), [`runpod-ops.md`](runpod-ops.md), [`neon-ai-gateway.md`](neon-ai-gateway.md), [`impl-plan.md`](impl-plan.md).

---

## 0. Vocabulary (three “profile” meanings — do not mix)

| Term | Means | Example |
| --- | --- | --- |
| **OS user** | Linux account + home + groups + file ACL | `wfdj`, `bryson`, `studio` |
| **Agent identity** | Which brain is acting + which keys/tools it may use | Claude-as-Bryson, Qwen-in-dsh, Codex-as-Grayson |
| **Tool/session profile** | Runtime config for a CLI/MCP/DAW session | `cli-hub` install under `~studio/.cli-hub`, REAPER project under `/studio/projects/…` |

CLI-Anything itself does **not** ship a general “user profiles” feature (Safari’s `SAFARI_PROFILE` is an app-specific escape hatch). **We** own profiles as OS users + env + skill packs + Neon actor rows.

---

## 1. How CLI-Anything commands get into the system

### 1.1 Pipeline (generate → rewrite → register → gate)

```
GUI/API app (REAPER, ffmpeg, …)
        │
        ▼
CLI-Anything / cli-hub harness
  · archaeology → Click CLI
  · every verb: --json + exit codes
  · ships SKILL.md
        │
        ▼
WFDJ rewrite layer  (this repo)
  · rename / thin wrappers: wfdj-reaper → cli-anything-reaper
  · pin versions; strip unsafe verbs or wrap with gates
  · add WFDJ conventions (paths, Drive egress, commercial_track)
  · dual-publish: CLI subprocess + MCP tool schema for dsh
        │
        ▼
Registration
  · dsh plugins/tools (music pod)     ← Qwen primary
  · optional Claude/Codex MCP/skills  ← ops only, never primary DAW make
        │
        ▼
Runtime gates
  · Jev tool-call-gate (destructive/expensive)
  · theory/rules filter (legal candidates)
  · OS permissions (who can exec the binary)
```

### 1.2 Rewrite rules (locked conventions)

When we “create CLI commands with CLI-Anything,” we **do not** run raw generated binaries as the agent’s public API. Every harness goes through a WFDJ adapter:

| Rule | Detail |
| --- | --- |
| **R1 Name** | Public agent verb = `wfdj-<domain> <subcommand>` or dsh tool id `reaper.*` / `studio.*`. Underlying binary may stay `cli-anything-reaper`. |
| **R2 JSON** | Agents always pass `--json` (or wrapper forces it). Human TTY may omit. |
| **R3 Exit codes** | Honor CLI-Anything contract (`0` ok, `1` fail, `2` usage, `3` partial). Wrappers must not swallow codes. |
| **R4 Paths** | Only allow paths under `/studio/projects`, `/studio/renders`, `/var/lib/wfdj/media` (pod + control). Reject `../` escapes. |
| **R5 Destructive** | `delete`, `render overwrite`, `execute_lua`, `rm` → require Jev allow **or** Slack human confirm. |
| **R6 Skill** | Every wrapper ships/updates a dsh `SKILL.md` + Neon `playbooks` excerpt. Generated SKILL is the draft; WFDJ edits are canonical. |
| **R7 Pin** | Image/volume pins `cli-hub` + harness versions. No floating `latest` in production. |
| **R8 Dual surface** | Prefer **MCP for dsh** when available (`dsh-reaper-mcp`); keep CLI wrap for bash/Codex/CI smoke. Same schema source of truth. |

### 1.3 Preferred DAW path vs CLI-Anything

| Priority | Surface | Why |
| --- | --- | --- |
| **1** | `dsh-reaper-mcp` (TwelveTake ~187 tools) | Native to dsh; less subprocess tax |
| **2** | `cli-anything-reaper` (build/contribute if missing) | Same verbs for bash, Codex, smoke tests |
| **3** | Thin `wfdj-reaper` wrapper | Path jail + Jev hook + logging |

If MCP and CLI diverge, **schema from MCP tools.json wins**; regenerate CLI from that schema (CLI-Anything safari pattern: schema → Click).

### 1.4 Where binaries live

| Host | Install location | Owner |
| --- | --- | --- |
| RunPod | `/opt/studio/bin`, `~studio/.local/bin`, pipx for `cli-hub` | OS user `studio` |
| ttt-ci | Minimal — **no** REAPER. Optional `cli-hub` only if ops needs a non-DAW harness later | `bryson` home or system — default **skip** MVP |
| Laptops | Dev only; never production secrets for RunPod billing | personal |

### 1.5 Rewrite checklist (per new CLI)

1. Generate or `cli-hub install <name>`.  
2. Dump `tools list --json` / MCP schema → commit under `tools/schemas/<name>.json`.  
3. Write `tools/wrappers/wfdj-<name>.{sh,ts}` (path jail + audit log).  
4. Map dangerous tools → Jev gate ids.  
5. Author/edit `docs/agent-manual/` + dsh skill.  
6. Register in pod image + dsh plugin list.  
7. Smoke: `wfdj-<name> --json …` exit 0 under `studio` user.  
8. Log sample call to Neon `decision_log` / audit table.

---

## 2. OS users & groups (both hosts)

### 2.1 ttt-ci (control plane)

| User | UID role | Can do | Cannot do |
| --- | --- | --- | --- |
| `wfdj` | Service account | Read `/etc/wfdj/env`; run bot/worker/watchdog; write `/var/lib/wfdj`, `/var/cache/wfdj`; call Neon, Slack, RunPod API, Drive SA, AI Gateway | sudo; SSH login (optional lock); Claude interactive; REAPER |
| `bryson` | Human + ops agents | SSH/Tailscale; Claude Code + Codex; deploy `git pull`; inject secrets; join `wfdj` group **read** env if needed for debug | Day-to-day RunPod console; share personal keys into `wfdj` env blindly |
| `grayson` | Human + ranking agents | SSH/Tailscale; Claude/Codex for Activity 2/3; read app code | Read RunPod API key by default; write `/etc/wfdj/env`; sudo |
| `root` | Bootstrap only | packages, users, systemd, ufw | Daily ops |

**Groups**

| Group | Members | Purpose |
| --- | --- | --- |
| `wfdj` | `wfdj`, optionally `bryson` | Read `/etc/wfdj/env` (`0640`) |
| `wfdj-deploy` | `bryson` | Write `/opt/wfdj/app` (deploy) |
| `wfdj-media` | `wfdj` | Own `/var/lib/wfdj/media` |

**Grayson default:** use Slack `/music` — SSH is for Claude remotes / rare debug, not GPU billing.

### 2.2 RunPod music pod

| User | Role | Notes |
| --- | --- | --- |
| `studio` | **Primary music agent OS user** | Owns dsh, vLLM client config, REAPER, cli-hub, project files |
| `vllm` (optional) | Runs vLLM server process only | Separate so agent compromise ≠ kill weights process; same pod OK if simpler MVP = both under `studio` |
| `root` | Image build / first boot | Not for agent sessions |

**MVP simplification:** single `studio` user runs vLLM + dsh + REAPER. **Phase harden:** split `vllm` service user.

### 2.3 What we do **not** create

| Avoid | Why |
| --- | --- |
| Separate Linux user per model (`qwen`, `claude`) | Models are processes/configs, not OS users |
| Shared `ubuntu` login for everyone | No audit trail; secret bleed |
| Putting Claude Code **on the GPU pod** as primary | Ops stay on ttt-ci; music loop is dsh+Qwen |
| Grayson in group that can read `RUNPOD_API_KEY` | Billing blast radius |

---

## 3. Agent identity matrix (who acts as whom)

| Agent identity | Runs where | OS user | Secrets visible | Tools |
| --- | --- | --- | --- | --- |
| **Qwen (music)** | RunPod inside **dsh** | `studio` | Pod-local: vLLM localhost, REAPER bridge, optional Neon **scoped** DB role, Gateway token for Jev only if needed on pod | dsh skills, `dsh-reaper-mcp` / `wfdj-reaper`, library retrieve |
| **Claude Code (Bryson)** | ttt-ci tmux | `bryson` | Personal `ANTHROPIC_API_KEY`; optional Neon MCP; **no** default RunPod key | Neon MCP, git, docs, ranking prose |
| **Claude Code (Grayson)** | ttt-ci tmux | `grayson` | Personal Anthropic key; Neon **read** MCP preferred | Ranking, lessons drafts; limited write |
| **Codex (Bryson/Grayson)** | ttt-ci | same as owner | Personal `OPENAI_API_KEY` | Same as Claude scope per user |
| **wfdj-bot / worker** | ttt-ci systemd | `wfdj` | Full `/etc/wfdj/env` | Slack, queue, RunPod API, Drive, Gateway, embeddings |
| **Jev** | Via Neon AI Gateway (HTTP) | N/A (API) | Token in `wfdj` env (and optionally pod for tool-gate) | Typed decisions only |

**Actor logging:** every automated action that mutates Neon or starts GPU records migration `actor_type` ∈ `{curator, collaborator, crowd, system, agent}` plus `actor_id` (e.g. Slack `U…`, `wfdj-worker`, `qwen_dsh`, `claude:bryson`, `jev`). Full map: [`canonical-names.md`](canonical-names.md).

---

## 4. Secrets visibility (least privilege)

```
1Password WorldFamousDJ
        │
        ├─► /etc/wfdj/env          (root:wfdj 0640)  ← service only
        │     DATABASE_URL, SLACK_*, RUNPOD_*, NEON_AI_GATEWAY_*,
        │     Drive SA path, HF_TOKEN for template inject
        │
        ├─► ~bryson/.config/…      ANTHROPIC / OPENAI personal
        ├─► ~grayson/.config/…     ANTHROPIC / OPENAI personal
        │
        └─► RunPod template env    subset at pod start:
              HF_TOKEN, optional NEON_AI_GATEWAY_* (Jev),
              scoped DATABASE_URL (music role), studio paths
              — NOT Slack tokens, NOT full RunPod API key on pod
```

| Secret | `wfdj` | `bryson` | `grayson` | pod `studio` |
| --- | --- | --- | --- | --- |
| `RUNPOD_API_KEY` | ✓ | debug only | ✗ | ✗ |
| Slack tokens | ✓ | ✗ | ✗ | ✗ |
| `NEON_AI_GATEWAY_*` | ✓ | optional | ✗ | ✓ (Jev gate) |
| `DATABASE_URL` full | ✓ | migrate/debug | ✗ | ✗ |
| Neon role `wfdj_music` (limited) | — | — | — | ✓ |
| Drive SA | ✓ | rare | ✗ | ✓ (upload renders) |
| Anthropic/OpenAI personal | ✗ | own | own | ✗ |

---

## 5. Neon DB roles (server-side “profiles”)

| Role | Used by | Rights (intent) |
| --- | --- | --- |
| `wfdj_app` | bot/worker | CRUD app tables; no DROP |
| `wfdj_music` | pod Qwen/dsh | Read library/lessons/goals; insert `generations`, `decision_log`, `work_items` updates; **no** Slack tokens tables; **no** migrations |
| `wfdj_readonly` | Grayson Neon MCP / audits | SELECT only |
| `neon_owner` / migrate | Bryson deploy | Migrations only from laptop/CI |

Wire connection strings as separate 1Password items; never reuse owner URL on the pod.

---

## 6. dsh / Claude “profiles” (config packs)

Not OS users — **config directories**:

### 6.1 Music pod (`studio`)

```
/home/studio/
  .dsh/                 # harness config, plugins, skills
  .cli-hub/             # installed CLIs + matrix_state
  .config/reaper/       # REAPER resource path
/studio/
  projects/             # active .rpp
  renders/              # egress staging → Drive
  manuals/              # synced Agent Manual skills
```

**dsh profile (conceptual):** one locked “WFDJ Music” profile:

- Model: Custom / `dsh-llm-qwen-local` → `http://127.0.0.1:8000/v1`  
- Plugins: `dsh-reaper-mcp` + WFDJ skill pack  
- Tools: path-jailed wrappers  
- System: load `00-safety` skill always  

### 6.2 ttt-ci Claude/Codex

```
/home/bryson/.claude/   # or Claude Code project settings
/home/grayson/.claude/
  MCP: Neon (readonly for Grayson; broader for Bryson)
  Skills: WFDJ ops skills from repo (no REAPER make)
```

**Rule:** Claude profiles on ttt-ci **do not** mount RunPod REAPER MCP as primary. If Claude ever debugs DAW, it goes through Slack job or explicit break-glass SSH to pod as `studio` with audit.

---

## 7. Network & process trust boundaries

```
[Slack] ──► ttt-ci:wfdj (bot)          tag:wfdj-control
               │
               ├─► Neon (wfdj_app)              HTTPS (SaaS)
               ├─► Neon AI Gateway (Jev)        HTTPS
               ├─► RunPod API (start/stop)      HTTPS
               └─► when ON: Tailscale → pod     tag:wfdj-studio
                        │   control→studio :8000 only (grants)
                        pod:studio
                          ├─ vLLM :8000 (tailnet + localhost)
                          ├─ dsh → Qwen
                          ├─ REAPER + bridge (prefer localhost)
                          └─ Neon (wfdj_music) + Gateway + Drive (HTTPS)
```

- **Tailscale grants** deny crew→studio (no Grayson→`:8000`/SSH). Full policy: [`tailscale-acl.md`](tailscale-acl.md).  
- Pod does **not** hold Slack bot token (prevents agent exfil of workspace).  
- ttt-ci does **not** run REAPER.  
- Humans never need pod SSH for happy path (owners break-glass only, `check` mode).

---

## 8. Implementation-facing acceptance (this layer)

| ID | Criterion |
| --- | --- |
| A1 | Users `wfdj`/`bryson`/`grayson` on ttt-ci; `studio` on pod image |
| A2 | `/etc/wfdj/env` unreadable by `grayson` |
| A3 | Pod env has no Slack token / no RunPod API key |
| A4 | At least one DAW verb path: MCP **or** CLI `--json` under `studio` |
| A5 | Wrapper rejects path escape outside `/studio` |
| A6 | Destructive tool denied without Jev/human — logged |
| A7 | Neon `wfdj_music` cannot migrate/drop |
| A8 | Claude on ttt-ci can Neon-MCP read; cannot start GPU without going through bot/queue |
| A9 | Schema JSON for tools committed; CLI and MCP agree |
| A10 | Actor fields present on GPU start + generation rows |

---

## 9. What this unlocks for the full plan

Granular build order implied by this doc:

1. **Users/secrets/ACLs** on ttt-ci (before any bot).  
2. **Neon roles** + Gateway credits.  
3. **Bot/queue/RunPod client** as `wfdj`.  
4. **Pod image** with `studio`, vLLM, dsh, REAPER bridge.  
5. **CLI/MCP rewrite pipeline** for REAPER (schemas → wrappers → skills).  
6. **Jev gates** on wrappers.  
7. **Claude/Codex profiles** with Neon MCP scoped per human.  
8. Only then: end-to-end `/music make` with library RAG.

See [`impl-plan.md`](impl-plan.md) for phased tasks.
