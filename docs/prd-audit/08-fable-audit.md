# 08 — Senior audit of the WFDJ PRD (findings, research log, claim table)

**Date:** 2026-12-01 · **Baseline audited:** `C:\Users\Owner\Downloads\main_stage_prd.md` (667 lines, "Master Blueprint Edition"). Line numbers below are baseline lines.
**Output:** [`WFDJ-PRD.md`](../../WFDJ-PRD.md) (v2.0). Section numbers in the "Resolution" column refer to it.
**Decisions left to Bryson:** [`09-open-questions.md`](09-open-questions.md).

## 1. Method

1. Read the baseline in full, the seven ingestion audits (`01`–`07`) in full, and `ADR.md`, `canonical-names.md`, `.env.example`, and the parts of the migrations, old PRD, `tailscale-acl.md`, `access-and-cli-profiles.md`, `agent-daw-manual.md` and `agent-manual/` that findings depend on.
2. Checked each ingestion-audit finding I relied on against the source file. Two were wrong (see §6).
3. Three research passes with live web lookups (social and distribution; infrastructure; audio and ML). Results are in §4 and §5.
4. Resolved contradictions in this order: ADR locks, migrations where more correct, research, engineering judgment.

Not done: no SQL was executed, no pod was booted, no vendor account was touched. Everything that needs a live test is an assumption with a test in PRD §17. Several help centres (FUGA, DistroKid, TuneCore, Mixcloud help) refused direct fetch, so those facts rest on search excerpts of the official page and are marked "(excerpt)".

## 2. Counts

| Severity | Count | Meaning |
| --- | --- | --- |
| Critical | 14 | The system cannot work, loses money without bound, or is unsafe as written |
| High | 43 | A flow breaks, a guard has a hole, or a load-bearing claim is false |
| Medium | 34 | Ambiguity or drift that would produce divergent builds |
| Low | 7 | Naming, citation or housekeeping |
| **Total** | **98** | |

## 3. Findings

### 3.1 Critical

| ID | Baseline location | Problem | Resolution |
| --- | --- | --- | --- |
| F-001 | §4 (L148–293), L150, L176 | The PRD's DDL contradicts migrations `0001`–`0012` while calling them the source of truth: about 12 enums differ (`job_status`, `gpu_session_status`, `progression_status`, `lesson_status`, …), `jobs` lacks lease, queue and actor columns, `gpu_sessions` lacks the single-active index, `song_analysis`, `song_stems`, `hydration_status`, `official_sound_status` do not exist, vectors live in a different table, no roles, grants or triggers exist, and `0013` is referenced but absent. The §5.2 query cannot run on the migrated schema. | Migrations frozen; forward migrations `0013`–`0018` specified with full DDL, a grants matrix, triggers, and a runner with a ledger (§5). Migration names win; one rename (`actor_ref`→`actor_id`). |
| F-002 | L25, L429, L450, L635 | "TikTok credits the upload to your sound only if the element is solo for 3–5 s" is presented as fact. No official or distributor source states any solo duration. The documented deterministic path is selecting the sound in the editor; fingerprint linking is best-effort; manual matching is forward-only. | Law G2-2 rewritten around in-app sound selection (assumption A-01 with a 3-post test). Solo window becomes a soft rule (§1.3, §8.3, §9.3). |
| F-003 | L508, L519, R1 | RunPod lifecycle is written against an API that was retired on 2026-11-15 (`rest.runpod.io/v1`); GraphQL retires early 2027. Field names, list filters and stop semantics changed. | REST v2 client, scoped key, terminate-and-recreate, client-side list filtering, adopt-by-name idempotency (§10.4). |
| F-004 | §7.3, L639 | Every billing guard runs in `wfdj-watchdog` on `ttt-ci`. If the host or the watchdog dies, nothing stops a $2.69/h pod. RunPod has no server-side auto-stop or budget cap. | Five layers: watchdog, reconciler, dollar caps, pod-local guard, prepaid-balance ceiling, plus an external dead-man alert (§10.5). |
| F-005 | L179 vs L367, L378, L380, L198, L451, L510 | `wfdj_music` cannot perform the writes the pod flows need (`songs` status and analysis, `library_assets`, `planning_sessions`, `gpu_sessions` readiness, `generations` updates), and it could read nothing about `song_highlights`. | Planning moved off the pod; column-level grants and RLS for exactly the pod's writes (§5.7). |
| F-006 | L42, L61, L103, L366–368 | A song becomes `in_library` on accept, before any audio exists, and "library" is defined as including hydrated stems. `/music make` could cite assets with no audio. | `hydration_status` is a separate state; retrieval requires `audio_ready`; `in_library` means text-searchable (§5.8, §7.2). |
| F-007 | L431, L456, L517, L561, L581 | Renders are written to pod disk that is destroyed at stop; `video_prep` on `ttt-ci` reads a file it can never see; the 15-minute drain "saves" to a path that vanishes; a 30-day prune is specified for a disk that does not persist. | Upload is the completion criterion for every pod job; media layout, retention and scratch on the network volume specified (§6.8, §10.6). |
| F-008 | L24, L207, L458, L625 | The publish gate is called hard but implemented as a badge; `clip_elements` is referenced and never defined; nothing creates a `posts` row after a manual TikTok post; screenshots cannot be linked to a post. | Gate withholds the file; `clip_elements` extended; "Mark posted" modal, nightly reconcile of unregistered videos, thread-linked screenshots (§9.2, §9.3). |
| F-009 | L440–443 | Mastering cannot reach its targets: Matchering has no LUFS target and a sample-peak limiter; FFmpeg `loudnorm` is not a limiter and falls back to dynamic mode. | Matchering without limiter → REAPER render normalize with true-peak brickwall → independent BS.1770 gate; assumption A-18 (§8.7). |
| F-010 | L191, L195, L199 (gap B8) | `commercial_track` defaults to `unknown` and nothing sets it on Gear 1 outputs or borrowed assets. | Borrowed assets are `research_only` at insert; generations get a computed value and a CHECK forbids `unknown` once `succeeded` (§5.6, §6.2, §8.8). |
| F-011 | L72, L523 | No authorization on slash commands. Any workspace member could start a billable GPU or inject a brief. | Allowlist plus per-command matrix, team and channel checks, denial logging (§3.3). |
| F-012 | `tailscale-acl.md` L135–140, `access-and-cli-profiles.md` L118; baseline L123–126 | Crew may SSH to `ttt-ci` as `bryson`, and `bryson` may be in group `wfdj`, which reads `/etc/wfdj/env` (RunPod key, Slack tokens). Verified in the source files. The baseline's grant has no user restriction at all. | Crew SSH limited to `grayson`; `bryson` removed from group `wfdj`; env files `0600 root:root` (§4.2, §4.3). |
| F-013 | L127–131, L141 | "Grayson cannot hit vLLM :8000" is false: the control→studio grant is per device, so any user on `ttt-ci` can. vLLM bind address and API key are unspecified; the documented fallback is a public RunPod proxy URL. | vLLM on `127.0.0.1` with a per-session key; no `:8000` grant; readiness reported through Neon; no exposed ports (§4.2, §8.1). |
| F-015 | L403–405 | The path jail checks arguments only; `lua.execute` runs unsandboxed Lua with full file access. A probabilistic gate is the only barrier. | `lua.execute` removed; bridge runs only shipped scripts by id (§4.5, §8.4). |

