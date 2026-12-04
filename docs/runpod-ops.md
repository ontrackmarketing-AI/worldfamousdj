> [!NOTE]
> Superseded on conflicts by WFDJ-PRD.md v2.1 and docs/impl-plan.md.

# RunPod music GPU — connection, slash commands, idle shutdown

**Locked compute:** RunPod **RTX PRO 6000** (96 GB VRAM + large host RAM)  
**Locked model:** **Qwen3.8-27B official FP8** + **MTP** + **≥256K** context  
**Control plane:** always-on **ttt-ci** (after TTT/CI removed)  
**Humans:** Bryson + Grayson via **simple Slack slash commands** (Grayson never touches RunPod UI)

Authoritative locks: [`ADR.md`](ADR.md). Slack UX: [`slack-ops.md`](slack-ops.md).

---

## 1. What stays on vs what boots on demand

| Always on (ttt-ci) | On demand (RunPod) |
| --- | --- |
| Slack bot | Qwen3.8-27B FP8 + MTP (vLLM) |
| Neon job queue + worker | Studio tools on pod (REAPER/scripts) when needed |
| Claude Code / Codex remotes | Heavy audio render / mix agent session |
| Idle watchdog + billing guards | — |

**Rule:** if nobody is making music, **GPU pod must be stopped**. Network volume for model weights may stay (cheap storage); **compute must not run overnight by accident**.

---

## 2. Connection architecture (ttt-ci ↔ RunPod)

```
Grayson/Bryson  →  Slack slash command
                         │
                         v
              ttt-ci Slack bot + queue worker
                         │
         ┌───────────────┼───────────────┐
         v               v               v
       Neon           RunPod API      Tailscale
    jobs/status     start / stop     join pod as tag:wfdj-studio
                         │           (see docs/tailscale-acl.md)
                         v
              PRO 6000 pod: vLLM :8000  ← only tag:wfdj-control may hit :8000
              Qwen FP8 + MTP, max_model_len≥262144
                         │
         ┌───────────────┼───────────────┐
         v               v               v
       Neon          Google Drive      Slack #wfdj-gen
    generations      media/renders     status + audio link
```

### Technical pieces to build

| Component | Owner host | Responsibility |
| --- | --- | --- |
| `runpod_client` | ttt-ci | Create/start/stop/terminate pod via RunPod REST API v2; poll status |
| `pod_template` | RunPod | vLLM + Qwen; **dsh**; REAPER + bridge; health `/v1/models` + dsh + bridge |
| `music_agent` | Pod | **dsh** + **`dsh-llm-qwen-local`** (or built-in Custom → vLLM `:8000/v1`) |
| `daw_tools` | Pod | Prefer **`dsh-reaper-mcp`** (TwelveTake); fallback CLI-Anything wrap — [`agent-daw-manual.md`](agent-daw-manual.md) |
| `network_volume` | RunPod | Persist HF weights / vLLM cache so cold start doesn’t re-download every session |
| `session` row in Neon | ttt-ci | `gpu_sessions`: id, pod_id, started_by, started_at, last_activity_at, status, stop_reason |
| `idle_watchdog` | ttt-ci | Cron/loop: if `now - last_activity_at > IDLE_MINUTES` → stop pod + Slack notice |
| `hard_cap` | ttt-ci | Max session length (e.g. 4h) → force stop even if “active” |
| `health_gate` | ttt-ci | After start, wait until OpenAI-compatible endpoint ready (**timeout 300s**) before claiming “studio is on” |
| `orphan_reconciler` | ttt-ci (watchdog) | Stop RunPod pods with no live `gpu_sessions` ON; enforce **single-active** session |
| Music→pod client | ttt-ci worker | Logical “proxy”: HTTP to `QWEN_BASE_URL_CONTROL` while session ON; **not** a separate systemd unit; fails closed if OFF |

### Env / secrets (1Password + `.env`)

- `RUNPOD_API_KEY`
- `RUNPOD_TEMPLATE_ID` / image name  
- `RUNPOD_GPU_TYPE=NVIDIA RTX PRO 6000` (or exact catalog id)  
- `RUNPOD_CLOUD=SECURE` (or COMMUNITY if stock at ~$1.69)  
- `RUNPOD_NETWORK_VOLUME_ID`  
- `WFDJ_VITAL_ARCHIVE_SHA256`: lowercase SHA-256 of the verified private `Vital.vst3.tar.gz` staged at `/workspace/private-vendor/`; required for a dedicated trial, optional for other sessions. The worker passes only the digest, and pod startup verifies the archive before installation.
- `RUNPOD_IDLE_MINUTES=20` (default)  
- `RUNPOD_HARD_CAP_MINUTES=240`  
- `QWEN_BASE_URL_POD=http://127.0.0.1:8000/v1` (on pod — dsh → vLLM)  
- `QWEN_BASE_URL_CONTROL=http://wfdj-music:8000/v1` (on ttt-ci — health_gate / worker only when ON)  
- `RUNPOD_HEALTH_TIMEOUT_SEC=300`, `RUNPOD_STOCK_RETRY_MAX=3`  
- Slack signing secret + bot token (existing)  
- See [`canonical-names.md`](canonical-names.md); [`gap-audit-final.md`](gap-audit-final.md)

