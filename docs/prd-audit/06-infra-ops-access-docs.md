# 06 - Infra, Ops, Access and Agent-Manual Ingestion Audit

**Scope:** `docs/runpod-ops.md`, `docs/ttt-ci-bootstrap.md`, `docs/tailscale-acl.md`, `docs/access-and-cli-profiles.md`, `docs/slack-ops.md`, `docs/agent-manual/{README,SKILL,00-safety,01-session-bootstrap,08-failure-recovery,09-wfdj-workflows}.md`, cross-checked against `C:\Users\Owner\Downloads\main_stage_prd.md` (the PRD). Cross-reference spot checks were also run against `docs/ADR.md`, `docs/gap-audit-final.md`, `docs/canonical-names.md`, `docs/impl-plan.md`, `docs/agent-daw-manual.md`, `docs/neon-ai-gateway.md`, and `migrations/` (listing only).

**Citation convention:** `file:line`. Unless marked otherwise, PRD citations are to `main_stage_prd.md`.

**Read me first.** The highest-impact findings are not style issues. They are:

1. A Tailscale grant in `tailscale-acl.md:135-140` lets Grayson SSH to ttt-ci as the `bryson` user. Per `access-and-cli-profiles.md:118`, `bryson` may be in the `wfdj` group, which reads `/etc/wfdj/env` (which holds `RUNPOD_API_KEY` and Slack tokens). This defeats the stated secret isolation.
2. No document authorizes Slack slash-command invokers. Any member who can reach `/music start` can start billable GPU, and any member can inject text into the `/music make [brief]` prompt that drives an agent with DB and Drive write access.
3. Billing guards all run on ttt-ci (`wfdj-watchdog`). If ttt-ci or the watchdog dies, nothing stops the pod. No RunPod-side timer, no dollar budget ceiling, and no spend alert is specified.
4. The idle guard is defeated by a wedged-but-heartbeating worker. The lease heartbeat (PRD:503) pauses the idle timer (PRD:512-513), so the pod bills until the 4 h hard cap.
5. The reconciler that kills "orphan" pods can kill a pod that is mid-create, because `runpod_pod_id` is NULL until the RunPod create call returns (PRD:271, PRD:518-519).
6. `agent-manual/SKILL.md:17` tells the agent to call the raw `cli-anything-reaper` binary, which bypasses the path jail and Jev gate that the access doc (`access-and-cli-profiles.md:63`) and PRD (PRD:401-405) require via `wfdj-reaper` / `wfdj-reaper-proxy`.
7. The PRD does not specify vLLM bind address or an API key for `:8000`. The documented fallback (`tailscale-acl.md:205`) exposes the endpoint through a RunPod HTTPS proxy URL.
8. The PRD's Tailscale policy gives the control host the right to apply `tag:wfdj-studio` (PRD:119), contrary to the docs' owner-only tag ownership.
9. Drive folder sharing (`ttt-ci-bootstrap.md:318`) and PRD Shared Drive requirement (PRD:367, PRD:557) contradict each other. The docs have not been updated.
10. Agent manual: 6 of 9 planned chapters (02-07) are absent. The PRD's required chapter list (PRD:591-592) and playbook codes (PRD:236) do not map to the shipped files.

---

## 1. Per-file summaries

### 1.1 `docs/runpod-ops.md` (167 lines)