### 3.2 High

| ID | Baseline location | Problem | Resolution |
| --- | --- | --- | --- |
| F-014 | L119 | `tag:wfdj-control` owns `tag:wfdj-studio`, so a compromised control node can mint studio nodes. | Owners only (§4.2). |
| F-016 | `agent-manual/SKILL.md` L17 | The skill tells the agent to call raw `cli-anything-reaper`, bypassing the proxy. | `wfdj-reaper` is the only documented tool; raw tools not on `PATH` (§4.5, §8.9). |
| F-017 | L144 vs L380, L573 | The pod embeds audio with Gemini but holds no Gemini key. | All embedding runs on `ttt-ci` (§6.5). |
| F-018 | L348 vs L425 | Answerability is supposed to warn "before booting GPU" but retrieval runs on the pod after boot. | `make_plan` job on `ttt-ci` before any boot (§6.6). |
| F-019 | L312–340 | Retrieval SQL: pre-filters are not in the query; `fts` CTE has `LIMIT` without `ORDER BY`; it queries columns that do not exist in the migrated tables; it is called BM25 and is not; `entity_id`→asset mapping undefined. | Rewritten query with entity join, three-list RRF, iterative scan; label corrected (§7.2). |
| F-020 | L503, L512–514 | A hung worker that still heartbeats pauses the idle timer until the 4 h cap. | Progress is separate from heartbeat; stall and deadline sweeps; idle pause requires progress (§10.3, §10.4). |
| F-021 | L289–291, L507 | A `STARTING` row left by a crash blocks all future starts forever. | 180 s timeout to `failed`, then cleanup by name (§10.4). |
| F-022 | L518–519 | The reconciler can kill a pod between RunPod create and the database write; it depends on tag listing that was unverified. | Deterministic pod name written before create; 5-minute grace; match by id or name; prefix and tag; seed and manual pods ignored (§10.5). |
| F-023 | L291 | `STOPPING` is outside the lock, so a new pod can start beside one that failed to stop and collide on the tailnet name. | `stopping` included in the unique index (§5.4). |
| F-024 | L514–517 | Stops are never verified; a failed terminate call leaves a billing pod with an `OFF` row. | Verify by polling until gone; lock held; repeating critical alert (§10.4). |
| F-025 | L171, L241–265, L503 | No writer for `claimed→running`, `running→succeeded/failed`, `canceled`; `dead_letter` not in the migration enum; no per-job deadline; no human requeue. | Full transition table with writers, deadlines, backoff, `/ops requeue` (§5.8, §10.3). |
| F-026 | L244–249, L425, L507 | `/music make` has three different entry paths; `auto_boot_gpu` has no consumer; a queued make on a pod queue has no way to boot a pod. | One path: bot → `make_plan` → `music_make` + `ensureGpuSession`. Column dropped (§6.6, §10.4). |
| F-027 | L368 vs L496 | "Deconstruct drains first" is not what the queue ordering does, and a make created first would retrieve an empty library. | Makes outrank deconstruct; planning uses only `audio_ready` assets; batch cap (§8.2). |
| F-028 | L192, L376, L380 | `allin1` has no `drop` label; the PRD slices on drops. | Drop heuristic with stored source (§8.2). |
| F-029 | L378 | `music21` cannot detect key from audio. | `librosa` chroma key detection with confidence; BTC cross-check (§8.2). |
| F-030 | L344–351 | Jev is specified as bespoke JSON endpoints. The real model takes a state and typed questions. Thresholds conflict (0.35 vs 0.55), candidate counts conflict (30 vs 40), no model id, no timeout, no malformed-output rule, an invented `gpu_start_gate`. Presence on Neon AI Gateway unconfirmed; model id string not found publicly; context limit conflicting. | Re-specified as J1, J2, J4, J8 with question types, thresholds, client rules; `gpu_start_gate` removed; assumption A-06 with provider fallback (§7.3). |
| F-031 | L350 vs gap-audit B13 | The baseline silently reversed "fail closed for start and make on Jev outage". | Deterministic guards for start; human-confirm override for make; logged as an ADR-level decision (OQ-10). |
| F-032 | L203, L539 | The proof law counts only non-exploration posts, but experiments live in the exploration arm, so nothing can ever be proven. | Proof comes from the linked experiment's posts; five explicit conditions (§11.5). |
| F-033 | L211, L461–463, L540 | Saves, the primary KPI, depend on an unlinked manual screenshot; the pop trigger has no formula, baseline window or missing-data rule; "fan-video velocity" has no number. | Linked screenshots with validation; two formula versions with separate baselines; explicit trigger (§9.4, §11.2). |
| F-034 | L192–195 | Retried deconstruct jobs duplicate stems or hit primary keys. | Natural-key uniqueness and upserts; idempotency keys on jobs and outputs (§5.5, §8.2). |
| F-035 | L517 | "DST handled cleanly" with no algorithm; 02:00 does not exist one night a year and 01:45–02:00 occurs twice on another. | Nightly boundary defined as an instant; drain measured in elapsed time (§10.5). |
| F-036 | L394 vs L415, L430 | The single-bass law contradicts the template's two bass tracks; five different cut-off frequencies are used for "bass". | `BASS_BUS` layers count as one source; `BORROWED_BUS` with default HPF; one set of frequencies (§8.3, §8.5). |
| F-037 | L388–392, L187 | The "energy boost" rule confuses Camelot steps with semitones and overlaps the fifth rule; the tempo-ratio set disagrees with `genre_bridges`. | Rules restated; one ratio set (§8.3). |
| F-038 | L547 vs L611–617 | Two incompatible phase systems; Phase 0 (one month) contains the whole MVP, five live sounds, 30 clips and a live set. | Milestones M0–M7 for scope, Stages 0–4 for the calendar; Stage 0 is two months and first sounds are made by hand (§15). |
| F-039 | L190, L363–365 | SoundCloud API terms prohibit ripping, fingerprinting, source separation and AI input; registration needs Artist Pro; OAuth tokens are stored in plaintext in migration `0010`. | Metadata-only use; encrypted tokens in `oauth_tokens` (§6.1, §4.3). |
| F-040 | L143–144, L367, L638; ADR L57 | Service accounts have no Drive quota, so the ADR's shared-folder plan fails; the baseline adds R2 against the ADR; "scoped Drive credentials" for the pod are not possible with one service account. | Workspace Shared Drive default with two service accounts and two drives; R2 as a recommended amendment; `MediaStore` interface (§6.8, OQ-01). |
| F-041 | L19, L634 | "Keep clips transformative" is offered as a mitigation; length does not make a use fair. No takedown process, no strike handling, Business-account music limits not mentioned. | Legal section with enforced rules, strike governor and SOP (§14.1). |
| F-042 | L22, L24 | "2–7 business days" and "15–30 s official sound" have no source; the SoundOn link is a homepage. | Per-distributor figures (excerpt-sourced), 10-day buffer, 62–90 s edits as assumption A-02 (§1.3, §9.1). |
| F-043 | L461–462 | Display API: needs per-user OAuth and review; token lifetimes differ from the usual values; no saves or sound counts. | Read lifetimes at runtime; assumption A-13; OCR fallback (§9.4). |
| F-044 | L402, L580; ADR L76, L122 | `dsh-reaper-mcp` and `cli-anything-reaper` could not be found as published packages. | Build `wfdj-reaper-proxy` and the bridge in-repo (§8.1, §8.4, OQ-21). |
| F-045 | L143, L476, L554 | One env file for three services (the bot parses untrusted input and holds the RunPod key); headless 1Password auth undefined. | Three files; bot has no RunPod key; service-account token; `op run --environment` (§4.3). |
| F-046 | L144 | Pod secrets arrive as template env visible to every process; the agent, plugins and downloaded models share the user that holds database and storage credentials; no egress control. | Two-user split (`wfdjsvc` / `studio`), entrypoint scrubbing, no Gateway or Gemini key on the pod (§4.4). |
| F-047 | L49, L379, L426 | Briefs, titles and lyrics flow into an agent with tools; no limits or treatment as data. | Length caps, data blocks, tool-surface limits, budgets (§4.5). |
| F-048 | L580; old PRD L135 | No VRAM plan for a 27B model at 262K context sharing a GPU with five analysis models; the ≥100 tok/s target was dropped. | Memory fraction, sequential analysis, assumption A-09, throughput acceptance test (§8.1, §15.2). |
| F-049 | L150, L560 | Backups are "PITR" with no retention (Neon's default is 1 day), no dump, no restore drill; media has no backup statement. | 7-day history, nightly encrypted dump, drills, RPO/RTO table (§12.3). |
| F-050 | L558, L559 | Deploy has no rollback (gap GS3); bot-disconnect alert dropped (GS4); the watchdog has no watchdog. | Release symlink with automatic rollback; service heartbeats; `OnFailure` webhook; dead-man service (§12.1, §12.2). |
| F-051 | L173, L235, L534–535 | Lesson statuses differ from the migration; no transition rules for `challenged`, `retired`; "10% decay" has no formula, floor or target field; approval is not recorded. | Status machine with writers; decay and confirmation formulas (§11.5). |
| F-052 | L201, L532 | `reward_score` has no formula. | Reward defined per outcome type and combined (§11.4). |
| F-053 | L349, L203 | Explore/exploit: the model chooses, the fallback counter has no storage, variant choice undefined. | Hash-based assignment; Jev only picks the fitting experiment (§11.3). |
| F-054 | L199, L451 | `generations` has no status in the PRD (the migration has one); nothing prevents posting a QA-failed render; re-render semantics undefined. | Status machine incl. `qa_failed`, `awaiting_grade`, `approved`; 3-render budget (§5.8, §8.8). |
| F-055 | L172, L207 | Official-sound transitions have no writers; no rejected or taken-down states; `live_confirmed_at` has no source. | `/sound` commands, daily check, constraint on `live` (§9.1). |
| F-056 | L351 vs L405 | Gated verb lists differ; `ask_human` has no storage, timeout or handler. | One verb list; `tool_gate_requests` flow with expiry (§8.4). |
| F-057 | L395, L451 | Theory-check rejections can loop without bound. | 5 violations per job; budgets (§8.3, §4.5). |

### 3.3 Medium

| ID | Baseline location | Problem | Resolution |
| --- | --- | --- | --- |
| F-058 | L480, L508, L597–601, L656 | ID collisions: `S`, `T`, `R`, `A` prefixes each mean two things across the PRD and docs. | Namespace table (§2.3). |
| F-059 | L143–144, L365, L476, L482 | Env names drift from `.env.example` and docs (`_KEY` vs `_TOKEN`, `GOOGLE_GENAI_API_KEY` vs `GEMINI_API_KEY`); poll 5 min vs 180 s; worker poll 2 s vs 5 s; cache TTL 72 h vs 7 d / 2 d; about 15 services have no variables. | One registry (§18). |
| F-060 | L478, L523, L567 | Ack budget stated as 1.5 s and 3 s; slash commands assumed usable in threads (they are not); scopes not listed; `files.upload` is retired. | §10.7, §3.3. |
| F-061 | L508–511 | Health timeout is 300 s in one place and 180 + 300 in another; stock-retry backoff conflicts with the gap audit. | Two named timeouts; 30/60/120 s (§10.4). |
| F-062 | L199, L442, L448, L593 | Club loudness is −8.5 in one place and −8.8 in others; two tolerance bands; QA scope differs between sections. | One target, one band, both masters checked (§8.7, §8.8). |
| F-063 | L449 | A correlation threshold is said to "guarantee" mono compatibility. | Mono-fold level test (§8.8). |
| F-064 | L442, L457 | TikTok safe-zone pixels and "competitive density" loudness presented as facts; neither is published. | Config values labelled as estimates (§9.3, §8.7). |
| F-065 | L111–138 | The baseline policy dropped the `ssh` block and check mode, granted owners `:8000`, and the doc's policy put Bryson in both groups. | §4.2. |
| F-066 | L236, L591–593 | Golden Paths #1–#4 cited and undefined; manual chapters 02–07 do not exist; playbook codes do not match files. | Chapter specifications and GP1–GP6 (§8.9, §8.10). |
| F-067 | L353 vs ADR L61 | ScaleDown is live at a 12,000-token trigger; the ADR says Phase 1. The accuracy claim has no measure. | Scale, flags off, truncation in MVP (§7.4). |
| F-068 | whole document | Decisions and caveats from the Nov 29 PRD were dropped without comment. | Restored deliberately (§0.3 item 20; table in §7 below). |
| F-069 | L293 | Fine-tune manifests (ADR L86), `learning_events`, `taste_snapshots`, `source_events`, `judges` stubs omitted. | §11.5, §5. |
| F-070 | L72, L523 | `/review next`, `/work add` missing; new process names not in canonical-names. | §3.3, §2.4. |
| F-071 | `src/config.ts` L32–36 | Unknown Slack users are mapped to `system`. | Reject (§3.2). |
| F-072 | `src/` | Worker never marks failure, never checks `max_attempts`, wedges on unknown job types; export path gets `vv`; blank `DATABASE_URL` crashes at import; bot opens an HTTP port; no production start scripts. | Behaviour specified so the rewrite fixes these (§10.2, §10.3, §10.7). Code is out of scope for this phase. |
| F-073 | `src/workers/queue-worker.ts` L113 | Ticks can overlap and run unbounded concurrent jobs. | In-flight flag rule (§10.3). |
| F-074 | L464, L600 | Chartmetric cited to a blog post; the API is a separate subscription from $350/month; YouTube quota and private-lock facts changed in 2026; Mixcloud upload host and content rules; Instagram `plays` removed. | §9.3, §9.5, §13. |
| F-075 | L19 vs L186, L413 | "Every genre" versus five templates with no hip-hop, Latin or rock. | Scope stated; lanes are a decision (§8.5, OQ-08). |
| F-076 | L285, L299, L533 | Only a GPU rate; no cost model, no caps, no alert thresholds. | §13, §10.5. |
| F-077 | L559 | Three alerts in total; no pod liveness, queue, token-expiry or spend alerts. | Alert table (§12.1). |
| F-078 | L560 | Rotation is a single drill; pod-held keys, Tailscale key expiry and token-encryption key not covered. | §12.4. |
| F-079 | L226 | English-only text search for a catalogue that includes Spanish lyrics. | `simple` configuration for the assets corpus (§7.2). |
| F-080 | L216–233, L303–306 | No supersede path for re-embedding; orphan vectors possible; three names for the model; "normalize" owner unclear; 30 s 16 kHz AAC staging unexplained. | Write order with supersede; hygiene sweep; facts from Google docs (§6.5). |
| F-081 | L580 | vLLM flags uncited. | Verified against the official recipe, with assumption A-08 (§8.1). |
| F-082 | L391, L417, L419–420, L428, L441 | Three élastique version strings; ReaLimit and two JSFX named without specification. | §8.1, §8.5. |
| F-083 | L378–379 | "Exact millisecond" lyric timing overclaims; BTC on the `other` stem drops the bass that carries roots. | Advisory timings snapped to beats; BTC on bass + other (§8.2). |
| F-084 | L408–409 | Surge "2,500+ patches" unverified; LV2 not built by default; `sfizz` library repo archived June 2026. | VST3; indexer counts; pinned `sfizz-ui` with fallback (§8.1). |
| F-085 | L368 | "15–25 s per song" and "$0.00" are unsupported. | Assumption A-12; wording corrected (§6.3, §8.2). |
| F-086 | L72, L281, L514 | `/music extend` undefined and unbounded. | Defined, max 3 (§10.4). |
| F-087 | L98–105, L202 | Later reversals undefined; `abstain` exists in the enum and code and not in the PRD. | Full table; `abstain` kept (§3.4). |
| F-088 | L367 | No validation of dropped files (format, duration, duplicates, size). | §6.3. |
| F-089 | L478 | "Can never OOM-kill the watchdog" overstates; FFmpeg has no CPU limit. | Bounded statement; slice limits; `CPUQuota` (§10.1, §9.3). |
| F-090 | `migrations/apply.sh` | No ledger, no transactions; DO-guarded `CREATE TYPE` silently keeps a differing type. | New runner (§5.1). |
| F-091 | L619–626 | "45 minutes a day" omits studio nights, filming and live play. | Weekly total stated (§15.4). |

### 3.4 Low

| ID | Baseline location | Problem | Resolution |
| --- | --- | --- | --- |
| F-092 | L284, L517 | `force_0200_cst` is wrong for most of the year. | Enum value `nightly_force` (migration name). |
| F-093 | L363 | ADR misquoted (it rejects api-v2 scraping as the primary path, not "stream ripping"); "<10% downloadable" has no source. | Removed; replaced with the API-terms constraint (§6.1). |
| F-094 | repo | The audited PRD is not in the repo; links are relative to a repo it is not in; the handoff zip holds the old PRD; no commits; `.gitignore` misses `.claude/`, credential JSON and `.env.*`. | New PRD is at the repo root. Housekeeping listed in OQ-23. |
| F-095 | L30 | Fish56Octagon timeline uncited; "most breakouts take 2–3 years" has no source. | First verified and cited; second softened (§1.5). |
| F-096 | L597 | APA earworm press release cited as support for a hook scorer. | Reworded (§15.3 SC3). |
| F-097 | L177 | `neon_owner` is not a Neon role name. | "Project owner role (default `neondb_owner`)" (§5.7). |
| F-098 | L209 | `borrowed_song_popularity` has no source or scale. | Dropped (§11.4). |

## 4. Research log

Three passes on 2026-12-01. Each fact used in the PRD carries its link there; this log records what was looked up and what came back.

| Topic | Sources read | Outcome |
| --- | --- | --- |
| TikTok sound attribution | FUGA support article (excerpt), Omziki sound-mapping page, Too Lost manual-matching notice (excerpt), tokchart label guide (third party) | No solo-duration rule exists. Paths: select sound; fingerprint "Contains"; manual match (forward-only, via distributor). One unconfirmed claim that merging needs > 1,000 videos |
| Distributor timing and API | DistroKid support (excerpt), TuneCore support (excerpt), blogs | DistroKid 1–2 days, TuneCore about 5; no documented upload API |
| Sound length and preview | DistroKid preview-start article (excerpt), MusicHub help | Clip start selectable only above 1:16; 60 s snippet cap; minimum length unpublished |
| TikTok APIs | Display API video object, OAuth token page, rate limits, Content Posting API, Research API codebook | Fields confirmed; token lifetimes stated as 2 h / 180 d; unaudited posts private; no sound parameter; no sound-count API for non-researchers |
| TikTok policy | Copyright policy, Commercial Music Library help, AI-generated content help (excerpt) | No published strike count; Business accounts limited; AIGC label for realistic AI media |
| Instagram, YouTube, Mixcloud | Meta content-publishing and insights docs; YouTube `videos.insert`, quota and revision history; Mixcloud developers and blog | 100 posts/24 h; `views` replaces `plays`; YouTube 100 uploads/day bucket and no private lock; Mixcloud upload host and "no mashup tracks" |
| Chartmetric, Soundcharts | API reference, plans page, Soundcharts API doc | TikTok `sound_posts` series exists; API is a separate paid plan |
| SoundCloud | Register-app page, API guide, rate limits, LLM-context page, API terms | Self-service with Artist Pro; OAuth 2.1 PKCE; conflicting stream limits; explicit AI and separation prohibitions |
| Legal | US Copyright Office fair-use FAQ; DistroKid agreement; YouTube strikes help | Length is not a fair-use test; uncleared samples barred; YouTube 3 strikes / 90 days |
| RunPod | GPU types, pricing, v1→v2 migration, v2 API reference, network volumes, expose ports, API keys, zero-GPU troubleshooting | See §5. Pages contained embedded "agent instructions"; they were ignored |
| Tailscale | Grants, tags, SSH, auth keys, userspace networking | Syntax confirmed; inbound in userspace mode not explicitly documented |
| Slack | Slash commands, interaction handling, Socket Mode, rate limits, files, 2025 rate-limit change | Limits confirmed; internal apps unaffected by the 2025 change |
| Neon, Postgres, pgvector | Plans, pooling, extensions, AI Gateway, lakebase_text, pgvector README, Postgres partial indexes, pgsql-bugs note | Restore windows; pooler limits; Gateway exists; BM25 option changed; HNSW limits; singleton index idiom valid |
| Storage and secrets | Google shared-drives guide; R2 pricing, tokens, presigned URLs, lifecycles; 1Password service accounts and Environments | Service accounts have no quota; R2 facts; `op run --environment` |
| systemd | resource-control, user@, systemd.time | Semantics confirmed; DST behaviour undocumented |
| Qwen, vLLM | Hugging Face model cards, vLLM recipe, vLLM docs | Model and FP8 build exist; flags per recipe; `qwen3_coder` not on the general tool-calling page |
| Jev, ScaleDown, dsh, REAPER tools | Cloudflare model page, aggregator listing, GitHub | Jev exists as a typed-question model; ScaleDown API exists, "CDM" term not found; dsh exists (MIT, preview); `dsh-reaper-mcp` and `cli-anything-reaper` not found |
| Gemini embeddings | Gemini API embeddings and pricing docs, Vertex model page | GA id, modalities, dimensions, auto-normalization, no task type, limits, prices |
| Audio tools | Repos for python-audio-separator, Demucs, allin1, BTC, WhisperX, Essentia, CLAP, RMVPE | Licences and outputs; allin1 label list; Demucs archived; several weight licences absent |
| REAPER | CLI doc, ReaScript help, purchase page, whatsnew | CLI flags and render keys confirmed; headless behaviour, EULA and several details not confirmable |
| Surge XT, sfizz, Splice | Repos, manual, Splice licensing FAQ | VST3/CLAP; sfizz archived; no-isolation rule |
| Mastering and loudness | Matchering README, FFmpeg filters doc, Spotify loudness page, ITU and EBU pages | Matchering behaviour; loudnorm fallback; Spotify targets; BS.1770-5 current |
| Context claims | Wikipedia (Fish56Octagon), Insomniac Discovery Project page | Timeline confirmed with one date oddity; competition ran in 2025 and 2026 |

## 5. External claims: verified, corrected, unverifiable

| # | Claim in the baseline | Status | Fact used in the PRD |
| --- | --- | --- | --- |
| 1 | Fan videos credit only from when the official sound exists (FUGA) | Verified (excerpt) | Manual matches are forward-only |
| 2 | 3–5 s solo window needed for attribution | **Unverifiable; no source** | Soft heuristic; A-01 tests the real path |
| 3 | Distributors take 2–7 business days | **Corrected** | DistroKid 1–2 days, TuneCore ~5 (excerpts); 10-day buffer |
| 4 | SoundOn / DistroKid have no upload API | Unverifiable (absence) | "None documented"; manual |
| 5 | Official sounds are 15–30 s | **Unverifiable** | 62–90 s default, A-02 |
| 6 | Display API omits saves and sound counts | Verified | OCR for both |
| 7 | Display API token lifetimes (implicit) | **Corrected** | Read from responses; docs say 2 h / 180 d |
| 8 | Chartmetric API gives sound UGC counts | Verified, **cost corrected** | Separate plan from $350/month |
| 9 | Instagram / YouTube / Mixcloud APIs usable for posting | Verified with **corrections** | Limits and hosts in §9.3; no Mixcloud mashup tracks |
| 10 | SoundCloud `download_url` only when downloadable; "<10%" | Partly unverifiable | Not relied on; no SoundCloud audio is used |
| 11 | SoundCloud API usable with Artist Pro; playlist write | Verified; private-playlist read **unverifiable** | A-04 |
| 12 | RunPod RTX PRO 6000 at $2.69/h | Verified | Exact GPU id string corrected |
| 13 | RunPod REST/GraphQL as written | **Corrected** | REST v2 only |
| 14 | Network volumes pinned to one location | Verified | Plus Secure-only, $0.07/GB-month |
| 15 | Pods can be tagged and listed by tag | Partly verified | Tags exist; list filters untrusted; filter client-side |
| 16 | Pod joins Tailscale | Partly verified | Userspace mode; inbound is A-03 |
| 17 | Tailscale grants syntax `tcp:22` | Verified | |
| 18 | Slack 3 s ack; `response_url` 30 min / 5 uses | Verified | Plus: no slash commands in threads |
| 19 | Neon has PITR | Verified, **detail corrected** | Default 1 day; up to 7 (Launch) or 30 (Scale) |
| 20 | Neon AI Gateway exists | Verified | Hosted catalog gateway |
| 21 | Jev 1.14 via Neon AI Gateway with id `typesafeai-jev-1-14-0` | **Unverifiable** | A-06; provider-agnostic client |
| 22 | Jev returns bespoke JSON per call site | **Corrected** | Typed questions |
| 23 | ScaleDown CDM Compress/Extract | Partly unverifiable | API exists; "CDM" and docs not found; A-07 |
| 24 | DeepSeek Harness (`dsh`) | Verified | MIT, developer preview |
| 25 | `dsh-reaper-mcp`, `cli-anything-reaper` | **Not found** | Build in-repo |
| 26 | Qwen3.8-27B FP8, 262K context, MTP | Verified | Apache-2.0; MTP = speculative drafter |
| 27 | vLLM flags | Verified per recipe; parser name **unconfirmed** on pinned build | A-08 |
| 28 | 96 GB fits FP8 + 262K + analysis | **Unverifiable** | A-09 |
| 29 | `gemini-embedding-2` multimodal at 1536 | Verified, **details corrected** | Auto-normalized; no task type; audio ≤ 180 s (API) |
| 30 | BS-RoFormer checkpoint is MIT | **Corrected** | Code MIT; weights have no stated licence |
| 31 | HTDemucs MIT | Verified | Upstream archived |
| 32 | `allin1` outputs include `drop` | **Corrected** | No such label |
| 33 | BTC + `music21` lock the key | **Corrected** | `music21` is symbolic only |
| 34 | WhisperX exact millisecond word times | **Corrected** | Advisory on singing |
| 35 | REAPER headless under Xvfb, dummy audio, 10–30× render | **Unverifiable** | A-11 |
| 36 | REAPER licence covers a cloud seat | **Unverifiable** (EULA not readable) | A-10; one instance at a time is verified |
| 37 | élastique "3.3.3 Pro" on Linux | Unverifiable | Label read from the build |
| 38 | Surge XT 2,500+ patches; commercial-clear output | Count unverifiable; output licence standard | Indexer counts |
| 39 | `sfizz` CLAP/VST3 | **Corrected** | VST3 via `sfizz-ui`; library repo archived |
| 40 | Matchering matches tone "without phase warble" to a LUFS target | **Corrected** | No LUFS target; sample-peak limiter |
| 41 | `loudnorm` two-pass reaches −8.8 LUFS at −1 dBTP | **Corrected** | Falls back to dynamic mode; not used |
| 42 | Spotify −14 LUFS, −1 dBTP | Verified | |
| 43 | −8.8 LUFS is right for TikTok / Reels / CDJs | **Unverifiable** | Planning estimate in a soft rule |
| 44 | ITU-R BS.1770-4 | Corrected (current is -5) | |
| 45 | TikTok safe zone y=280..1350 | **Unverifiable** | Config estimate |
| 46 | Service accounts have 0 GB; Shared Drive fixes it | Verified | |
| 47 | Partial unique index on a constant | Verified | `((true))` |
| 48 | pgvector HNSW at 1,536 dims, m=16, ef=64 | Verified | Plus iterative scan for filters |
| 49 | "BM25" in Postgres | **Corrected** | `ts_rank_cd`; BM25 via `lakebase_text` |
| 50 | Mashups cannot go to DSPs | Verified (DistroKid agreement) | |
| 51 | Short transformative clips mitigate strikes | **Corrected** | Not a legal shield |
| 52 | Fish56Octagon 2023 → Glastonbury and Creamfields 2024 | Verified (Wikipedia) | |
| 53 | Insomniac Discovery Project is active | Verified | |
| 54 | The Pudding base rates | Not re-read | Kept as context citation only |
| 55 | Slack 1 GB file limit (implicit) | Unverifiable | Own cap of 400 MB |

**Still unverifiable after research** (each has a validation test): A-01 sound-selection attribution; A-02 sound-edit length; A-03 inbound Tailscale on RunPod; A-04 private playlist read; A-06 Jev on the Gateway and its model id; A-07 ScaleDown; A-08 parser names on the pinned vLLM; A-09 VRAM and throughput; A-10 REAPER EULA; A-11 REAPER headless behaviour; A-13 Display API access; A-14 pod self-termination; A-15 Gemini data-use terms; A-17 vendor download terms.

## 6. Corrections to the ingestion audits

| Audit | Claim | Check | Result |
| --- | --- | --- | --- |
| `02` G-02, C-25 | "T11 is referenced but not defined; the list ends at T10" | Baseline L667 | Wrong. T11 is defined at L667. The auditor read a 666-line file |
| `07` §2.4 | "`songs` has no `source_url` column" | `0002` L75 | Wrong. The column exists; it lacks a unique index, which `0015` adds |
| `06` §3.1 item 1 | Crew can SSH as `bryson`; `bryson` may be in group `wfdj` | `tailscale-acl.md` L135–140; `access-and-cli-profiles.md` L118 | Correct |
| `06` §3.4 item 1 | SKILL.md names the raw CLI | `SKILL.md` L17 | Correct |
| `07` enum inventory | Migration enum values | `0009`, `0010`, `0007` read directly | Correct |
| `03` | `.env.example` names and values | File read directly | Correct |

All other ingestion findings used here were consistent with the sources I opened.

## 7. Decisions from the Nov 29 PRD: restored or not

| Item | Decision | Where |
| --- | --- | --- |
| Scoreboard metric table | Restored | §1.6 |
| Burnout risk | Restored, with a weekly-hours figure | §16, §15.4 |
| "No breakout in 90 days", "AI platform rules tighten", "Build slower than plan" | Restored | §16 |
| 15–25 posts/week proves a handful of lessons a month | Restored and quantified | §11.5, §11.6 |
| ≥ 100 tok/s | Restored as an acceptance measurement | §8.1, §15.2 |
| "Music Qwen NOT via Gateway" | Restored | §2.2 |
| "Thresholds are planning estimates" | Restored and applied to every tunable | §1.5 |
| Qdrant deferred | Restored | §2.5, SC11 |
| Neon MCP is not the model gateway | Kept implicitly; MCP is only for personal DB profiles | §18 |
| Open decisions: signature element; starting genre lanes | Restored as open questions | OQ-22, OQ-08 |
| Mixcloud mix cadence | Scale (SC8); short mashups not allowed there | §9.3 |
| Saturday livestream or gig from month 3 | Restored | §15.4 |
| Latin / hip-hop / country weaker until measured | Restored | §11.6 |
| "Every fact stores a confidence" | Restored for the facts that can be wrong | §11.6 |
| 5-minute idle warning | Kept (ADR) | §10.4 |
| Scale items pulled into MVP (stems, beat grid, theory engine, weekly lessons) | Kept in MVP: the Gear 1 clip cannot be made without stems and a grid, and the loop is the product. This is the main reason Stage 0 is two months | §15.1 |