---

## 3. Slash commands (Grayson-simple)

All commands work for **Bryson and Grayson**. Prefer ephemeral confirmations + a short status post in `#wfdj-ops` / `#wfdj-gen`.

| Command | What happens | Grayson sees |
| --- | --- | --- |
| `/music start` | Enqueue start; worker creates/starts PRO 6000 pod; waits for health; writes `gpu_sessions`; posts “Studio is ON” | “Starting studio… (~2–5 min)” then “Studio is ON ✅” |
| `/music stop` | Stop/terminate compute; clear live endpoint; end session | “Studio is OFF ✅ — GPU billing stopped” |
| `/music status` | Pod state, uptime, last activity, $ estimate | “ON · 37 min · idle in 12 min” or “OFF” |
| `/music make [brief]` | If OFF → start first; then enqueue generate/mix job with brief | “Making music…” then candidate link in Slack |
| `/music extend` | Bump `last_activity_at` (snooze idle timer) | “Got it — keeping studio on” |

**Aliases (optional):** `/wfdj start`, `/studio on` → same as `/music start`.

### UX rules for non-technical users

1. **One verb to start, one to stop.** No RunPod console, no SSH.  
2. Always say whether the **GPU is billing**.  
3. On start failure (no stock): Slack message with “try again” / auto-retry N times — never silent fail.  
4. Overnight: idle watchdog stops GPU; morning needs `/music start` again.

---

## 4. Session lifecycle & anti-idle billing

```
OFF ──/music start──► STARTING ──health ok──► ON
                                                 │
                         /music make updates     │ idle timer
                         last_activity_at        │
                                                 v
                         IDLE_WARN (Slack @user) ──► STOPPING ──► OFF
                         or HARD_CAP
                         or /music stop
```

| Guard | Default | Behavior |
| --- | --- | --- |
| Idle timeout | **20 minutes** no jobs / no `/music extend` | Auto `/music stop` + Slack “Studio turned off to save money” |
| Idle warning | **5 minutes** before stop | Slack DM/channel ping |
| Hard cap | **4 hours** wall clock | Force stop; must `/music start` again |
| Overnight ban | **Required** cron **02:00** `America/Chicago` | Force stop if still ON |
| Double-start | Idempotent | If already ON, `/music start` → “Already on” |
| Crash | Watchdog | If pod ERROR/EXITED unexpectedly → mark OFF + alert |

**Cost discipline:** prefer **stop** (keep volume) over leave-running; **terminate** pod when template changes. Never leave PRO 6000 up “just in case.”

---

## 5. Autonomous “start making music” path

**Accept ≠ make:** rubric accept never enqueues generate and never starts GPU. Create only via `/music make`.

When user runs `/music make <brief>`:

1. Ensure session ON (auto-start if OFF) — **single-active** lock; refuse if another ON/STARTING.  
2. Create `jobs` row + `planning_sessions` / `generations` (set `commercial_track` before render egress).  
3. **dsh** session (Qwen via `QWEN_BASE_URL_POD`) loads skills → tool calls REAPER → render.  
4. Upload artifact → Drive + Neon; post to `#wfdj-gen`.  
5. Touch `last_activity_at` (idle timer paused while jobs `claimed`/`running`).  
6. If queue empty and idle timer elapses → auto stop.

Claude/Codex on ttt-ci may help **ops/ranking text**; they do **not** replace Qwen for make/mix. Full I/O contract: [`gap-audit-final.md`](gap-audit-final.md).

---

## 6. Acceptance criteria (build-done)

- [ ] `/music start` brings PRO 6000 to healthy vLLM with FP8+MTP and `max_model_len ≥ 262144` without opening RunPod UI.  
- [ ] `/music stop` ends GPU billing within ~1 minute (compute stopped).  
- [ ] After `RUNPOD_IDLE_MINUTES` with no activity, pod auto-stops and Slack is notified.  
- [ ] `/music make` from Grayson’s Slack account completes one candidate round-trip to Slack.  
- [ ] Neon `gpu_sessions` records start/stop/idle/hard-cap reasons.  
- [ ] Single-active lock + orphan reconciler: second start refuses; stray pods stopped.  
- [ ] Health gate times out by `RUNPOD_HEALTH_TIMEOUT_SEC`; stock retry ≤ N then Slack give-up.  
- [ ] Network volume reuse: second start does not full re-download weights.  
- [ ] Documented failure path when GPU stock is empty.  
- [ ] Accept path never starts GPU.

---

## 7. Out of scope (for this doc)

- Always-on GPU  
- Grayson using RunPod web console  
- Fireworks / Vast as primary  
- BF16-only requirement (locked path is **FP8 + MTP**)  
