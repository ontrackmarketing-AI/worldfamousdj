# 09 — Open questions for Bryson

**Date:** 2026-12-01 · **PRD:** [`WFDJ-PRD.md`](../../WFDJ-PRD.md) v2.1 · **Implementation Plan:** [`docs/impl-plan.md`](../impl-plan.md)

Each item is a business, taste, money, legal-risk or personal-account decision. The PRD is already written around the **recommended default**, so nothing here blocks reading or planning. Confirm or override each one. Items marked **blocks MVP** must be answered before the related component is built; the rest can wait.

T1–T11 from `canonical-names.md` are still open and are not repeated here, except where a default was needed (T9, T11).

## Summary

| ID | Question | Default / Decision in the PRD | Blocks MVP |
| --- | --- | --- | --- |
| OQ-01 | Media store: Shared Drive or R2 | **DECIDED 2026-12-01 (v2.1, Amendment #1):** **Cloudflare R2** (`wfdj-media` + `wfdj-private`) + short-lived presigned URLs (supersedes earlier Shared Drive pick; avoids Workspace Starter 30 GB / no-Shared-Drive trap, removes standing pod SA secret, bypasses Slack Free 5 GB cap) | Yes |
| OQ-02 | GPU spend caps | **DECIDED 2026-12-01:** $25/day, $300/month | Yes |
| OQ-03 | Prepaid RunPod balance ceiling | **DECIDED 2026-12-01:** $60, auto-recharge off | Yes |
| OQ-04 | Dead-man alert provider and phone number | **DECIDED 2026-12-01:** Slack (`#wfdj-alerts`) fed by an external heartbeat monitor (healthchecks.io), with email as backup | Yes |
| OQ-05 | Embed SoundCloud-returned titles? | No; embed human-typed text only | No |
| OQ-06 | Distributor for sound edits and releases | **DECIDED 2026-12-01:** DistroKid (sound edits uploaded TikTok/IG/Meta-only; full releases all stores) | Yes |
| OQ-07 | Owned-sound buffer size | Target 5, warn below 3, never blocks posting | No |
| OQ-08 | Starting genre lanes | **DECIDED 2026-12-01:** Bass music: rap × bass house (`BassHouse_126`), rap × dubstep/riddim (`Dubstep_140`), pop × dubstep (`Dubstep_140`), country × tech house (`TechHouse_126`), plus deepened bass-music DAW/mastering/audio-critic stack (Amendment #12) | Yes (templates) |
| OQ-09 | RunPod data centre for the volume | **DECIDED 2026-12-01:** Pick by PRO 6000 stock at setup; US | Yes |
| OQ-10 | Behaviour when Jev is down | Start allowed; make needs a curator confirm | No |
| OQ-11 | TikTok account type | **DECIDED 2026-12-01:** Personal / creator | Yes |
| OQ-12 | Can Grayson's accept approve a clip for posting? | No; curator only | No |
| OQ-13 | Legal review of Gear 1 and vendor terms | Proceed; consult a lawyer before the first Gear 2 release (include Gemini copyrighted-audio & Matchering reference review) | No (your risk call) |
| OQ-14 | Strike governor thresholds | Pause a platform after 2 removals/mutes in 90 days + curator artist/label denylist | No |
| OQ-15 | Sample sources for owned material | Self-made and CC0 only at first | No |
| OQ-16 | Release entity (T9) | Personal until decided; field left blank | Before first release |
| OQ-17 | AI disclosure policy | Label AI vocals; bio line; truthful distributor answers | No |
| OQ-18 | Succession and break-glass | Offline emergency kit; Grayson can stop, not administer | No |
| OQ-19 | Separate Linux users per service | **DECIDED 2026-12-01 (v2.1, Amendment #7):** Yes — separate `ttt-ci` UIDs (`wfdj-bot`, `wfdj-worker`, `wfdj-watchdog`) + 3-UID pod (`wfdjsvc`, `reaperd`, `studio`) + lane-bounded worker + minimal MVP CI (Amendments #10–#12) | Yes (CP2/RP7) |
| OQ-20 | Accept residual pod egress risk | Accept | No |
| OQ-21 | Build our own REAPER tool layer | **DECIDED 2026-12-01:** Wrap a vetted, vendored open-source REAPER MCP server behind `wfdj-reaper-proxy` (stripped of Lua/shell/path tools, CI-enforced) | Yes |
| OQ-22 | Signature element | Defer; schema supports it | No |
| OQ-23 | Repo housekeeping | Commit `WFDJ-PRD.md` v2.1 + `docs/impl-plan.md`; archive `Main Stage PRD.md` and delete zip (Wave 0) | No |
| OQ-24 | Club/social loudness target | **DECIDED 2026-12-01 (v2.1):** Per-lane targets (`BassHouse_126` −7.5, `Dubstep_140` −6.5, `TechHouse_126` −8.8 LUFS ± 1.0) with soft-clipper + LSP/ReaLimit in `Master_Finalize` | No |
| OQ-25 | Exploration share and proof thresholds | 17.5%; N ≥ 8 per variant, 2 weeks, 1.25×, p < 0.10 | No |
| OQ-26 | Pop-trigger thresholds | 2.5× median, ≥ 1,000 views, 15-post floor, 60-post pivot at 5× | No |
| OQ-27 | Nightly stop hour (T11) and drain | **DECIDED 2026-12-01:** 02:00 America/Chicago, 15-minute drain | Yes |
| OQ-28 | Posting cadence | 15–25 clips a week | No |
| OQ-29 | Sound-edit length | 62–90 s, hook at 0:00 | No |
| OQ-30 | Paid sound-count data (Chartmetric / Soundcharts) | Not in MVP; screenshots instead | No |
| OQ-31 | Neon plan and restore window | **DECIDED 2026-12-01:** Launch, 7-day history, scale-to-zero off | Yes |
| OQ-32 | Idle, hard-cap and extend limits | 20 min idle, 4 h cap, 3 extends of 20 min | No |
| OQ-33 | Ops LLM for weekly lesson drafts | Through Neon AI Gateway chat; Anthropic key as fallback | No |
| OQ-34 | Fallback GPUs when PRO 6000 is out of stock | Only the Workstation edition of the same card | No |

**34 open questions.** Eleven blocked MVP work. All eleven were decided on 2026-12-01.

---

## Details

### OQ-01 Media store
- **Why it matters.** Google Workspace Business Starter ($7–9/mo) does not include Shared Drives and caps storage at 30 GB (overflowing in ~1 month of lossless masters + stems + backups). Meanwhile Slack Free caps workspace file storage at 5 GB. Cloudflare R2 (~$3/mo for 200 GB, zero egress) gives short-lived presigned URLs so RunPod holds zero standing media credentials and lossless hydration bypasses Slack's 5 GB cap.
- **Decision (2026-12-01, Amendment #1):** **Cloudflare R2** (`wfdj-media` + `wfdj-private` buckets) via `MediaStore` interface (optional `gdrive` fallback retained).

### OQ-02 GPU spend caps
- **Why it matters.** These are hard refusals in code. Too low and makes are blocked mid-day; too high and a bad day costs more.
- **Options.** Any pair. $25/day is about 9 GPU-hours. $300/month is about 3.7 hours a day.
- **Default.** $25 and $300, with a curator-only time-boxed override.

### OQ-03 Prepaid RunPod ceiling
- **Why it matters.** RunPod has no budget cap. Keeping a low prepaid balance with auto-recharge off is the only limit that works if every piece of our software fails.
- **Options.** $30 (about 11 hours), $60 (about 22 hours), $100.
- **Default.** $60. You top up by hand about twice a month at the planned usage.

### OQ-04 Dead-man alert
- **Why it matters.** If the watchdog dies while a pod is on, someone has to know.
- **Decision (2026-12-01):** `healthchecks.io` free tier posting into dedicated Slack channel `#wfdj-alerts` (with mobile push set to "all messages" on Bryson's phone) plus email backup. SMS optional.

### OQ-05 SoundCloud titles in embeddings
- **Why it matters.** SoundCloud's API terms bar using its content as input to AI. A title string is probably harmless, but it is their content returned by their API.
- **Options.** (a) Do not embed API-returned strings; embed what you and Grayson type in the rubric and the tags inside the purchased file. (b) Embed titles and artists too.
- **Default.** (a). Retrieval loses little because the rubric text carries the meaning.

### OQ-06 Distributor
- **Why it matters.** It sets ingest time, clip-start rules, AI policy and yearly cost. Uploads are manual either way.
- **Options.** DistroKid (TikTok in 1–2 days per its support page), TuneCore (about 5 days, stricter generative-AI policy), TikTok SoundOn (timing unverified).
- **Default.** DistroKid.

### OQ-07 Sound buffer
- **Why it matters.** The baseline made "5 live sounds at all times" a law. It cannot be met in month one and should not block posting.
- **Options.** Target 3, 5 or 8; warn-only or blocking.
- **Default.** Target 5, warn below 3, never blocking.

### OQ-08 Starting genre lanes
- **Why it matters.** Templates, references, genre cards and the first experiments are per lane. "Every genre" is not buildable for MVP.
- **Decision (2026-12-01, v2.1 Amendment #12):** Bass music act with four MVP lanes (`L1` rap × bass house `BassHouse_126`, `L2` rap × dubstep/riddim `Dubstep_140`, `L3` pop × dubstep `Dubstep_140`, `L4` country × tech house `TechHouse_126`, plus `OpenFormat_Mashup` fallback). Deepened with Vital/LSP/Airwindows evaluation, `Dubstep_140` kick+snare sidechain, Phrygian/D1 theory rules, extended DAW verbs, and a quantitative draft audio-critic loop.

### OQ-09 Data centre
- **Why it matters.** The weights volume is tied to one data centre. If that site is out of PRO 6000 cards, you cannot start.
- **Options.** Any US Secure Cloud site listing the card.
- **Default.** Choose at setup by checking stock; record it in the env registry.

### OQ-10 Jev outage behaviour
- **Why it matters.** The gap audit locked "fail closed for start and make". That would stop all music whenever the gateway is down.
- **Options.** (a) As locked: no start, no make. (b) Start allowed (deterministic guards still apply); make allowed only after a human presses "run with unranked retrieval". (c) Fail open silently.
- **Default.** (b). Destructive tool calls still fail closed.

### OQ-11 TikTok account type
- **Why it matters.** Business accounts may use only the Commercial Music Library, which rules out Gear 1.
- **Options.** Personal/creator, or Business.
- **Default.** Personal/creator.

### OQ-12 Collaborator publish approval
- **Why it matters.** Speed versus one accountable voice for what goes out under your name.
- **Options.** Curator only; or either partner.
- **Default.** Curator only. Grayson's accept still builds the library.

### OQ-13 Legal review
- **Why it matters.** Gear 1 uses other people's recordings without a licence. Short length is not a defence. Purchased downloads are licensed for DJ use, not for stem separation or reposting. This is the largest non-technical risk in the plan.
- **Options.** (a) Proceed as designed and accept the risk. (b) Consult an entertainment lawyer first. (c) Restrict Gear 1 to material you have permission for.
- **Default.** (a) for clips, with (b) before the first Gear 2 release and before any paid promotion. The PRD is not legal advice.

### OQ-14 Strike governor
- **Why it matters.** A ban ends the account that the whole plan builds.
- **Options.** Pause after 1, 2 or 3 removals in 90 days; or no automatic pause.
- **Default.** Warn at 1, pause that platform at 2 in 90 days until you clear it.

### OQ-15 Sample sources
- **Why it matters.** Sample-pack licences forbid distributing a sample on its own. An owned element that is just a loop would breach that and could be claimed by others using the same loop.
- **Options.** Self-made and CC0 only; or add licensed packs (Splice and similar) for use inside full productions.
- **Default.** Self-made and CC0 first. Add packs later with each pack's licence recorded.

### OQ-16 Release entity (T9)
- **Why it matters.** It decides who signs the distributor agreement and who owns the masters.
- **Options.** Personal, or Helium Solutions.
- **Default.** Undecided; the field stays blank and the first release waits for it.

### OQ-17 AI disclosure
- **Why it matters.** TikTok requires a label on realistic AI-generated media. AI-assisted arrangement is a grey area. Distributors ask at upload.
- **Options.** Label everything; label only AI vocals or voices; label nothing.
- **Default.** Label AI vocals or voices; one line in the bio; truthful answers to distributors.

### OQ-18 Succession
- **Why it matters.** You are the only owner of every account.
- **Options.** Offline emergency kit only; or add Grayson as a second owner on some services.
- **Default.** Offline kit. Grayson can stop the GPU from Slack and nothing else.

### OQ-19 Separate service users & MVP hardening
- **Why it matters.** Sharing one UID on `ttt-ci` lets a bug in the bot read the worker's RunPod/R2 secrets via `/proc`; sharing UID `studio` on the pod lets an untrusted plugin/agent `ptrace` REAPER or tamper with `__startup.lua`.
- **Decision (2026-12-01, Amendments #7, #10, #11, #12):** Separate `ttt-ci` UIDs (`wfdj-bot`, `wfdj-worker`, `wfdj-watchdog`), 3-UID pod isolation (`wfdjsvc`, `reaperd`, `studio`), lane-bounded `wfdj-worker` concurrency, and minimal GitHub Actions CI baked directly into MVP.

### OQ-20 Pod egress
- **Why it matters.** The pod cannot be firewalled from inside. A hostile plugin could send out borrowed stems. It cannot reach credentials.
- **Options.** Accept; or move analysis to a separate pod with no agent.
- **Default.** Accept.

### OQ-21 Build the REAPER tool layer
- **Why it matters.** The ADR says to start from `dsh-reaper-mcp` and `cli-anything-reaper`. Neither could be found as a published package.
- **Decision (2026-12-01, Amendment #3):** Wrap a vetted, vendored open-source REAPER MCP server behind `wfdj-reaper-proxy` (evaluated in Wave 0.5 spike `SP-REAPER`, stripped of all Lua/shell/path tools with a mandatory MVP CI check; hand-written Lua bridge fallback if no upstream passes).

### OQ-22 Signature element
- **Why it matters.** A recurring sound makes clips recognizable; locking it early could lock in a weak one.
- **Options.** Pick now; or after the first pop.
- **Default.** After the first pop. The schema has the flag.

### OQ-23 Repo housekeeping
- **Why it matters.** The repo has no commits, the old PRD is still at the root, the handoff zip contains the old PRD, and `.gitignore` misses `.claude/`, credential JSON and `.env.*`.
- **Options.** Commit `WFDJ-PRD.md` as the PRD of record and move `Main Stage PRD.md` to `docs/archive/`; or keep both.
- **Default.** Commit the new one, archive the old one, delete the zip, extend `.gitignore`. Not done in this phase.

### OQ-24 Loudness target
- **Why it matters.** Neither TikTok nor Instagram publishes one, and bass house / dubstep / riddim masters run louder than −8.8 LUFS house.
- **Decision (2026-12-01, v2.1):** Per-lane club/social targets in `genre_cards` / `rules` (`BassHouse_126` −7.5 ± 1.0, `Dubstep_140` −6.5 ± 1.0, `TechHouse_126` −8.8 ± 1.0 LUFS) using a soft-clipper + LSP Limiter / ReaLimit chain in `Master_Finalize.rpp`, plus −14.0 LUFS for streaming masters. Tune by ear (A-18) and A/B test in SC1.

### OQ-25 Exploration and proof
- **Why it matters.** Higher thresholds mean fewer false lessons and far fewer lessons.
- **Options.** Exploration 10–25%; N per variant 6–12; effect 1.15–1.5×; p 0.05–0.20.
- **Default.** 17.5%; 8; 1.25×; 0.10; two weeks. Expect about one experiment every 4–6 weeks.

### OQ-26 Pop trigger
- **Why it matters.** It decides when you spend one to two weeks on a Gear 2 sprint.
- **Options.** 2×, 2.5× or 3× median; view floor 500–5,000.
- **Default.** 2.5×, 1,000 views, after 15 scored posts. The system only raises a card; you press the button.

### OQ-27 Nightly stop (T11)
- **Why it matters.** Late sessions get cut.
- **Options.** Any hour; drain 10–30 minutes.
- **Default.** 02:00 America/Chicago with a 15-minute drain. A new session may be started after the stop.

### OQ-28 Posting cadence
- **Why it matters.** The baseline said 2–3 a day. That is 14–21 a week of grading, filming and posting on top of everything else.
- **Options.** 10, 15–25, or 21+ a week.
- **Default.** 15–25 a week.

### OQ-29 Sound-edit length
- **Why it matters.** The baseline's 15–30 s has no source, and DistroKid only lets you pick a clip start above 1:16.
- **Options.** 30–60 s; 62–90 s; over 1:16.
- **Default.** 62–90 s with the hook at 0:00. The first real upload tests it.

### OQ-30 Paid sound-count data
- **Why it matters.** Screenshots cost you minutes a day; Chartmetric's API starts at about $350 a month.
- **Options.** Screenshots only; Soundcharts; Chartmetric.
- **Default.** Screenshots in MVP. Revisit when one sound passes 1,000 videos.

### OQ-31 Neon plan
- **Why it matters.** The free plan keeps 6 hours of history and sleeps after 5 minutes idle, which slows Slack acks.
- **Options.** Free; Launch (history up to 7 days); Scale (up to 30).
- **Default.** Launch, 7-day history, scale-to-zero off, plus the nightly encrypted dump.

### OQ-32 Session limits
- **Why it matters.** Shorter limits save money and interrupt long studio sessions.
- **Options.** Idle 10–30 min; cap 2–6 h; 0–5 extends.
- **Default.** 20 min, 4 h, 3 extends of 20 min (ADR values plus an extend limit).

### OQ-33 Ops LLM for lesson drafts
- **Why it matters.** Cost, and which provider sees your grades and post data.
- **Options.** A chat model through Neon AI Gateway; Anthropic direct; OpenAI direct.
- **Default.** Gateway chat, Anthropic key as fallback. A few dollars a month.

### OQ-34 Fallback GPUs
- **Why it matters.** The ADR locks the PRO 6000. Allowing an A100 or H100 keeps you working during stock-outs at a different price and unknown speed.
- **Options.** Same card only; add A100 80 GB ($2.09–2.19/h); add H100 ($2.89+/h).
- **Default.** Same card (Workstation edition as the only fallback).