- **Locked compute:** RunPod RTX PRO 6000, 96 GB VRAM (`runpod-ops.md:3`). Model: Qwen3.8-27B official FP8 + MTP + >=256K context (`:4`). Control plane: always-on ttt-ci (`:5`). Humans: Bryson and Grayson via Slack only (`:6`).
- **What stays on vs boots on demand** (`:14-21`): always-on = Slack bot, Neon job queue and worker, Claude/Codex remotes, idle watchdog and billing guards. On demand = Qwen vLLM, REAPER tooling, heavy audio render. Rule: "GPU pod must be stopped" when nobody is making music (`:21`). Network volume for weights may stay.
- **Connection architecture** (`:25-46`): Slack -> ttt-ci bot + queue worker -> Neon (jobs/status), RunPod API (start/stop), Tailscale (pod joins as `tag:wfdj-studio`). Pod runs vLLM on :8000, reachable only from `tag:wfdj-control` (`:39`). Pod writes to Neon, Google Drive, Slack `#wfdj-gen` (`:44-45`).
- **Components table** (`:50-62`): `runpod_client` (REST API "v2", create/start/stop/terminate, poll), `pod_template`, `music_agent` (dsh + `dsh-llm-qwen-local`), `daw_tools` (`dsh-reaper-mcp`, fallback CLI-Anything), `network_volume` (HF/vLLM cache), `session` row in Neon `gpu_sessions`, `idle_watchdog` (cron/loop, stop after `IDLE_MINUTES`), `hard_cap` (4 h), `health_gate` (timeout 300 s, `:60`), `orphan_reconciler` (stop pods with no live ON session, single-active, `:61`), and "Music->pod client" as a ttt-ci worker HTTP client to `QWEN_BASE_URL_CONTROL` while ON, "not a separate systemd unit" (`:62`).
- **Env** (`:64-77`): RUNPOD_API_KEY, RUNPOD_TEMPLATE_ID, RUNPOD_GPU_TYPE=`NVIDIA RTX PRO 6000`, RUNPOD_CLOUD=SECURE (or COMMUNITY "if stock at ~$1.69", `:69`), RUNPOD_NETWORK_VOLUME_ID, RUNPOD_IDLE_MINUTES=20, RUNPOD_HARD_CAP_MINUTES=240, QWEN_BASE_URL_POD (127.0.0.1 on pod), QWEN_BASE_URL_CONTROL (http://wfdj-music:8000/v1 on ttt-ci), RUNPOD_HEALTH_TIMEOUT_SEC=300, RUNPOD_STOCK_RETRY_MAX=3.
- **Slash commands** (`:81-100`): `/music start|stop|status|make [brief]|extend`, alias `/wfdj start`, `/studio on`. UX rules: one verb to start/stop; always say whether GPU is billing; never silent failure on no-stock; overnight stop requires manual restart.
- **Session lifecycle and guards** (`:104-126`): OFF -> STARTING -> ON -> (IDLE_WARN -> STOPPING -> OFF | HARD_CAP | /music stop). Guards table: idle timeout 20 min (`:119`), idle warning 5 min before stop (`:120`), hard cap 4 h (`:121`), overnight force-stop cron 02:00 America/Chicago (`:122`), double-start idempotent (`:123`), crash watchdog marks OFF + alert on pod ERROR/EXITED (`:124`). Cost discipline: prefer stop (keep volume) over leaving running; terminate when template changes (`:126`).
- **Autonomous make path** (`:130-143`): accept never starts GPU (`:132`). `/music make` checks single-active lock, creates jobs/planning rows, runs dsh, uploads artifact to Drive + Neon, touches `last_activity_at` (paused while jobs claimed/running, `:140`), auto-stops when queue empty and timer elapses.
- **Acceptance** (`:147-158`): 10 checkboxes including "/music stop ends GPU billing within ~1 minute" (`:150`), Neon `gpu_sessions` records reasons (`:153`), single-active lock + orphan reconciler (`:154`), health timeout + stock retry (`:155`), Accept never starts GPU (`:158`).
- **Out of scope** (`:162-167`): always-on GPU, Grayson on RunPod console, Fireworks/Vast, BF16-only.
- **Secrets/billing caps:** no dollar budget or account spend cap is defined anywhere in this file. The only billing controls are time-based (idle, hard cap, 02:00).

### 1.2 `docs/ttt-ci-bootstrap.md` (379 lines)

- **Host** (`:5`): Hostinger `srv2077148`, Tailscale hostnames `ttt-ci` / `ci-runner`, 4 vCPU, ~15 GB RAM. Prerequisite: wipe all TTT/CI stacks (`:6`).
- **Cutover order** (`:29-43`): wipe -> OS baseline -> Tailscale ACL -> secrets vault -> Neon (migrations 0001-0012) -> Slack app (Socket Mode, full slash set) -> Drive SA -> clone + `npm ci` + systemd -> smoke -> RunPod -> idle watchdog confirm. "Do not start GPU work until steps 1-9 pass" (`:43`).
- **Software inventory** (`:49-62`): Node 20 LTS, npm, git, postgresql-client, curl, jq, tmux, Tailscale, Claude Code CLI, Codex CLI, ca-certificates, openssl. Process manager systemd; ufw allowing only Tailscale (`:69`); chrony (`:70`); journald + logrotate (`:71`). Explicitly skipped (`:75-83`): Docker/k8s, local Postgres, Redis, Nginx, Qdrant, vLLM/CUDA, desktop/browser for Grayson. Optional: fail2ban, promtail, `op` CLI (`:85-89`). Note: `ffmpeg` is required by PRD (PRD:473) and absent here.
- **Users** (`:99-104`): `wfdj` (service), `bryson` (SSH, Claude/Codex, deploy, secret inject), `grayson` (SSH, Claude/Codex only), `root`. Group `wfdj` reads `/etc/wfdj/env` (`0640 root:wfdj`).
- **Directory layout** (`:111-120`): `/opt/wfdj/app`, `/etc/wfdj/env`, `/var/lib/wfdj/media` (staging), `/var/cache/wfdj/{slack-files,exports,http}`, `/var/log/wfdj/`. Disk budget: `/var/cache/wfdj` under 10 GB (`:122`). Model weights never on ttt-ci.
- **Secrets vault** (`:130-152`): 1Password Environment `WorldFamousDJ`. 17 named secrets including DATABASE_URL (wfdj_app), DATABASE_URL_MUSIC (`:135`), DATABASE_URL_READONLY, NEON_AI_GATEWAY_TOKEN (`:137`), NEON_AI_GATEWAY_BASE_URL, TAILSCALE_AUTHKEY_CONTROL and TAILSCALE_AUTHKEY_STUDIO (`:140-141`), SLACK_BOT_TOKEN, SLACK_APP_TOKEN, SLACK_SIGNING_SECRET, RUNPOD_API_KEY ("billing-capable, treat as cash", `:145`), ANTHROPIC_API_KEY, OPENAI_API_KEY, GOOGLE_SERVICE_ACCOUNT_JSON, HF_TOKEN, GITHUB_DEPLOY_KEY or PAT.
- **On-host placement** (`:156-163`): `/etc/wfdj/env` 0640, `/etc/wfdj/gdrive-sa.json` 0640, personal keys in `~bryson`/`~grayson`. Never commit `.env`, SA JSON, RunPod keys; never put RunPod key in Slack or agent logs; do not share `wfdj` env into Grayson's shell (`:165-169`).
- **Rotation** (`:173-180`): Slack, Neon, RunPod (stop live session first), Drive SA; post notice to `#wfdj-ops`.
- **systemd** (`:186-206`): three units `wfdj-bot`, `wfdj-worker`, `wfdj-watchdog`, all `Restart=always`, `User=wfdj`, `EnvironmentFile=/etc/wfdj/env` (single file shared by all three, `:200`), `Nice=5`. Watchdog owns idle, hard cap, 02:00 force stop, and orphan reconciler (`:206`).
- **Caching** (`:210-236`): four layers. Slack files TTL 7 days (`:217`), exports TTL 2 days (`:218`), model weights on RunPod volume. Non-caches: Slack API, LLM completions, embeddings (Neon). HTTP cache 24 h when trend radar lands (`:226`). Cron at 03:15 (`:230-234`). If free disk <15%, stop new Slack downloads and alert (`:236`).
- **Network** (`:240-253`): no inbound public ports; SSH via Tailscale only; disable password auth; grants per `tailscale-acl.md`; Neon/RunPod/Drive over HTTPS from ttt-ci.
- **Logging and alerts** (`:261-283`): journald primary; ops alerts to `#wfdj-ops`: bot disconnect >2 min (`:269`), worker crash loop, idle auto-stop/hard cap, disk over budget, RunPod start fail. Backups: Neon PITR (required), secrets in 1Password, Drive canonical media, GitHub repo; `/var/lib/wfdj/media` "at-risk" until uploaded (`:283`).
- **Deploy** (`:289-298`): `git pull --ff-only`, `npm ci`, `npm run build`, `systemctl restart`. Migrations via `./migrations/apply.sh` before restart (`:298`).
- **Checklists** (`:306-333`): Slack scopes `chat:write, commands, channels:history, files:read, files:write, reactions:write, app_mentions:read, users:read` (`:309`). Drive: "Folders shared with SA email (Editor)" (`:318`). Neon roles `wfdj_app/wfdj_music/wfdj_readonly` (`:325`). RunPod smoke start->health->stop before Grayson uses `/music` (`:333`).
- **Backlog** CP1-CP10 (`:341-354`), acceptance (`:360-365`), env keys (`:370-379`) including CACHE_SLACK_FILES_TTL_DAYS=7 (`:373`), CACHE_EXPORTS_TTL_DAYS=2 (`:374`), TZ=America/Chicago (`:378`).

### 1.3 `docs/tailscale-acl.md` (255 lines)

- **Locked:** all infra SSH and private reachability go through tailnet; policy file is ACL source of truth; grants preferred over legacy `acls` (`:3-5`). Layers table (`:13-18`): Tailscale policy, host ufw, Linux users, Slack membership is not an ACL.
- **Devices and tags** (`:26-32`): ttt-ci -> `tag:wfdj-control`; `wfdj-music` pod -> `tag:wfdj-studio` (join via auth key); owners and crew are user-owned devices; optional `tag:wfdj-peer`.
- **tagOwners** (`:38-43`): all three tags owned by `group:wfdj-owners` only. "Tag ownership: only Bryson (and later a CI identity) may apply server tags" (`:34`).
- **Auth keys** (`:45-52`): `TAILSCALE_AUTHKEY_CONTROL` (reusable, control), `TAILSCALE_AUTHKEY_STUDIO` (ephemeral preferred, studio). Never reusable owner keys in image.
- **Groups** (`:58-61`): `group:wfdj-owners` (Bryson), `group:wfdj-crew` (Grayson; "SSH as self to control... no studio SSH by default").
- **Ports** (`:69-81`): 22 to control from owners and crew; 22 to studio owners only; 8000 to studio from `tag:wfdj-control` only (`:73`); REAPER bridge control->studio only; ICMP. Non-goals: Grayson gets no 8000 (`:81`).
- **Locked grants JSON** (`:89-150`): grants at `:100-126`, ssh block `:127-148`. Grants: crew -> control `"ip": ["22", "icmp"]` (`:102-104`); owners -> control `["22","icmp"]` (`:106-109`); owners -> studio `["22","icmp"]` (`:111-115`); control -> studio `["8000","icmp"]` (`:116-120`); studio -> control `["icmp"]` (`:121-125`). ssh: owners -> control `action: check`, users `bryson`, `root`, `checkPeriod: 12h` (`:127-133`); crew -> control `action: accept`, users `grayson`, `bryson` (`:135-140`); owners -> studio `check`, users `studio`, `root`, `8h` (`:141-147`).
- **Rules encoded** (`:152-161`): crew -> control SSH + ping only; owners -> control root with check; owners -> studio break-glass with check; control -> studio 8000; studio -> control ping only; no crew -> studio. "never `*:*` to studio" (`:161`).
- **ufw** (`:167-179`): default deny incoming, allow in on `tailscale0`, optional Hostinger console from fixed IP. Prefer Tailscale SSH.
- **Pod join lifecycle** (`:185-196`): `tailscale up --authkey=$TAILSCALE_AUTHKEY_STUDIO --hostname=wfdj-music --advertise-tags=tag:wfdj-studio` (`:188`). Health gate curls `http://wfdj-music:8000/v1/models` over Tailscale (`:189`). Stop: tailscale logout, RunPod stop/terminate (`:192-195`).
- **Pod env** (`:198-205`): TAILSCALE_AUTHKEY_STUDIO, TAILSCALE_HOSTNAME_VPS, TAILSCALE_HOSTNAME_GPU_POD, `QWEN_BASE_URL=http://wfdj-music:8000/v1` (`:203`, bare name, deprecated per canonical-names). Fallback if join fails: RunPod HTTPS proxy URL, "proxy URL must stay server-side in wfdj env only" (`:205`).
- **Who can do what** (`:211-217`): Claude on ttt-ci "via queue/bot" for GPU; Grayson `/music` only.
- **Acceptance T1-T8** (`:223-234`): default-deny, Grayson cannot SSH studio or hit 8000, control reaches 8000, public cannot SSH, studio key tagged only, idle stop removes node, `ssh` check mode required for root on control and studio (T8, `:232`).
- **Ops runbook** (`:238-244`), **anti-patterns** (`:250-255`): no `autogroup:members` -> `*:*`; no Grayson studio SSH; no 8000 advertised to whole tailnet; no reusable unconstrained keys in image; not ufw alone; not a substitute for Linux ACLs or Neon roles.

### 1.4 `docs/access-and-cli-profiles.md` (294 lines)

- **Vocabulary** (`:13-21`): three meanings of "profile": OS user, agent identity, tool/session profile. Explicit: "We own profiles as OS users + env + skill packs + Neon actor rows."
- **CLI-Anything pipeline** (`:27-55`): generate -> WFDJ rewrite layer -> registration (dsh plugins, optional Claude/Codex MCP for ops only) -> runtime gates (Jev tool-call-gate, theory filter, OS permissions).
- **Rewrite rules R1-R8** (`:59-70`): R1 public name `wfdj-<domain> <sub>` (`:63`); R2 always `--json` (`:64`); R3 exit codes 0/1/2/3 (`:65`); R4 path allowlist `/studio/projects`, `/studio/renders`, `/var/lib/wfdj/media` (`:66`); R5 destructive verbs (`delete`, `render overwrite`, `execute_lua`, `rm`) need Jev allow or Slack confirm (`:67`); R6 SKILL.md per wrapper; R7 pin versions, no floating latest; R8 prefer MCP for dsh, CLI for bash/Codex/CI.
- **Preferred DAW path** (`:74-80`): `dsh-reaper-mcp` first, CLI second, thin wrapper third. "schema from MCP tools.json wins."
- **Binary locations** (`:84-88`): RunPod `/opt/studio/bin`; ttt-ci minimal, no REAPER.
- **Rewrite checklist** (`:92-99`): 8 steps including "Smoke: `wfdj-<name> --json` exit 0 under studio user" (`:97`).
- **OS users ttt-ci** (`:107-112`): `wfdj` cannot sudo or log in (optional lock); `bryson` deploy + secret inject; `grayson` "Read RunPod API key by default: no" (`:111`).
- **Groups** (`:116-120`): `wfdj` = `wfdj` + optionally `bryson` (`:118`) reads `/etc/wfdj/env`; `wfdj-deploy` = bryson; `wfdj-media` = wfdj.
- **Grayson default** (`:122`): Slack `/music`, SSH only for Claude remotes.
- **RunPod pod users** (`:126-132`): `studio` primary; `vllm` optional separate user; MVP single `studio` runs vLLM + dsh + REAPER.
- **Agent identity matrix** (`:147-154`). Qwen pod-local secrets include "Gateway token for Jev only if needed on pod" (`:149`). Jev reaches Neon AI Gateway via HTTP (`:154`).
- **Actor logging** (`:156`): `actor_type` in `{curator, collaborator, crowd, system, agent}`.
- **Secrets flow** (`:162-176`): `/etc/wfdj/env` (service only); personal keys in `~bryson`, `~grayson`; RunPod template env subset (`:172-175`): HF_TOKEN, optional NEON_AI_GATEWAY_*, scoped DATABASE_URL (music role), studio paths. "NOT Slack tokens, NOT full RunPod API key on pod." Note: TAILSCALE_AUTHKEY_STUDIO is absent from this subset.
- **Secrets matrix** (`:178-186`): RUNPOD_API_KEY: wfdj yes, bryson debug only, grayson no, pod no. Drive SA: wfdj yes, bryson rare, grayson no, pod "yes (upload renders)" (`:185`).
- **Neon roles** (`:192-198`): wfdj_app, wfdj_music, wfdj_readonly (Grayson MCP), neon_owner migrations.
- **dsh profiles** (`:203-236`): `/home/studio/.dsh`, `.cli-hub`, `/studio/{projects,renders,manuals}` (`:211-218`). "One locked WFDJ Music profile" with Custom model -> `http://127.0.0.1:8000/v1`, `dsh-reaper-mcp` plus skill pack, path-jailed wrappers, `00-safety` skill always loaded (`:220-225`). ttt-ci Claude profiles: Neon MCP, "Claude profiles on ttt-ci do not mount RunPod REAPER MCP" (`:236`).
- **Trust boundaries** (`:242-260`): Slack -> bot (control); bot -> Neon, Gateway, RunPod HTTPS; when ON, bot -> pod via Tailscale 8000 only; pod has vLLM, dsh, REAPER, Neon music role, Gateway, Drive. "Pod does not hold Slack bot token" (`:258`).
- **Acceptance A1-A10** (`:266-277`): A2 `/etc/wfdj/env` unreadable by grayson (`:269`); A3 pod env has no Slack or RunPod key (`:270`); A5 wrapper rejects path escape outside `/studio` (`:272`); A7 `wfdj_music` cannot migrate or drop (`:274`); A8 Claude on ttt-ci cannot start GPU except through bot/queue (`:275`).
- **Build order** (`:283-292`).

### 1.5 `docs/slack-ops.md` (134 lines)

- **Channels** (`:9-16`): `#wfdj-ingest`, `#wfdj-grades`, `#wfdj-gen`, `#wfdj-stats`, `#wfdj-ops`, `#wfdj-brain`. Env-configurable (`SLACK_CHANNEL_*`, `:18`).
- **Progression ingest** (`:22-43`): Path A SoundCloud `WFDJ Review` poller; Path B `/review add` or paste in `#wfdj-ingest`, bot writes to playlist via Pro token (`:27`). Accept -> `library_assets`; "Does not start GPU" (`:33`).
- **Goals/work** (`:47-57`): `/goals`, `/work`, `/work add`, `/blocked`, `/checkin`.
- **Rubric** (`:61-76`): 10 fields (hook 1-5, dancefloor 1-5, brand fit 1-5, release-ready bool, overall 1-5, why_picked, best moments as `m:ss-m:ss` -> `song_highlights` -> `library_assets`, mix_setup, reference use enum, decision accept|reject).
- **Music slash commands** (`:80-90`): `/music start|stop|status|make [brief]|extend`. Idle 20 min, hard cap 4 h, pointer to runpod-ops.
- **Generate loop** (`:94-103`): "Only /music make enqueues a Neon jobs row (GPU path)" (`:98`); single-active lock; TikTok caption posted, "human taps publish" (`:103`).
- **Stats** (`:107-112`): `post_stat_snapshots` append-only; `post_scores`; `#wfdj-stats` summary.
- **Actors** (`:116-124`): Bryson = curator; Grayson = collaborator; bot = system; Qwen/Claude/Codex/Jev = agent.
- **Security notes** (`:130-134`): tokens in 1Password -> `/etc/wfdj/env`; "Bot should only join listed channels" (`:133`); Slack media URLs temporary, persist before relying (`:134`). No authorization check on slash commands is specified anywhere in the file.

### 1.6 `docs/agent-manual/` (README, SKILL, 00-safety, 01-session-bootstrap, 08-failure-recovery, 09-wfdj-workflows)

- **README.md** (17 lines): audience Qwen and Claude/Codex ops. Load order: SKILL.md, 00-safety.md, workflow chapter (09 or 01-08), Neon RAG (`library_assets`, lessons, playbooks) (`README.md:10-13`). Status: "Day-1 skeleton" (`:17`). Lists files 00, 01, 08, 09 only in practice; 02-07 are referenced nowhere.
- **SKILL.md** (47 lines): frontmatter name `reaper-harness`, DeepSeek Harness (dsh) (`SKILL.md:2-4`). Equivalent CLI shape `cli-anything-reaper --json <group> <command>` (`:14-17`, specifically `:17`). Command groups: project, track, midi, audio, fx, render, session (`:24-32`). Mandatory workflow: inspect -> plan -> mutate small steps -> render -> verify loudness -> undo on error (`:36-41`). Do-not list: no GUI clicks, no arbitrary Lua unless gated and logged, no theory-failing MIDI, no leaving GPU idle after render (`:46-47`).
- **00-safety.md** (7 lines): one undo step per mutation (`:3`); destructive tools `delete`, `render overwrite`, `execute_lua` require Jev allow or human ask (`:4`); respect `commercial_track` (`:5`); no overwrite of Drive paths (`:6`); stale bridge heartbeat -> stop mutating and surface to `#wfdj-ops` (`:7`).
- **01-session-bootstrap.md** (7 lines): confirm RunPod studio ON and REAPER bridge healthy (`:3`); `project open` WFDJ template (`:4`); `project describe`; only then import/MIDI; defer to 08.
- **08-failure-recovery.md** (8 lines, stub): bridge heartbeat missing -> stop, alert, restart bridge/REAPER (`:5`); render failed -> read JSON error, fix path/FX, retry once, then Slack (`:6`); bad edit -> `session undo` (`:7`); Jev denial -> do not retry the same call (`:8`).
- **09-wfdj-workflows.md** (20 lines, stub): three workflows: Drop from library (retrieve, import, light mix, render 15-30 s, post to Slack, no auto-publish, `:3-8`); Double-down owned element (`:10-13`); Inspect-first mix (`:15-20`).

---

## 2. Doc vs PRD: absorbed / dropped / contradicted

### 2.1 Absorbed (doc content the PRD carries forward)

| Doc item | Doc cite | PRD cite |
| --- | --- | --- |
| Idle 20 min auto-stop | runpod-ops.md:119 | PRD:514 |
| Hard cap 4 h | runpod-ops.md:121 | PRD:282, PRD:515-516 |
| Overnight 02:00 America/Chicago force stop | runpod-ops.md:122 | PRD:515-517, PRD:654 |
| Single-active lock (converted to DB partial unique index) | runpod-ops.md:61, :154 | PRD:289-291 (strictly stronger) |
| Health gate and timeout 300 s | runpod-ops.md:60, :75 | PRD:509-511 (split, see 2.3) |
| Stock retry max 3 | runpod-ops.md:75 | PRD:508 |
| Orphan reconciler 60 s | runpod-ops.md:61 | PRD:518-519 |
| Accept never starts GPU | runpod-ops.md:132; slack-ops.md:33, :96 | PRD:42, P3 at PRD:568 |
| Slack channels | slack-ops.md:9-16 | PRD:92-94, T4 at PRD:660 |
| Slash command set | slack-ops.md:82-88 | PRD:7.4 L521-523 |
| Tailscale tags control/studio, grants crew->control, control->studio :8000 | tailscale-acl.md:26-32, :116-120 | PRD:117-131 |
| Crew denied studio | tailscale-acl.md:81, :156 | PRD:141 |
| Four-layer cache, no Redis | ttt-ci-bootstrap.md:212-219 | ADR.md:90; PRD:476 |
| Drive SA JSON at `/etc/wfdj/gdrive-sa.json` | ttt-ci-bootstrap.md:159 | PRD:143 |
| CP1-CP10 backlog IDs | ttt-ci-bootstrap.md:341-354 | PRD:549-561 |
| Neon migrations through 0012 | ttt-ci-bootstrap.md:35, :324 | PRD:150 |
| Actor enum | access-and-cli-profiles.md:156; slack-ops.md:116-124 | PRD:84-96 |
| Namespace split QWEN_BASE_URL_POD / _CONTROL | runpod-ops.md:73-74 | PRD:476 no; canonical-names.md:55-57; gap-audit B12 |
| Wrapper path jail | access-and-cli-profiles.md:66, :272 | PRD:403 (different allowlist, see 2.3) |
| Jev tool-call gate on destructive verbs | access-and-cli-profiles.md:67 | PRD:405, PRD:351 |
| Undo wrapping | access-and-cli-profiles.md (implicit) | PRD:404 |

### 2.2 Dropped (in docs, absent or weakened in PRD)

| Doc item | Doc cite | Status in PRD |
| --- | --- | --- |
| Bot disconnect > 2 min alert to `#wfdj-ops` | ttt-ci-bootstrap.md:269 | Dropped. PRD CP8 lists only crash loops, disk >80%, pod ops_incidents (PRD:559). gap-audit S4 says this alert is "unimplementable as written" (gap-audit-final.md:76). |
| Slack Socket Mode scopes and token types | ttt-ci-bootstrap.md:309 | Dropped. PRD has no scope list. |
| Slack `channels:join` / private channel history scope | Not in docs | Absent in both. |
| Tailscale SSH `ssh` block and `check` mode | tailscale-acl.md:127-148; T8 at :232 | Dropped. PRD grants block has no ssh section (PRD:121-137). |
| `tag:wfdj-peer` | tailscale-acl.md:32, :41 | Dropped. |
| ICMP grants | tailscale-acl.md:104-125 | Dropped. |
| ufw hardening detail on ttt-ci and pod | tailscale-acl.md:167-179; ttt-ci-bootstrap.md:69 | Partially: PRD:109 mentions ufw in one sentence. No pod ufw. |
| `vllm` as separate OS user | access-and-cli-profiles.md:129 | Dropped (acceptable MVP simplification, not stated). |
| Rewrite pipeline R1-R8 | access-and-cli-profiles.md:59-70 | Dropped. PRD refers to `wfdj-reaper-proxy` (PRD:401-405) but not R1-R8. |
| Anthropic/OpenAI personal keys placement | ttt-ci-bootstrap.md:146-147, :161 | Dropped from PRD secrets matrix (PRD:142-144). |
| `GITHUB_DEPLOY_KEY` / PAT for deploy pull | ttt-ci-bootstrap.md:150 | Dropped. |
| `op` CLI and vault inject mechanism | ttt-ci-bootstrap.md:89; PRD:72 mentions 1password-cli | Partially. No unattended auth. |
| Logrotate, chrony, time sync | ttt-ci-bootstrap.md:70-71 | Partially (CP10 at PRD:561). Chrony absent. |
| Idle warning as DM/channel ping at 5 min before stop | runpod-ops.md:120 | Replaced by 15 min warning with Extend button (PRD:514). |
| Crash handling: pod ERROR/EXITED -> OFF + alert | runpod-ops.md:124 | Not in PRD state machine (PRD:507-519 has no pod-status polling). |
| Terminate pod on template change | runpod-ops.md:126 | Dropped. |
| Bot joins only listed channels | slack-ops.md:133 | Dropped. |
| Rotation of pod/studio auth key | tailscale-acl.md:242 | Dropped from PRD. |
| Pod Tailscale join fallback to RunPod HTTPS proxy | tailscale-acl.md:205 | Dropped. (Dropping is safer, but must be decided explicitly.) |
| Deploy path: `git pull --ff-only` | ttt-ci-bootstrap.md:292 | Generalized at PRD:558 as "git pull -> build -> migrate -> restart". |
| TZ=America/Chicago and LOG_LEVEL env | ttt-ci-bootstrap.md:377-378 | Dropped. |
| `/var/cache/wfdj/http` 24 h TTL | ttt-ci-bootstrap.md:226 | Dropped (PRD:476 lists http with 72 h). |
| Access doc acceptance A1-A10 | access-and-cli-profiles.md:266-277 | Not repeated in PRD. A2, A3, A7, A8 are security acceptance criteria. |
| Agent manual load order and 00-safety rules | README.md:10-13; 00-safety.md | Partially referenced at PRD:591-592. |

### 2.3 Contradicted (doc says one thing, PRD says another, or docs disagree with each other)

| # | Topic | Doc says | PRD says | Severity |
| --- | --- | --- | --- | --- |
| C1 | `tagOwners` for `tag:wfdj-studio` | owners only (tailscale-acl.md:41-42; ttt-ci-bootstrap.md:141 "tag wfdj-studio only") | `["group:wfdj-owners", "tag:wfdj-control"]` (PRD:119) | High. Control host can apply the studio tag, enabling a compromised control node to mint studio-tagged keys or nodes. |
| C2 | Owners -> studio :8000 | Not granted. Owners reach 8000 only via SSH tunnel if needed (tailscale-acl.md:73, :213) | Granted: `tcp:22, tcp:8000` (PRD:135) | Medium. |
| C3 | Crew SSH identities | Crew SSH to control as `grayson` and `bryson` (tailscale-acl.md:135-140) | Crew SSH to control, no user restriction (PRD:123-126) | High. Both are wrong in different ways. See section 3.1. |
| C4 | Grant port syntax | `"ip": ["22", "icmp"]` (tailscale-acl.md:104, :109, :114, :119, :124) | `"ip": ["tcp:22"]`, `"tcp:8000"` (PRD:125, :130, :135) | Medium. Need verification (section 5). The two docs disagree and cannot both be canonical. |
| C5 | ssh check mode | Required for root on control and studio (tailscale-acl.md:129-146; T8 at :232) | Not present in PRD policy | High. |
| C6 | Access to vLLM from owners via tunnel | Owners break-glass only (tailscale-acl.md:213) | Direct grant (PRD:135) | Covered by C2. |
| C7 | Health gate total budget | 300 s total (runpod-ops.md:60, :75; gap-audit B3 at gap-audit-final.md:33; impl-plan.md:123) | 180 s Stage A + 300 s Stage B = up to 480 s (PRD:510-511) | Medium. Either the doc or the PRD is wrong. Stage B alone is 300 s after container up, so the total budget differs. |
| C8 | Stock retry backoff | "auto-retry N times" (runpod-ops.md:99), `RUNPOD_STOCK_RETRY_MAX=3` (:75) | 0 s, 15 s, 45 s (PRD:508) | Medium. gap-audit S1 says 30 s, 60 s, 120 s (gap-audit-final.md:73). Three different schedules. |
| C9 | Stop vs terminate | Prefer stop, keep volume (runpod-ops.md:126); orphan reconciler "Stop RunPod pods" (runpod-ops.md:61) | Terminate on health timeout, orphan, and 02:00 force (PRD:511, :518-519, :517 "unconditional RunPod termination") | High. Stop vs terminate changes disk persistence, which affects the render-save assumption (section 3.2 item 7). |
| C10 | Hourly GPU rate | Community ~$1.69 mentioned as stock fallback (runpod-ops.md:69) | `hourly_rate_usd` default 2.690 (PRD:285); "$2.69/hr" used in cost language (PRD:299) | Low. No source for either. Unreconciled. |
| C11 | Music->pod proxy location | "Music->pod client ttt-ci worker, HTTP to QWEN_BASE_URL_CONTROL while session ON" (runpod-ops.md:62) | ttt-ci probes :8000 for health only; pod worker runs dsh locally (PRD:585, R7) | High. If the runpod-ops reading is right, prompts flow through ttt-ci. The PRD reading keeps them on the pod. Must be decided. |
| C12 | Drive media storage | Service account folders shared with SA as Editor (ttt-ci-bootstrap.md:318) | Google Workspace Shared Drive required; consumer SA has 0 GB (PRD:367, :557, :638) | High. The bootstrap checklist would fail the upload path. |
| C13 | Cache TTL for Slack files | 7 days (ttt-ci-bootstrap.md:217, :373) | 72 h (PRD:476, :556) | Medium. |
| C14 | Exports TTL | 2 days (ttt-ci-bootstrap.md:218, :374) | Not mentioned | Low. |
| C15 | Disk alert threshold | Free disk < 15% -> stop downloads and alert (ttt-ci-bootstrap.md:236) | Disk > 80% used -> alert (PRD:559) | Low. 85% used vs 80% used. |
| C16 | Cache budget | `/var/cache/wfdj` under 10 GB (ttt-ci-bootstrap.md:122) | No budget; PRD adds `/var/cache/wfdj/video` (PRD:476) absent from bootstrap dirs (ttt-ci-bootstrap.md:111-120) | Low. |
| C17 | Renders retention | Not in bootstrap | 30 days on pod (PRD:561, :650, :583 CP10) | Low. But see section 3.2 item 7. |
| C18 | Migrations ceiling | Apply `0001` -> `0012` (ttt-ci-bootstrap.md:35; canonical-names.md:7) | PRD says single source is 0001-0012 (PRD:150), but roles are `0013 / Ops Runbook` (PRD:176) | Low. canonical-names permits 0013 but PRD's own statement at :150 says 0001-0012 is the complete set. |
| C19 | Pod secret subset | Pod gets HF_TOKEN, optional Gateway, scoped DATABASE_URL, studio paths (access-and-cli-profiles.md:172-175); Drive SA "upload renders" yes (:185) | Pod gets DATABASE_URL_MUSIC, NEON_AI_GATEWAY_KEY, HF_TOKEN, "scoped Shared Drive / R2 media credentials" (PRD:144) | Medium. "Scoped" Drive credentials are not possible with a service-account JSON that holds all shared folders. PRD omits TAILSCALE_AUTHKEY_STUDIO, which tailscale-acl.md:188 requires on the pod. |
| C20 | Gateway token name | `NEON_AI_GATEWAY_TOKEN` (ttt-ci-bootstrap.md:137) | `NEON_AI_GATEWAY_KEY` (PRD:143, :144) | Low. Naming drift. |
| C21 | Qwen base URL name | Split vars (canonical-names.md:55-57; runpod-ops.md:73-74) | Bare `QWEN_BASE_URL` in tailscale-acl.md:203 and neon-ai-gateway.md:80 | Medium. Canonical-names says do not use bare name. |
| C22 | Agent CLI entry point | Public verb `wfdj-reaper` via path-jailed wrapper (access-and-cli-profiles.md:63, :78) | SKILL.md tells agent to use raw `cli-anything-reaper` (agent-manual/SKILL.md:17) | High (section 3.4). |
| C23 | Path jail allowlist | `/studio/projects`, `/studio/renders`, `/var/lib/wfdj/media` (access-and-cli-profiles.md:66) | `/studio/{projects,renders,templates,samples,references,manuals}` + `/tmp/wfdj-staging` (PRD:403) | Medium. Different sets; `/var/lib/wfdj/media` does not exist on pod; `/tmp` is writable by other processes. |
| C24 | Jev destructive verb list | `track.delete`, `render.overwrite`, `lua.execute`, `project.clear` (PRD:405); plus `rm` (access-and-cli-profiles.md:67) | `delete`, `render overwrite`, `execute_lua` (00-safety.md:4) | Medium. `project.clear` and `rm` are absent from the agent manual. |
| C25 | Golden path count | PRD requires Golden Paths #1-#4 (PRD:592, A8-A9 at PRD:593) | agent-daw-manual.md:227 says #1-3 | Low. |
| C26 | Idle extend mechanism | `/music extend` bumps `last_activity_at` (runpod-ops.md:91) | `/music extend` / button sets `idle_snooze_until` (PRD:281, :514) | Low. Different columns, same intent. Extends are unbounded apart from hard cap. |
| C27 | Who owns the 02:00 hour | Watchdog owns it (ttt-ci-bootstrap.md:206) | Watchdog owns it (PRD:517), plus a 01:45-02:00 drain not in docs (PRD:517) | Medium. The drain is a PRD addition not reflected in runpod-ops.md:122. T11 is still open (PRD:667; canonical-names.md:172). |
| C28 | Agent-manual playbook names | Playbook codes `reaper.bootstrap`, `reaper.mashup_drop`, `reaper.mastering_qa` (PRD:236) | Manual files are `01-session-bootstrap`, `08-failure-recovery`, `09-wfdj-workflows`. No mashup_drop, no mastering_qa | Medium. |
| C29 | Owners' break-glass to studio | "owners -> studio: break-glass SSH as studio/root with check" (tailscale-acl.md:141-147) | Owners SSH studio, no check mode (PRD:133-135) | High. Break-glass without check mode is unaudited root access on a GPU node that has DB and Drive credentials. |
| C30 | Slack ack timing | "ack within 3 s" implied by Slack | "< 1,500 ms" (PRD:523) | Not a contradiction. Confirm 3 s is the Slack hard limit. Keep 1.5 s as the internal target. |

---

## 3. Logic errors and control-flow risks

### 3.1 Secrets exposure

1. **Grayson can reach `bryson` on ttt-ci.** tailscale-acl.md:135-140 grants crew SSH to ttt-ci as `grayson` and `bryson`. access-and-cli-profiles.md:118 includes `bryson` in group `wfdj`, which reads `/etc/wfdj/env` (0640 root:wfdj). That file contains RUNPOD_API_KEY (`ttt-ci-bootstrap.md:145`), Slack tokens (`:142-144`), and DB URLs (`:134`). A Grayson login as `bryson` reads all of them. This directly contradicts access-and-cli-profiles.md:111 ("Read RunPod API key by default: no"), :269 (A2), and PRD:143. **Fix:** remove `bryson` from the crew ssh accept list, and keep `bryson` out of `wfdj` group unless strictly needed.
2. **One env file for three services.** ttt-ci-bootstrap.md:200 `EnvironmentFile=/etc/wfdj/env` is shared by bot, worker, and watchdog. The bot parses untrusted Slack input (slash command text) and yet has RUNPOD_API_KEY. Any bot RCE gives billing control. **Fix:** per-service env files (bot: Slack only; worker: Neon, Drive, RunPod; watchdog: RunPod and Neon).
3. **Pod receives Tailscale auth key via RunPod template env.** tailscale-acl.md:188 requires TAILSCALE_AUTHKEY_STUDIO on the pod, but the pod env subsets in access-and-cli-profiles.md:172-175 and PRD:144 omit it. Whichever way it is delivered, RunPod template env is readable by anyone with RunPod console access. Ephemeral keys reduce, but do not remove, the risk.
4. **REAPER license key is not in any secret map.** T10 (PRD:666) and gap-audit B7 (gap-audit-final.md:37) say the license key lives in 1Password, but no secrets table (ttt-ci-bootstrap.md:130-152; access-and-cli-profiles.md:178-186; PRD:142-144) lists it or says where it is injected on the pod.
5. **Drive/R2 credentials on the pod are not scoped.** PRD:144 says "scoped Shared Drive / R2 media credentials." access-and-cli-profiles.md:185 gives the pod the Drive SA with "upload renders." A Drive SA JSON has access to every folder shared with it. A compromised pod can read and write the whole media tree. R2 can be scoped per prefix; Drive cannot in the same way.
6. **Drive link sharing mode is not specified.** PRD:363-365 and PRD:460-462 post Drive links to Slack, but no doc says whether links are "anyone with link," restricted, or domain-only. Unreleased masters may be exposed.
7. **Slash-command brief is untrusted data flowing into an agent with write privileges.** PRD:49 and PRD:90 pass `/music make [brief]` into dsh. The pod DB role can INSERT generations and decision_log, UPDATE job leases, and insert ops_incidents (PRD:179). Drive upload is available. No doc describes input sanitization, length limits, or egress allowlisting for the pod. Prompt injection via brief or via lyric text (WhisperX output, PRD:379) can reach these tools.
8. **Unrestricted pod egress.** Nothing restricts the pod to Neon, Drive/R2, Gateway, and HF. The pod holds DB, Gateway, Drive, and HF credentials (PRD:144, access-and-cli-profiles.md:172-175). A compromised dependency (Surge, sfizz, allin1, Matchering, or a community dsh plugin, which PRD:144 itself names as a risk) can exfiltrate all of them.
9. **1Password unattended auth is undefined.** ttt-ci-bootstrap.md:89 and PRD:72 mention `op` CLI, but no doc describes the service-account token that the host needs to run `op inject` at boot or on deploy, where it is stored, or how it is rotated. Without it, CP3 (PRD:554) is not implementable headlessly.
10. **vLLM auth.** No `--api-key` on vLLM is mentioned. Combined with the proxy fallback (tailscale-acl.md:205), an unauthenticated inference endpoint is reachable from the internet if RunPod exposes the port. See section 3.3 item 9.
11. **Logs.** ttt-ci-bootstrap.md:263 says never log tokens, but PRD:467 (`decision_log`) and PRD:519 (`ORPHAN_KILLED` logging) store full candidate payloads and pod API responses. RunPod API responses may include env values. Not verified; must be redacted.

### 3.2 Race conditions

1. **Stale STARTING row blocks all future starts.** PRD:289-291 holds the unique index on STARTING, ON, DRAINING. PRD:506-508 inserts the row before creating the pod. If ttt-ci crashes between INSERT and RunPod create (or the create call fails without a status update), the row remains STARTING. Nothing in PRD:506-519 expires a STARTING row that never got a pod_id. All subsequent `/music start` calls return "already starting." **Fix:** a timeout on STARTING rows with null `runpod_pod_id` (for example 3 min) that sets ERROR, plus a sweep.
2. **Reconciler kills mid-create pods.** `runpod_pod_id` is NULL until the RunPod create response is persisted (PRD:271, PRD:277). PRD:518-519 terminates any RunPod pod that does not match an active Neon row. If the reconciler runs between the RunPod create response and the UPDATE that stores `runpod_pod_id`, it terminates a legitimate pod. This is the start path, so the failure is a wasted boot and a lost session, not an orphan. **Fix:** a grace period per pod (for example 5 min since created), and match on pod ID.
3. **Reconciler can match on a tag RunPod may not support.** PRD:518 says "all running/starting pods tagged `wfdj-studio`." RunPod's pod tagging is not verified (section 5). If tags are unsupported, the reconciler either matches nothing (orphans survive) or matches by name prefix (any pod named like it is killed).
4. **Reconciler also kills break-glass pods.** Any pod Bryson starts by hand in the RunPod console, for debugging, is terminated within 60 s by PRD:518-519 unless it is named or tagged to be excluded. Not documented as intended.
5. **Two starts at once, and new start during STOPPING.** PRD:291 excludes STOPPING from the lock. A `/music start` issued while the prior pod is still stopping inserts a new row. The new pod joins Tailscale as `wfdj-music` (tailscale-acl.md:188). If the old node is still registered, Tailscale assigns a suffixed name (for example `wfdj-music-1`), and `QWEN_BASE_URL_CONTROL=http://wfdj-music:8000` (runpod-ops.md:74) resolves to the old node. Health gate (PRD:509-511) then passes or fails against the wrong pod. Not verified: MagicDNS collision behavior. **Fix:** include STOPPING in the lock, and wait for Tailscale logout or RunPod confirmation before releasing the lock.
6. **Concurrent `/music make` jobs.** PRD:508 says the second caller "catches 23505 ... replies Studio is already starting/ON." That is a Slack reply, not a job state. PRD:249 `auto_boot_gpu` jobs are enqueued by the worker. The docs do not say whether the second job stays `queued`, fails, or is re-driven when the pod becomes ON. Also: `claimed` jobs (PRD:485-498) are claimed by `queue_name='pod'` pollers only when the pod is ON (PRD:482), so jobs can sit `queued` indefinitely if the boot fails.
7. **Drain assumes local save survives.** PRD:517 gives in-flight renders 15 minutes "to save to `/studio/projects`" before unconditional termination. PRD:581 (R3) says the network volume persists only `/studio/{templates,samples,references,manuals}`. `/studio/projects` and `/studio/renders` are therefore on the container disk, which is lost on termination (per PRD's own "terminate" wording). The 15-minute drain buys nothing unless outputs are uploaded before the stop. The same applies to deconstruct outputs (PRD:368-375) and `/studio/renders` pruning (PRD:561). **Fix:** either put projects and renders on the volume, or make upload-to-Drive/R2 the completion criterion for each job before the drain exits.
8. **Manual `/music stop` during an in-flight job.** PRD:514 and runpod-ops.md:114 define a stop path, but not what happens to `claimed`/`running` pod jobs. Only the 01:45 drain is specified. A manual stop during a render kills the render. The job lease then expires (900 s, PRD:503) and the job is re-queued to a pod that is not running, or dead-lettered.
9. **Stop verification.** After `/music stop`, the docs say "end session" and "GPU billing stopped" (runpod-ops.md:88). No step verifies that RunPod reports the pod as EXITED/terminated. If the RunPod call fails, the row is written OFF and the pod keeps billing until the reconciler (60 s) notices, which depends on the tag issue in item 3.
10. **Idle timer paused by a heartbeating worker.** PRD:503 extends `lease_expires_at` every 30 s while the worker is alive. PRD:512-513 pauses the idle countdown while any pod job has `lease_expires_at > now()`. A worker whose REAPER bridge has hung (no progress, but the Node/Python worker loop is alive) keeps the lease alive forever. The pod bills until the 4 h hard cap. At the PRD's own $2.69/h (PRD:285, unverified), that is about $10.76 per wedged session, and it repeats each day. **Fix:** lease heartbeat must carry a progress counter. Idle pause requires progress, plus a per-job wall-clock deadline.
11. **Lease TTL and crash recovery.** A crashed worker leaves the idle timer paused for up to WORKER_LEASE_TTL_SEC=900 s (PRD:503), then the idle countdown needs another 15 to 20 min (PRD:514). Effective worst-case idle before stop is about 35 min, not 20.
12. **Watchdog sweep races with worker completion.** PRD:503 sweeps stale jobs every 60 s and moves them back to `queued` if attempts < max. If a worker finishes a job just after the sweep moved it back, the same job runs twice (double render, double Drive upload, double `generations` row). No idempotency key is specified for `generations` or Drive upload.
13. **Model boot time vs health timeout.** PRD:509-511 allows 300 s after container-up for vLLM readiness. The first boot downloads FP8 weights to the network volume (PRD:581; runpod-ops.md:56). A cold boot of a 27B model with 262K context and MTP may exceed 300 s. The timeout then terminates the pod (PRD:511 "terminates the pod immediately"), and the next start repeats the download. The doc does not say whether the volume keeps partial downloads. **Fix:** distinct first-boot timeout, and a retry that continues the download.
14. **DST and the drain window.** PRD:517 says the 01:45-02:00 CT window is handled "cleanly" across DST. On fall-back night, 01:00-01:59 occurs twice, so the window occurs twice. On spring-forward, 02:00 does not exist, and the 02:00 force-stop may fire at 03:00 local or be skipped. Not specified. Also PRD:533 nightly rollup at 03:00 and ttt-ci-bootstrap.md:231 cron at 03:15 both need the same TZ handling.
15. **Hard cap vs deconstruct batch.** PRD:368-369 drains all `deconstruct_track` jobs before REAPER opens on boot. A large batch consumes the 4 h hard cap (PRD:282) before any make runs, and the hard-cap stop (PRD:516) can interrupt a deconstruct mid-file. No per-job deadline or resume is defined beyond the lease.
16. **`/music extend` is unbounded.** PRD:281 and PRD:514 allow repeated extends. Only the 4 h hard cap bounds it. Consider a max-extends count or a total-extension cap.
17. **Watchdog tick and reconciler overlap.** PRD:512 ticks every 30 s; PRD:518 reconciles every 60 s. Both call RunPod and Neon. No concurrency guard or lock is specified, so overlapping runs can double-terminate or double-write `stop_reason`.

### 3.3 Missing timeouts and retries

1. RunPod create/start/stop/terminate calls: no HTTP timeout, no idempotency key, no backoff except the stock retry (PRD:508). Create timeouts can create orphans (3.2 item 2).
2. RunPod status polling: no interval or timeout stated beyond the 60 s reconciler.
3. Tailscale join during STARTING: PRD:509 Stage A says "<= 180 s" to reach RUNNING and join Tailscale, but no mechanism enforces it, and no doc defines what happens if RUNNING but not joined.
4. vLLM readiness: 300 s (runpod-ops.md:60; PRD:511), no first-boot allowance (3.2 item 13).
5. Jev calls: no timeout stated. Fail-open and fail-closed are defined (PRD:348-351), but a hung request is neither. A hang could block the gpu_start_gate indefinitely.
6. Slack file download and Drive upload: no timeout, no chunked resume stated (ttt-ci-bootstrap.md:283 says worker "must upload or mark failed," without a deadline).
7. Render jobs: no maximum wall time. A REAPER render that never completes holds the lease (3.2 item 10).
8. dsh agent loop: no maximum turns or token budget. The 12,000-token ScaleDown trigger (PRD:353) bounds input only.
9. Neon queries: no statement timeout set. The `SKIP LOCKED` claim query (PRD:492-500) is fine, but a long-running transaction holds row locks.
10. Watchdog and reconciler: no per-tick deadline. A slow RunPod API response can overlap ticks (3.2 item 17).
11. Stop verification: no timeout (3.2 item 9).
12. `/music make` boots: the Slack ack target is 1.5 s (PRD:523). The rest of the path (RunPod create with 3 retries of up to 45 s backoff, then 300 s health) runs after ack. The user-visible status message staleness is not bounded.

### 3.4 Agent safety and CLI gaps

1. **SKILL.md bypasses the wrapper.** agent-manual/SKILL.md:17 gives the raw form `cli-anything-reaper --json <group> <command>` as the "equivalent CLI shape." access-and-cli-profiles.md:63 and :78 say the public verb is `wfdj-reaper`, which carries the path jail and Jev hook. PRD:401-405 says dsh must connect "exclusively through `wfdj-reaper-proxy`." A dsh agent reading SKILL.md could call the raw binary.
2. **Path allowlist mismatch.** Discussed at C23. `/tmp/wfdj-staging` is world-writable on the pod. realpath-at-check vs open-at-use (TOCTOU) is not addressed. Symlinks inside `/tmp/wfdj-staging` pointing to `/studio/...` or outside are not addressed.
3. **Verb list mismatch.** C24. `project.clear` is missing from the agent manual and from 00-safety.md:4. `rm` is missing from the proxy list (PRD:405).
4. **Fail-closed behavior is not in the manual.** PRD:350-351 says destructive gate fails closed on outage. 00-safety.md:4 says "require Jev allow or human ask" and does not state the outage behavior. An agent could ask a human in Slack during an outage when it should deny.
5. **Bridge restart can lose unsaved work.** 08-failure-recovery.md:5 says "restart bridge/REAPER." Does not say save first or snapshot the project. 00-safety.md:7 says stop mutating on stale heartbeat, which is correct, but 08 then restarts without a save-or-discard decision.
6. **Auto-recovery on QA failure.** PRD:451 says dsh gets the QA report, runs `session undo` or adjusts gain once, re-renders, and on second failure writes ops_incidents. 08-failure-recovery.md:6 says "retry once; then Slack." Equivalent in intent, but the manual does not say what counts as a "fix," and `session undo` after a non-mutating render failure is a no-op.
7. **Jev answerability warning is not a gate.** PRD:348 says `answerable_prob < 0.35` "warn Slack before booting GPU," but the GPU has already booted in the `/music make` path (PRD:425-426). The warning does not prevent the boot. The docs do not say whether the warning blocks the make.
8. **Pod-side egress and secrets** (see 3.1 item 8).
9. **Commercial-track enforcement.** PRD:435 says `wfdj-theory-check` enforces `commercial_track = 'commercial_clear'` on 100% of assets for Gear 2. The manual (00-safety.md:5) says "respect commercial_track" with no check. Enforcement location is not stated in any manual.

### 3.5 Single points of failure

1. **ttt-ci is the only billing guard.** Watchdog owns idle, hard cap, 02:00, and orphan reconciliation (ttt-ci-bootstrap.md:206; PRD:512-519). If ttt-ci is down, all four stop. No RunPod-side auto-stop, no pod-local timer, no dollar budget cap, no RunPod spend alert is specified. This is the largest billing risk in the stack.
2. **ttt-ci hosts everything else too.** Bot, worker, watchdog, Claude/Codex tmux, Tailscale control node, deploy, and cache all share one 4 vCPU / 15 GB host (ttt-ci-bootstrap.md:5). PRD:478 proposes cgroup isolation, which mitigates but does not remove the shared failure domain.
3. **Single Neon database with PITR only.** ttt-ci-bootstrap.md:279 names PITR as the only backup. PITR retention is not stated. No logical dumps, no off-provider copy of append-only tables (feedback_events, decision_log, post_stat_snapshots, provenance_events, PRD:178). If Neon loses the project, the learning ledger is lost.
4. **Single availability zone for network volume.** PRD:508 says the volume is pinned to one AZ. Stockout in that AZ is not retryable by PRD:508 retries. No fallback path (new volume, different region, or community cloud with re-download) is described.
5. **Bryson is the sole holder of owner-level access.** He is the only owners group member (tailscale-acl.md:58-60), the only person who can apply tags (tailscale-acl.md:34), holds RunPod billing (ttt-ci-bootstrap.md:330), owns 1Password, and is the only human who can rotate keys (ttt-ci-bootstrap.md:173-180). No break-glass procedure for his absence is described.
6. **Slack is both the control UI and the alert channel.** If Slack is down, `/music stop` is unavailable and alerts do not post (ttt-ci-bootstrap.md:261-283). Watchdog still runs, but it cannot notify.
7. **Tailscale control plane.** Tailscale is a SaaS coordination plane. If it is down, control->studio health gate fails (tailscale-acl.md:189), causing health_timeout and terminate (PRD:511). No fallback exists except the unsafe proxy URL (tailscale-acl.md:205).
8. **Jev / Neon AI Gateway.** Fail-open or fail-closed per call site (PRD:348-351). The gpu_start_gate fails closed for automated triggers, so an outage blocks `/music make` automation, and the docs do not say what that means to the user beyond "allow explicit human /music start if lock is clear" (PRD:350).

### 3.6 Monitoring and alerting gaps

1. **Watchdog has no watchdog.** No `OnFailure=` unit, no heartbeat file or DB row checked by an external party, no external dead-man switch. gap-audit S4 names this and recommends an external cron or uptime ping (gap-audit-final.md:76), but the PRD does not include it.
2. **Bot disconnect alert dropped** (2.2). This was the only alert for "bot down."
3. **No RunPod billing or spend alert.** cost_daily is written (PRD:533) but no threshold alert is specified.
4. **No pod liveness or GPU metrics.** No check that vLLM is actually serving after the health gate passes (only at start). No GPU utilization, no VRAM, no OOM detection. PRD:512 idle logic has no "is the GPU doing anything" signal.
5. **No alert on lease sweeps or dead letters beyond "alerting #wfdj-ops"** (PRD:503). No rate threshold.
6. **No alert on 23505 contention rate** or on STARTING rows older than expected (3.2 item 1).
7. **No disk alert on the pod.** Container disk fill on the pod is not covered; PRD:559 covers ttt-ci only.
8. **No restore drill.** CP9 (PRD:560) is a secret rotation drill only. Neon PITR restore and VPS rebuild from scratch (ttt-ci-bootstrap.md:363 claims "VPS loss != total data loss") have no test.
9. **Log retention.** journald defaults plus logrotate (ttt-ci-bootstrap.md:71). No central log store. Pod logs are not forwarded anywhere (PRD:519, :561).
10. **Slack alert fan-out.** Alerts go to channels, not to a paging channel. Idle stop and hard cap post to `#wfdj-ops` (ttt-ci-bootstrap.md:271) and optionally DM. No escalation if nobody reads ops.

### 3.7 Orphan pod risk scenarios

| Scenario | Current defense | Gap |
| --- | --- | --- |
| ttt-ci crashes after RunPod create, before pod_id stored | Reconciler (PRD:518) | Reconciler may kill it (3.2 item 2), or it may not match (item 3). If the watchdog is also down, nothing stops it. |
| RunPod create times out, pod actually created | None documented | No idempotency key; reconciler is the only defense. |
| `/music stop` RunPod call fails | Reconciler, 60 s | Depends on tag matching (item 3). |
| Pod started manually by Bryson in RunPod console | Reconciler kills it | Not documented as intended. |
| Pod crashes but RunPod shows RUNNING | runpod-ops.md:124 says mark OFF | No pod status check in PRD. Idle timer may pause (lease) and bill. |
| ttt-ci down for hours | None | Pod bills to hard cap if the hard cap is the only stop, but the hard cap check is also on ttt-ci (PRD:515). Pod runs indefinitely. |
| Tailscale node left behind after pod terminate | Ephemeral key (tailscale-acl.md:50) | Not verified: ephemeral node auto-removal timing. Stale node can hijack `wfdj-music` name (3.2 item 5). |
| Network volume left attached to a terminated pod | Not discussed | Volume is not billed as compute but storage costs continue; not discussed. |

---

## 4. Agent-manual gaps

### 4.1 Files 02-07 are missing

The manual directory contains: `README.md`, `SKILL.md`, `00-safety.md`, `01-session-bootstrap.md`, `08-failure-recovery.md`, `09-wfdj-workflows.md`. Files `02` through `07` do not exist. README says the manual is a "Day-1 skeleton" (README.md:17), and lists 00-09 as the target (README.md:12). PRD A3-A4 (PRD:591) lists the target chapters by name:

| PRD chapter name (PRD:591) | Likely file | Status |
| --- | --- | --- |
| `bootstrap` | 01-session-bootstrap.md | Present (7 lines, stub) |
| `inspect` | 02 | Missing |
| `routing` | 03 | Missing |
| `midi-harmony` | 04 | Missing |
| `library-import` | 05 | Missing |
| `fx-mix` | 06 | Missing |
| `render-loudness` | 07 | Missing |
| `recovery` | 08-failure-recovery.md | Present (stub) |
| `workflows` | 09-wfdj-workflows.md | Present (stub) |

The 02-07 mapping above is inferred from the PRD's ordered name list. The PRD does not say which number maps to which name. The senior auditor should confirm the mapping.

### 4.2 What each missing chapter needs to cover

- **02 inspect:** the `project status`, `project describe`, `track list`, `fx list` JSON shapes and exit codes (access-and-cli-profiles.md:65 defines 0/1/2/3). Heartbeat semantics (SKILL.md:32; 00-safety.md:7). The "inspect-first mix" procedure currently in 09 (09-wfdj-workflows.md:15-20) belongs here.
- **03 routing:** the five `.rpp` templates (`TechHouse_126`, `FestivalEDM_128`, `CountryEDM_130`, `MelodicBass_140`, `OpenFormat_Mashup`, PRD:413). Bus map and track numbers (PRD:414-420). Sidechain Aux channels 3/4 (PRD:414). Mapping from `genre_cards.template_rpp_name` (PRD:186). Which template a given brief opens.
- **04 midi-harmony:** the `wfdj-theory-check` rules exactly as in PRD:386-395: Camelot compatibility (with the transposition guardrail), tempo ratio and +/-12% stretch, phrase boundary (4/8/16/32 bars anchored to allin1 downbeats), single bass and single lead vocal law with 24 dB/oct HPF >=180 Hz during crossover, diatonic filter and E2 (82.4 Hz) sub cutoff. Error JSON schema returned to dsh.
- **05 library-import:** `audio import` and `place item` contracts; `library_assets.asset_kind` values (PRD:195); `mix_setup` JSON keys (entry bar, HPF Hz, formant bounds, PRD:195); commercial-track check; path-jail allowlist (must match the proxy list, see C23); fail-on-missing-file.
- **06 fx-mix:** `fx load-preset` syntax (PRD:408); Surge XT preset tags; sfizz usage; ReaSamplOmatic; WFDJ_Transition_Washout.jsfx macro (PRD:419); ReaComp sidechain values (PRD:415-419); Bass Manager mono below 120 Hz; master -6.0 dBFS peak headroom (PRD:420); pitch-shift clamp (+/-3, soft 2, PRD:391).
- **07 render-loudness:** render command and settings (44.1 kHz, 24-bit, PRD:431); two loudnorm passes (PRD:442-443); Matchering invocation (PRD:440); audio QA checks exactly as in PRD:444-451 including the owned-solo check; what `qa_report` JSON looks like; one-retry rule. Note an internal inconsistency to resolve before writing: target is -8.8 LUFS with window [-9.5, -8.2] (PRD:442) but the QA drift window is [-10.5, -7.5] (PRD:448).

### 4.3 Gaps inside existing files

- **SKILL.md** does not give exit codes, error JSON schema, or the `wfdj-reaper` wrapper name. It gives `cli-anything-reaper` (SKILL.md:17), which is wrong per section 3.4 item 1.
- **00-safety.md** does not list the full destructive verb set (C24), does not state fail-closed on Jev outage (3.4 item 4), and does not mention the path jail, the undo wrap, or the commercial-track enforcement location.
- **01-session-bootstrap.md** says "project open WFDJ template" (01:4) without naming the template or the rule for choosing one (genre card, PRD:186).
- **08-failure-recovery.md** is 5 rows. Needed rows: Jev outage (fail-open vs closed per call site, PRD:347-351); pod preemption or disconnect mid-render; Tailscale join failure from the pod side; vLLM OOM or context overflow at 262K; REAPER crash with unsaved project (3.4 item 5); Neon unreachable during artifact write; Matchering or audio-QA double failure (PRD:451); Drive upload failure (CP6); network volume AZ stockout (PRD:508); lease expired mid-render (3.2 item 12).
- **09-wfdj-workflows.md** covers "Drop from library" (PRD workflow-like), "Double-down owned element," and "Inspect-first mix." It does not cover:
  - **Workflow A, Gear 1 mashup with owned element hook** (PRD:424-431). This is the core Gear 1 product and includes the 3.0-5.0 s solo window requirement and the `official_sounds.status = 'live_on_tiktok'` gate (PRD:24-26; PRD:458). The gate is checked by `wfdj-video-prep` on ttt-ci, not by the agent, so the manual should say the agent must not render a publishable clip if the sound is not live.
  - **Workflow B, Gear 2 sprint** (PRD:433-436).
  - **Playbook `reaper.mashup_drop`** (PRD:236) is not present.
  - **Golden paths** (C25). 09 contains none.
- **README.md** says "Neon RAG: `library_assets` + proven lessons + playbooks" as step 4 (README.md:13). The playbook sync to `embedding_registry` (PRD:236, PRD:306) is not described anywhere in the manual.

---

## 5. Unverified claims

Each item is a claim in the docs or PRD that I could not verify from the repository, plus my reasoning for why it needs checking. Nothing here was checked against live vendor documentation in this pass.

### 5.1 RunPod

- REST API "v2" (runpod-ops.md:52). Verify the base URL and version. RunPod's public REST API has been versioned differently in the past.
- GPU catalog id `NVIDIA RTX PRO 6000` (runpod-ops.md:68; PRD:273). Verify exact string and availability. Also whether RunPod offers `COMMUNITY` vs `SECURE` for this GPU at the stated price.
- Price $2.69/h (PRD:285, :299) and $1.69 community (runpod-ops.md:69). Neither is sourced.
- Network volume pinned to a single AZ or datacenter (PRD:508). Verify and document the exact scope.
- Whether stop keeps container disk data. Doc says "keep volume" (runpod-ops.md:126), which may refer only to the network volume. The render-save assumption (3.2 item 7) depends on this.
- Whether pods can be tagged, and whether tags are queryable (PRD:518). Reconciler depends on it.
- API rate limits for a 30 s watchdog tick plus 60 s reconciler (PRD:512, :518) plus per-command calls.
- Idempotency for pod create (3.3 item 1).
- Billing: stop vs terminate billing boundary, and whether billing stops "within ~1 minute" (runpod-ops.md:150).
- Whether RunPod offers account-level spend limits or budget alerts. Required for 3.5 item 1 mitigation; not verified either way.
- RunPod HTTPS proxy URL behavior for port 8000 (tailscale-acl.md:205) and whether it is public by default.

### 5.2 Model and inference stack

- "Qwen3.8-27B official FP8" with MTP (runpod-ops.md:4; PRD:15-29). Verify the model id exists and that the FP8 and MTP variants are official. I could not confirm this name in this pass.
- vLLM flags `--max-model-len 262144`, `--reasoning-parser qwen3`, `--tool-call-parser qwen3_coder` (PRD:580). Verify names against the pinned vLLM version.
- Default vLLM bind address and whether `--api-key` is needed (3.1 item 10).
- `dsh-llm-qwen-local` and `dsh-reaper-mcp` / TwelveTake ~187 tools (access-and-cli-profiles.md:76; runpod-ops.md:54). Verify package names.
- Matchering 2.0 CLI name `matchering-cli` (PRD:440).
- allin1, BTC, python-audio-separator model `model_bs_roformer_ep_317_sdr_12.9755.ckpt`, HTDemucs `htdemucs_ft`, WhisperX with `large-v3-turbo` (PRD:374-379). Verify the checkpoint names and licenses (PRD states MIT for several).
- `gemini-embedding-2` at 1536 dims with Matryoshka and unit normalization (PRD:301-303; model_code string `gemini-embedding-2-1536` at PRD:223). Verify model id and dimensionality option.
- Surge XT factory preset count (2,500+, PRD:408) and the `wfdj-reaper fx load-preset` syntax (PRD:408); the latter is WFDJ-internal, so it cannot be verified externally.
- REAPER Linux commercial license and headless operation with Dummy audio (PRD:400). Verify REAPER's licensing terms for a cloud-hosted seat.

### 5.3 Tailscale

- Grant `ip` syntax: bare `"22"` and `"icmp"` (tailscale-acl.md:104-124) vs `"tcp:22"` (PRD:125). Verify the accepted form. This is the single most likely point of rejection in the policy editor.
- `checkPeriod` accepted values, `12h` and `8h` (tailscale-acl.md:133, :146).
- `tagOwners` allowing a tag as owner (PRD:119 `"tag:wfdj-control"` as owner of `tag:wfdj-studio`). Verify this is permitted.
- `ssh` block `users` including `root` with `action: check`.
- Ephemeral auth key semantics and node removal timing (tailscale-acl.md:50; 3.7).
- MagicDNS name collision behavior for duplicate `--hostname` (3.2 item 5).
- Whether `--advertise-tags` with an auth key that already carries the tag is required, optional, or rejected.
- Whether ufw rules on `tailscale0` interact with Tailscale SSH.

### 5.4 1Password

- "1Password Environment" named `WorldFamousDJ` (ttt-ci-bootstrap.md:130; PRD:142). Verify that this product feature exists under that name and that `op` can read it headlessly.
- Service-account token setup for unattended `op inject` (3.1 item 9).

### 5.5 Slack

- Scopes listed at ttt-ci-bootstrap.md:309. Verify that `connections:write` (app-level token for Socket Mode, which the `xapp-` token requires) is present or implied. It is not in the list.
- `channels:join` is needed for the bot to join listed channels (slack-ops.md:133). Not in the scope list.
- For private channels, `groups:history` is needed instead of `channels:history`. Verify whether any `#wfdj-*` channel is private.
- Slash command 3-second ack limit (PRD:523 uses 1,500 ms as the design target). Verify the hard limit.
- `response_url` valid for 30 minutes and 5 uses (PRD:523). Verify.
- `chat.update` and `chat.postMessage` rate limits for a live status card (PRD:523). Verify tier and any per-channel limit.
- `files:write` vs the newer external upload flow (required for Slack file upload from the worker, slack-ops.md:134). Verify.
- Socket Mode and slash commands: that slash commands are delivered over Socket Mode without a public Request URL (ttt-ci-bootstrap.md:310). Verify for the current Slack platform.

### 5.6 Neon

- PITR retention window on the planned plan (ttt-ci-bootstrap.md:279). Verify the retention and whether it is included on the chosen tier.
- Pooled connection string behavior with `FOR UPDATE SKIP LOCKED` in transaction-pooling mode (PRD:492-500).
- Neon AI Gateway endpoint and token naming (ttt-ci-bootstrap.md:137-138; neon-ai-gateway.md). Verify.
- Partial unique index on `((1))` with a WHERE clause (PRD:289-291). Valid Postgres syntax, but verify behavior on Neon's Postgres version.

### 5.7 Google and storage

- Consumer service account 0 GB quota and the Shared Drive workaround (PRD:367, :638). Verify on current Google Drive API docs.
- Cloudflare R2 availability and pricing (PRD:367). Verify.

### 5.8 Distribution and platform claims (cited in PRD, relevant to infra decisions)

- SoundOn and DistroKid provide no public indie upload API (PRD:22). Verify.
- Ingest and fingerprint delay of 2-7 business days (PRD:22, :635). Verify with the cited FUGA doc.
- TikTok Display API v2 `video.object` omits `saves` / `collect_count` (PRD:461). Verify field list.
- SoundCloud `downloadable: true` on <10% of commercial tracks (PRD:363). Verify the figure or remove it.
- SoundCloud API app registration status for new integrations (PRD:363, :365). Verify that Artist Pro OAuth is still available to new apps.

---

## 6. Underspecified areas needing depth

Ordered by expected impact on the senior auditor's PRD completion.

1. **Authorization model for Slack commands.** Who may run `/music start`, `/music stop`, `/music make`, `/music extend`, `/review add`? Is it an allowlist of two Slack user IDs (`SLACK_USER_BRYSON`, `SLACK_USER_GRAYSON`, PRD:92-93) enforced in the bot? What happens to a command from any other user? Not specified anywhere.
2. **Lease heartbeat with progress.** The idle pause must require observable progress, not just lease liveness (3.2 item 10). Define the progress signal (REAPER bridge heartbeat, render position, dsh tool-call count), the per-job deadline, and the action on deadline.
3. **RunPod-side safety net.** A pod-local timer or agent that stops the pod at the hard cap or after N minutes of no vLLM traffic, independent of ttt-ci. Plus an account spend ceiling. Neither is specified (section 3.5 item 1).
4. **STARTING and STOPPING state machine.** Complete transitions with timeouts, what releases the single-active lock, what happens on each RunPod API error, and the reconciliation rule for a null `runpod_pod_id`. PRD:506-519 covers the happy path only.
5. **Persistence model on the pod.** Which paths are on the network volume vs container disk (PRD:581 lists only templates, samples, references, manuals). Where projects, renders, and deconstruct outputs live until upload. What "saved" means for the drain (3.2 item 7).
6. **Upload-as-completion.** Define when a job is complete: after Drive/R2 upload is verified, not after local write. Define resumability and idempotency keys for `generations`, Drive file names, and `library_assets` (3.2 item 12). Drive upload versioning rule exists only in 00-safety.md:6.
7. **Pod ingress and egress.** vLLM bind address, port exposure on RunPod, `--api-key`, pod ufw rules, egress allowlist, pod outbound proxy if any. Currently only the tailnet path is described (tailscale-acl.md:166-179 covers ttt-ci only).
8. **Tailscale SSH and break-glass.** Full `ssh` block, check-mode behavior for owners to studio (C5, C29), and whether break-glass sessions are logged to Neon or `#wfdj-ops`.
9. **Secrets lifecycle on the pod.** Source of each pod secret (template env vs injected at start vs fetched), rotation for each (including the Tailscale studio key, which expires), what happens when a pod-held key is rotated while the pod is ON, and redaction rules for logs and RunPod API responses (3.1 item 11).
10. **1Password bootstrap.** Service-account token location, bootstrap order (the token itself is a secret that must be placed by hand), and how `op inject` runs under systemd (3.1 item 9).
11. **Multi-service env split.** Per-service env files and their contents (3.1 item 2). Not specified in any doc.
12. **Monitoring and paging.** Watchdog self-monitoring, external dead-man switch, billing alert thresholds, pod liveness, and who is paged when (3.6).
13. **Backups and restore.** Neon PITR retention target, logical dump schedule and destination, append-only table copies, VPS rebuild procedure, and a restore drill (3.6 item 8). ttt-ci-bootstrap.md:363 asserts VPS loss is recoverable without a procedure.
14. **Disk and cache policy reconciliation.** One TTL policy and one disk threshold (C13-C16). Also whether `/var/lib/wfdj/media` "at-risk" files have a deadline (ttt-ci-bootstrap.md:283).
15. **DST and maintenance window.** Explicit handling of the 01:45-02:00 CT window on fall-back and spring-forward nights (3.2 item 14). T11 sign-off (PRD:667).
16. **Stock-out and volume topology.** Fallback when the single-AZ volume has no capacity: alternate datacenter with a new volume and full weight download (time and cost), or stop and notify. Also whether the same network volume can be attached to a new pod in a different AZ (it cannot, if pinned, which means the stockout is effectively permanent).
17. **Health gate first boot.** Separate first-boot timeout, progress reporting during weight download, and retry that resumes (3.2 item 13).
18. **Agent wrapper contract.** The exact `wfdj-reaper` CLI surface, exit codes, JSON schema, and the single allowed path list (C23), plus the verb list (C24). Also the rule that SKILL.md must reference the wrapper.
19. **Drive link sharing and Slack exposure.** Permission mode for Drive links posted to Slack, and retention policy for `#wfdj-gen` media links (3.1 item 6).
20. **Downtime behavior of Slack-dependent flows.** What the worker does with a `/music make` job when Slack is down (the job is valid, but the card cannot update), and whether jobs continue.
21. **Ownership of cron versus systemd timers.** ttt-ci-bootstrap.md:206 says the watchdog owns the schedules, but ttt-ci-bootstrap.md:230-234 uses host cron for cache hygiene and PRD:533 uses a 03:00 nightly job with no stated scheduler. Pick one scheduler.
22. **systemd unit hardening.** `RestartSec`, `StartLimitBurst`, `StartLimitIntervalSec`, `OnFailure=`, `ProtectSystem`, `NoNewPrivileges`, `PrivateTmp`. None are specified. `Restart=always` with no rate limit will spam `#wfdj-ops` on a crash loop (ttt-ci-bootstrap.md:186-192).
23. **cgroup slice config.** PRD:478 defines `wfdj.slice` limits that are absent from the bootstrap doc (which has only `Nice=5`, ttt-ci-bootstrap.md:201). Reconcile.
24. **Access-doc vocabulary drift.** access-and-cli-profiles.md uses `studio` user and `wfdj` user; PRD uses `wfdj-pod-worker` as a Slack-identifiable actor (PRD:95-96). Clarify whether the pod worker is an OS process, an actor_id, or both.
25. **`/music extend` cap** (3.2 item 16).
26. **Pod-side egress of Gateway key** (PRD:144 puts NEON_AI_GATEWAY_KEY on the pod; access-and-cli-profiles.md:149 says "only if needed"). Decide.

---

## Appendix: reading notes

- The docs `runpod-ops.md`, `ttt-ci-bootstrap.md`, `tailscale-acl.md`, `access-and-cli-profiles.md`, and `slack-ops.md` were read in full. Every agent-manual file in the requested list was read in full. The PRD was read in full (about 76 KB) rather than only grepped, because cross-checks needed context.
- Cross-reference reads beyond the assigned set (ADR.md, gap-audit-final.md, canonical-names.md, impl-plan.md, agent-daw-manual.md) were limited to targeted greps. They are cited only where they corroborate or contradict an assigned file.
- No file other than this audit was modified.
