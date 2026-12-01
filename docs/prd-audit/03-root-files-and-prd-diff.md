# Auditor 03: root files and OLD vs NEW PRD diff

Audit date: 2026-12-01. Read-only audit. No files other than this one were edited.

## Sources and abbreviations

| Tag | Path | Size |
| --- | --- | --- |
| OLD | `C:\worldfamousdj\Main Stage PRD.md` (Cursor-era, dated Nov 29 2026) | 468 lines |
| NEW | `C:\Users\Owner\Downloads\main_stage_prd.md` (Gemini-expanded, "Master Blueprint Edition", dated Dec 1 2026) | 666 lines |
| HO | `C:\worldfamousdj\HANDOFF_CLAUDE.md` (dated 2026-11-30) | 200 lines |
| RM | `C:\worldfamousdj\README.md` | 123 lines |
| ENV | `C:\worldfamousdj\.env.example` | 135 lines |
| PKG | `C:\worldfamousdj\package.json` | 30 lines |
| TS | `C:\worldfamousdj\tsconfig.json` | 22 lines |
| GI | `C:\worldfamousdj\.gitignore` | 48 lines |
| LOCK | `C:\worldfamousdj\package-lock.json` (top-level entries only) | lockfileVersion 3 |

Line numbers cite the file shown. Where a fact is cross-checked against code, the code path is given.

---

## 0. Top findings (read first)

1. **The repo still holds the OLD PRD.** NEW exists only at `C:\Users\Owner\Downloads\main_stage_prd.md`. HO:14 and RM:3 point at `Main Stage PRD.md`. The zip (`wfdj-claude-handoff.zip`) also contains the OLD PRD (same 31,580 bytes). NEW is not in git.
2. **NEW reverses the storage decision without a source.** NEW requires a Google Workspace Shared Drive or Cloudflare R2 because a consumer service account has a 0 GB quota (NEW:367, NEW:638, NEW:650). ENV:34-37, RM:50, RM:106, RM:112 and HO all still assume a service account on Drive. R2 has no env vars at all. No doc in `docs/` mentions Shared Drive or supportsAllDrives.
3. **Jev relevance threshold conflicts.** NEW:348 says keep top 8 with `relevance >= 0.55`. ENV:116 and `docs/jev-decisions.md:217` set `JEV_MIN_RELEVANCE=0.35`. NEW uses 0.35 for answerability (NEW:348), so the env name may be conflating two thresholds.
4. **Tempo-ratio sets disagree.** NEW:392 allows r in {1.0, 2.0, 0.5, 1.5, 0.75}. NEW:187 (`genre_bridges.tempo_ratio`) and OLD:306 use the bridges {1:1, 2:1, 3:2, 4:3}. 4:3 (1.333) is absent from the NEW:392 set.
5. **Slack ack budget conflicts.** NEW:523 says ack in under 1,500 ms. NEW:567 (P2) and NEW:478 say under 3 s. HO:42 says "slash 3s ack". Slack's hard limit is 3 s.
6. **Jev outage policy changed.** HO:121 (B13) says "fail-closed make/start". NEW:350 fail-closes automated starts but lets a human `/music start` through during a Jev outage. This is a changed decision, not flagged in NEW.
7. **Env var names drift from NEW.** NEW uses `NEON_AI_GATEWAY_KEY` (NEW:143, 144, 344) where ENV:109 has `NEON_AI_GATEWAY_TOKEN`. NEW uses `GOOGLE_GENAI_API_KEY` (NEW:143) where ENV:102 has `GEMINI_API_KEY`.
8. **Polling and cache values disagree with NEW.** `SOUNDCLOUD_POLL_SECONDS=180` (ENV:92) vs "every 5 minutes" (NEW:365, NEW:570). `WORKER_POLL_MS=5000` (ENV:134) vs "every 2s" (NEW:482). `CACHE_SLACK_FILES_TTL_DAYS=7` and `CACHE_EXPORTS_TTL_DAYS=2` (ENV:45-46) vs a uniform 72h TTL (NEW:476, NEW:556). OLD:221 says "Week of Slack files cannot fill root".
9. **NEW pulls scale work into MVP.** Stems (BS-RoFormer, HTDemucs), allin1 beatgrids, BTC, WhisperX, the theory engine and the lessons loop were Scale items in OLD:350-357 (S1, S2, S7). NEW makes them MVP acceptance (NEW:652, NEW:573, NEW:534). The Phase 0 buffer of 5 live sounds (NEW:613) is not achievable on the 2-7 day ingest figure in the same document (NEW:22).
10. **Lost decisions and risks.** Dropped from NEW: the Scoreboard metric table (OLD:402-411), the Burnout / build-slower / AI-platform-rules / no-breakout-in-90-days risks (OLD:431-434), the open decisions on signature element and starting genre lanes (OLD:456, 458), the "planning estimates" caveat (OLD:380), the 15-25 posts/week honest constraint (OLD:104), the Qwen ">=100 tok/s" target (OLD:135), the "Qdrant deferred" lock (OLD:132), and "Music Qwen stays on-pod, NOT via Gateway" (ENV:107-108).
11. **Code and scripts do not match the PRD's services.** No `wfdj-watchdog`, `wfdj-pod-worker`, `wfdj-video-prep`, `wfdj-theory-check` or `wfdj-audio-qa` entrypoint exists in `src/` or PKG scripts. There is no production `start` script for the systemd units in CP4. `src/workers/queue-worker.ts:5` documents `status=pending` and `:10` defines a JobType set that does not match the PRD `jobs` CHECK list (NEW:244-245).
12. **No commits exist.** `git log` reports the branch has no commits. Everything, including `package-lock.json` and the zip, is untracked. `.gitignore` does not cover `.claude/` or the zip.

---

## 1. Summary of each root file

### 1.1 `Main Stage PRD.md` (OLD, 468 lines)
- **Intent:** Product and stage plan for WFDJ. Two gears: Gear 1 attention (mashups, 2-3 posts/day, not releasable, OLD:19), Gear 2 ownership (owned elements become originals, OLD:20). Goal: Texas festival or sold-out DFW headline by Dec 2027, EDC 2028 stretch (OLD:15).
- **Decisions recorded:** Neon Postgres + pgvector + PITR (OLD:124); gemini-embedding-2 @1536 (OLD:128); Jev 1.14 via Neon AI Gateway (OLD:129); ScaleDown CDM Phase 1 (OLD:130); RunPod RTX PRO 6000 on-demand ~$2.69/hr (OLD:134); Qwen3.8-27B FP8+MTP, >=256K, >=100 tok/s (OLD:135); 20 min idle, 5 min warn, 4 h cap, no overnight GPU (OLD:137); audio leaving machine allowed (OLD:138); dual-track commercial path (OLD:141); 1Password to /etc/wfdj/env (OLD:142); no Redis (OLD:143); systemd trio (OLD:144); TikTok manual tap (OLD:145). ADR is the authority (OLD:5).
- **Brain:** seven memory layers (OLD:69-81) with guards: N>=8 per variant, two separate weeks, 15-20% exploration, curator vs crowd separation (OLD:96-104).
- **Build lists:** progression P1-P10 (OLD:183-195), control plane CP1-CP10 (OLD:215-226), music studio R1-R7 (OLD:248-258), MVP M0-M7 (OLD:334-344), Scale S1-S11 (OLD:348-360), 12-month plan (OLD:372-378), weekly rhythm (OLD:386-398), scoreboard (OLD:404-420), risks (OLD:426-435), MVP acceptance (OLD:441-448), open decisions (OLD:454-459) and progression locks (OLD:463-468).
- **Stack named:** Slack Bolt/Socket Mode (OLD:111, 210), Neon, RunPod, vLLM, dsh, REAPER, Tailscale, Drive, SoundCloud, music21, pyloudnorm, BTC, RMVPE, Whisper, Essentia, LAION CLAP (OLD:297-318).

### 1.2 `HANDOFF_CLAUDE.md` (200 lines, dated 2026-11-30)
- **Intent:** Briefing for the next Claude session (control plane and identity owner). Read order, locked stack, ownership split, doc map, Phase -1 / 0.5 status, first tasks (HO:12-171).
- **Decisions:** Neon + pgvector + PITR; roles `wfdj_app` / `wfdj_music` / `wfdj_readonly`; Jev 1.14 via Gateway; gemini-embedding-2 @1536 with DB code `gemini-embedding-2-1536`; ttt-ci as control host; RunPod PRO 6000; Qwen3.8-27B FP8+MTP via vLLM; dsh; Tailscale ACL + Slack membership only; no Redis; 1Password Environment to /etc/wfdj/env (HO:20-29).
- **Gap verdict:** "Can we fully build from the PRD today? NO." 14 P0 blockers (B1-B14), 11 P1, 8 P2, 11 human TBD (HO:86-100). Those counts are not verifiable in this audit because `docs/gap-audit-final.md` is outside scope.
- **Migration ceiling:** 0012 (HO:99). Verified: `migrations/` contains 0001-0012 and `apply.sh` / `apply.ps1`.

### 1.3 `README.md` (123 lines)
- Project purpose, architecture diagram, repo layout, prerequisites (Node 20+, psql, Slack admin, Tailscale, Google Drive folder with service account, 1Password vault) (RM:44-53).
- Quick start: `cp .env.example .env`, `npm install`, `npm run typecheck` (RM:57-63).
- Phase 0 migration via `migrations/apply.ps1` or `apply.sh` (RM:67-84).
- Stub run commands: `dev:bot`, `dev:worker`, `job:export 0.1.0` (RM:88-92). Bot in stub mode if SLACK_* absent (RM:89).
- MVP loop (RM:96-100) and manual steps for Bryson (RM:104-115).
- License line: "Personal Neon + GitHub" (RM:121-123).

### 1.4 `.env.example` (135 lines)
- About 70 variable names, active and commented across Neon, Slack (6 channels, 2 user IDs), Drive, local cache and TZ, Tailscale, RunPod, Qwen split URLs, SoundCloud, embeddings, Gateway, Jev, ScaleDown (commented), agents (Anthropic, OpenAI, Neon MCP), and worker. Full table in section 4.

### 1.5 `package.json` (30 lines)
- `"type": "module"`, Node `>=20`.
- Scripts: `build` (tsc), `typecheck`, `dev:bot` (tsx watch src/slack/bot.ts), `dev:worker` (tsx watch src/workers/queue-worker.ts), `job:export`, `db:migrate` (PowerShell).
- Dependencies: `@slack/bolt ^4.4.0`, `dotenv ^16.5.0`, `pg ^8.16.0`, `zod ^3.25.0`. Dev: `@types/node ^22.15.0`, `@types/pg ^8.15.0`, `tsx ^4.19.0`, `typescript ^5.8.0`.

### 1.6 `tsconfig.json` (22 lines)
- ES2022, NodeNext modules, `rootDir: src`, `outDir: dist`, `strict`, `noUnusedLocals`, `noUnusedParameters`, `include: ["src/**/*"]`. Nothing PRD-specific. Python components named in NEW (music21, audio-separator, allin1, matchering, wfdj-theory-check, wfdj-audio-qa) cannot be built or typed by this config.

### 1.7 `.gitignore` (48 lines)
- Ignores `.env`, `.env.local`, `.env.*.local`; allows `.env.example` (GI:2-5).
- Ignores `node_modules/`, `dist/`, build caches (GI:8-12).
- Ignores media and model files: `media/`, `models/`, `datasets/`, audio extensions, `*.ckpt`, `*.safetensors`, `*.pt`, `*.onnx` (GI:14-28). Matches NEW's "do not commit media/models" intent.
- Ignores OS/editor dirs, logs, dumps, `.tmp/`, `.cache/` (GI:30-48).

### 1.8 `package-lock.json` (top-level only)
- lockfileVersion 3, name and version match PKG. Direct deps resolved: `@slack/bolt 4.7.3`, `dotenv 16.6.1`, `@types/node 22.20.7`, `@types/pg 8.23.1`. Transitive `express 5.3.0` and `axios 1.21.1` are present, most likely via Bolt and `@slack/web-api`. 168 top-level `node_modules` entries (including esbuild 0.28.2 for tsx).
- No deps for Google, R2, RunPod, SoundCloud or Jev (see section 5).

### 1.9 Repo state (from `git` and `ls`)
- `git status`: all root files untracked. "does not have any commits yet".
- `.claude/` contains only `worktrees/`. `node_modules/` exists. No `.env` in the repo root (good).
- `src/` contains `config.ts`, `db/client.ts`, `jobs/export-dataset.ts`, `rag/retrieve.ts`, `slack/bot.ts`, `slack/rubric.ts`, `workers/queue-worker.ts`.
- `migrations/` contains 0001-0012 plus `apply.sh` and `apply.ps1`.

---

## 2. OLD vs NEW PRD diff

### 2.1 Structure and precedence
- NEW is a re-platform of OLD into one blueprint, with sections 1-12 (NEW:13-667). It states ADR wins (NEW:7) and embeds all ADR locks (NEW:5). ADR was not read by this auditor, so that claim is unverified here.
- OLD kept addenda (progression, control plane, studio automation). NEW folds them into sections 3-9 and gives each component a row with "Done When" (NEW:549-594).
- NEW adds a `Users` table with OS users and a Tailscale ACL JSON block (NEW:67-76, NEW:111-139). OLD had only a prose table (OLD:54-58).

### 2.2 Added in NEW (no OLD equivalent)

| Item | NEW line | Sourced in repo docs? | Note |
| --- | --- | --- | --- |
| Shared Drive / R2 media storage, 0 GB SA quota | NEW:22, 367, 476, 557, 638, 650 | No | Contradicts ENV:34-37, RM:50, HO |
| Pre-release distribution gate, `official_sounds.status` | NEW:24 | Partially (OLD:22 is prose only) | Schema NEW:207 |
| Acoustic solo window 3.0-5.0 s, stems muted at or below -60 dBFS | NEW:25, 429, 450 | No | 3.69 s = 2 bars at 130 BPM (checked) |
| 5-Sound Ready Buffer (>=5 live_on_tiktok) | NEW:26, 613, 635 | No | Phase 0 feasibility issue, see 6.1 |
| Accept does not auto-boot GPU, `auto_boot_gpu=false` for deconstruct | NEW:42, 367-368 | HO:126 has the rule, not the hydration job | New job type |
| Lossless hydration to Drive/R2, dormant deconstruct job | NEW:43, 367-368 | No | Adds M2b |
| Pod deconstruction: BS-RoFormer, HTDemucs v4, allin1, BTC, WhisperX | NEW:45, 370-380 | No | Was Scale S2 (OLD:351) |
| Two-partner grading precedence | NEW:98-105 | No | Curator overrides collaborator; see 6.1 |
| Actor enum fixed: curator, collaborator, crowd, system, agent | NEW:85-96 | Partially (HO:118 B10) | Resolves B10 |
| Shared pod env rule: zero Slack tokens, zero RUNPOD_API_KEY on pod | NEW:144 | not in HO | Security-positive, new |
| Secrets matrix split (control vs pod) | NEW:142-144 | Partially (RM:51) | Names differ from ENV |
| Host slice: `wfdj.slice` CPUWeight 400, MemoryLow 3G, MemoryMax 6G; user slices MemoryHigh 7G | NEW:478 | No | Not in any env var or doc |
| Queue SQL with `FOR UPDATE SKIP LOCKED`; heartbeat 30 s; sweep 60 s | NEW:483-503 | Partially (docs/ not read) | Worker poll 2 s conflicts with ENV:134 |
| Single-active GPU via partial unique index `uniq_single_active_gpu_session` | NEW:288-291 | HO:109 (B1) | Implemented in DDL, `((1))` constant-expression index |
| Stage A (<=180 s provisioning) plus Stage B (<=300 s inference + REAPER) | NEW:509-511 | HO:111 (B3: 300 s only) | Stage A has no env var |
| 01:45-02:00 CT drain, reject new make/start, 02:00 force-stop | NEW:517 | HO:33, 146; docs/ADR.md:83 (02:00 only) | 01:45 drain is new |
| 60 s orphan pod reconciler tagging `wfdj-studio` | NEW:519 | HO:110 (B2) | Tag name not in env |
| Slack ack under 1,500 ms and `chat.update` cards | NEW:523 | HO:42 says 3 s | See 6.1 |
| Jev call sites with JSON contracts and fail modes | NEW:344-351 | HO:121 (B13) | Gate fail mode changed |
| ScaleDown Compress/Extract on any blob over 12,000 tokens | NEW:353 | OLD:130 (Phase 1) | Phase label dropped |
| Hybrid RAG SQL with RRF k=60 and K=40 | NEW:313-340 | Partially (rag-embeddings.md, not read) | Pre-filter not in SQL, see 6.1 |
| Real 2 s queue poll, 900 s lease, 30 s heartbeat | NEW:482-503 | ENV:134-135 | Poll conflict |
| Pop trigger numbers: 15-post floor, >=2.5x median save/share, views >=1,000, 72 h | NEW:538, 540 | No (OLD:416 has no numbers) | New thresholds, unsourced |
| Lesson decay 10% per month; Monthly hygiene on the 1st | NEW:535 | No | New |
| Nightly rollup 03:00 CT; weekly synthesis Sunday 18:00 CT | NEW:533-534 | No | Weekly synthesis in MVP |
| Vision OCR via Gemini on `#wfdj-stats` as Day-1 MVP | NEW:463 | No (OLD:M5 says "nightly/manual pull") | New MVP dependency |
| Concrete mix specs: -8.8 LUFS club (tolerance -9.5 to -8.2), -1.0 dBTP, -14.0 LUFS streaming, -6.0 dBFS master headroom, 120 Hz mono, r >= 0.20 | NEW:420, 442-443, 449 | No (OLD:301 has -14/-1 only) | Club target unsourced |
| Matchering 2.0 reference pass | NEW:52, 420, 440 | No | GPLv3 tool in chain, see 6.2 |
| wfdj-audio-qa thresholds | NEW:444-451 | No | New gate |
| wfdj-theory-check: 5 hard rules, +-12% stretch, +-3 semitone guard | NEW:386-395 | Partially (OLD:306-309) | Soft rules turned into gates |
| REAPER headless: Xvfb :99, dummy audio 44.1 kHz / 1024, path jail, undo wrap | NEW:400-405 | Partially (agent-daw-manual.md, not read) | Paths and block sizes are new |
| Five genre `.RPP` templates with sidechain routing | NEW:412-420 | No | Template names unverified |
| Surge XT 2,500+ presets, sfizz, ReaSamplOmatic5000 sample vault | NEW:407-410 | No | Counts unverified |
| TikTok safe zone y=280..1350; 1080x1920 `libx264 -crf 18` `aac -b:a 320k` | NEW:457 | No | Safe zone unsourced |
| Dual Drive/R2 secrets to pod (`HF_TOKEN`, scoped media creds) | NEW:144 | Partially (ENV:39) | R2 creds have no env var |
| Relation to ACL: owners get tcp:22 and tcp:8000 on studio | NEW:133-136 | ENV:52-53 (crew only) | Owners' studio SSH is new |
| Intent to use `wfdj-pod-worker` as a separate pod daemon | NEW:95, 585 | OLD:258 (R7: "not a 4th systemd unit") | Architecture change, see 2.4 |
| Scale S6-S8 includes IG Reels, YT Shorts, Mixcloud APIs and `/release prep` | NEW:600 | OLD:355 has SoundOn/DistroKid | Distribution path changed |
| Decision-making note: "Decisions still open" removed | NEW:657-667 | OLD:452-468 | See 2.3 |

### 2.3 Removed or dropped from OLD (or HO)

| Item | OLD line | Status in NEW | Severity |
| --- | --- | --- | --- |
| Scoreboard metric table (paid tickets, fan videos, saves/shares per view, breakout rate, Spotify monthly listeners, curator rating, followers as context) | OLD:402-411 | Dropped; NEW:527 keeps the heading, no table | High |
| Risk: Burnout (H) | OLD:431 | Dropped | High |
| Risk: No breakout in 90 days (M) | OLD:432 | Dropped (60-post pivot kept) | Medium |
| Risk: AI music platform rules tighten (M) | OLD:433 | Dropped | Medium |
| Risk: Build slower than plan (M) | OLD:434 | Dropped | Medium |
| Risk: Viral clip can't release (borrowed song) (H) | OLD:429 | Merged into NEW:635 | Low |
| Open decision: signature element to lock later | OLD:456 | Dropped; NEW:599 mentions "locked brand signature element" as Scale | Medium |
| Open decision: starting genre lanes (pick 2-3) | OLD:458 | Dropped | High (blocks Phase 0 and genre cards) |
| Open decision: exact gen weights / inference server | OLD:459 | Dropped as closed (locked) | Low |
| "Decisions still open" section and its numbering | OLD:452-468 | Removed; only T1-T11 remain (NEW:656-667) | Medium |
| Qdrant deferred (named three times) | OLD:69, 132, 153 | Dropped | Low |
| Neon MCP is not a substitute for AI Gateway | OLD:126 | Dropped | Medium |
| "Music Qwen stays on-pod vLLM, NOT via Gateway" | ENV:107-108 (and OLD:155) | Not in NEW | Medium (prevents misrouting) |
| Qwen throughput target >= 100 tok/s | OLD:135 | Dropped; no acceptance test | Medium |
| Honest constraint: 15-25 posts/week proves only a handful of lessons/month | OLD:104 | Dropped | Medium (sets expectations for the brain) |
| Caveat: "Thresholds are planning estimates, tune with real numbers" | OLD:380 | Dropped | Medium (NEW presents numbers as fixed) |
| Latin, hip-hop and country caveat (results weaker until measured) | OLD:320 | Dropped | Low |
| LAION CLAP commercial-safe tags as a tagger | OLD:318 | Column kept (`clap_tags`, NEW:192); tool not named | Low |
| "Every fact stores a confidence score" | OLD:320 | Only genre cards carry confidence (NEW:186) | Low |
| Chartmetric streams-per-post claim | OLD:404 | Dropped (Chartmetric kept only as S6) | Low |
| Mixcloud mix cadence in weekly rhythm | OLD:396 | Dropped (Mixcloud kept at S8 and risk table) | Low |
| Saturday play-out "livestream or real gig from month 3" | OLD:398 | Reduced to "filmed live play-out" (NEW:626) | Low |
| Lessons engine as Scale S7 | OLD:356 | Moved to MVP (NEW:534) and also listed as S6-S8 (NEW:600) | Medium (duplicate) |
| Frequency-clash checker and hook scorer as MVP/Scale items | OLD:302-303 | NEW:597 places them in S1 only | Low |
| "Dual-track commercial path: research OK for learning; releases commercial-clear only" | OLD:141 | Partly kept (NEW:324); "commercial-clear" never defined | Medium |
| Signature and brand-fit rubric field name (`brand/signature fit`) | OLD:275 | Renamed to `brand_fit` (NEW:202) | Low |
| Seven-layer brain labels: Theory, Genre, Song, Taste, Performance, Lessons, Decision | OLD:73-81 | Re-grouped into 7 layers with different contents (NEW:182-238) | Low (labels moved) |
| `clip_elements` table and "signature-ready fields" as explicit schema | OLD:83 | `clip_elements` is referenced (NEW:207) but has no DDL in NEW; migration 0005 defines it | Low |
| HO B8: `commercial_track` 'unknown' forever (open blocker) | HO:116 | NEW keeps default 'unknown' (NEW:191, 199) without a fix | High |
| HO B6: `/music make` I/O contract "already locked in gap-audit" | HO:114 | Not stated in NEW | Medium |
| HO B7: REAPER license / headless / null-audio | HO:115 | NEW:400 states null-audio config and T10 (licence) | Covered, licence still open |
| HO: do not commit SA JSON, media or models | HO:115, 188 | NEW:144 and GI cover this partly | Covered |

### 2.4 Changed numbers and decisions

| Topic | OLD | NEW | Note |
| --- | --- | --- | --- |
| Gear 1 posting | 2-3/day (OLD:19) | 2-3/day (NEW:19) and Phase 1 "2-3/day" (NEW:614) | Same |
| Owned element cadence | "release owned sound every 2-4 weeks when buffer allows" (OLD:396) | "steady new owned element every 2-3 weeks" (NEW:614) | Changed: release becomes element |
| Phase 2 live | "DFW shows toward 200-500 cap" (OLD:376) | "DFW club/support shows building toward 200-500 cap" (NEW:615) | Wording only |
| Phase 4 proof | "Confirmed slot" (OLD:378) | "Confirmed festival or headline contract" (NEW:617) | Stronger |
| Pop trigger | Within ~72 h, "above-baseline" saves/share or fan-video acceleration; raw views never trigger (OLD:416) | >=15-post floor; >=2.5x rolling median; views >=1,000 (NEW:538-540) | Numbers new, unsourced |
| Kill / pivot | "after 60 posts, nothing beats ~5x" (OLD:418) | "60 consecutive posts after the 15-post floor ... 5.0x" (NEW:541) | Definition changed |
| Lesson proof | N >= 8 per variant, two separate weeks (OLD:98) | Same (NEW:539) | Same |
| Confidence decay | Unspecified (OLD:99) | 10% per month (NEW:535) | New number |
| Genre card override | ~50 songs (OLD:322) | >= 50 analyzed songs (NEW:533) | Same |
| Tempo bridges | 1:1, 2:1, 3:2, 4:3 as hard rules (OLD:306) | Bridges {1:1, 2:1, 3:2, 4:3} (NEW:187); validator set {1.0, 2.0, 0.5, 1.5, 0.75} (NEW:392) | Contradiction, see 6.1 |
| Stretch and pitch | Soft, tunable by loop (OLD:309) | Hard: +-12% stretch (NEW:392); +-3 semitone guard (NEW:391) | Soft turned hard |
| Loudness | Spotify -14 LUFS, -1 dBTP (OLD:301) | Club -8.8 LUFS (tolerance -9.5 to -8.2), -1.0 dBTP; streaming -14.0 LUFS (NEW:442-443) | Club target unsourced |
| Sub-bass mono | "mono low end" (OLD:306) | 120 Hz (NEW:420, 449); bass <150 Hz (NEW:394); 110 Hz HPF (NEW:415); 100 Hz vocal HPF (NEW:417) | Multiple cutoffs, see 6.1 |
| Pod runtime | "Worker reaches pod :8000 only when session ON" (OLD:258) | Pod worker claims jobs and runs dsh locally; ttt-ci only probes `/v1/models` (NEW:511, 585) | Architecture changed |
| Storage | Google Drive `WorldFamousDJ/media`, `datasets/v...` (OLD:117, 127) | Shared Drive or R2 (NEW:367, 638) | Changed, see 6.1 |
| Stock retry | "clear Slack error + retry guidance" (OLD:246) | 3 retries at 0 s, 15 s, 45 s, then ERROR (NEW:508) | Numbers new |
| Slack ack | Not stated in OLD | < 1,500 ms (NEW:523) vs <3s (NEW:478, 567) | Internal conflict |
| Grayson accept | "Curator grades only for publish" (OLD:332) and "Slack/curator (+collaborator)" (OLD:287) | Curator precedence, collaborator accept promotes to in_library (NEW:102-105) | OLD itself is inconsistent |
| Scale MVP pull-in | S1, S2, S7 at Scale (OLD:350-351, 356) | MVP acceptance (NEW:652, 573, 534) | Scope change, see 2.5 |
| Stats ingestion | "Nightly/manual pull; saves/share + fan-video scoreboard" (OLD:342) | Nightly Display API plus Vision OCR Day-1 MVP (NEW:462-463) | Added OCR |
| TikTok sound ingest time | Not stated | 2-7 business days (NEW:22) | Unsourced |
| 5-sound buffer | "several owned elements prepped" (OLD:386) | >= 5 live_on_tiktok at all times (NEW:26) | Quantified, unsourced |
| Matchering / audio QA | Not in OLD | NEW:440-451 | New |
| Phase 0 deliverables | "30-min live set; MVP grades flowing; 30+ clips" (OLD:374) | Adds 5 live sounds and grade flow with stems (NEW:613) | Larger Phase 0 |
| Daily rhythm | Morning/Midday/Evening (OLD:388-394) | Same windows, expanded actions (NEW:619-626) | Same timing |
| ACL | Prose (OLD:61) | JSON grants (NEW:111-139) | Concrete; owners get studio SSH |

### 2.5 Scope moves (Scale to MVP)

| Item | OLD location | NEW location | Impact |
| --- | --- | --- | --- |
| Full ingest and analysis (stems, beats, key, chords, sections) | OLD:351 (S2) | NEW:370-380 and P9 (NEW:573), MVP acceptance (NEW:652) | GPU deconstruction is now MVP |
| Theory and genre engine | OLD:350 (S1) | NEW:382-395 (M4a, MVP), S1 still lists genre cards (NEW:597) | Duplicate in NEW |
| Lessons engine | OLD:356 (S7) | NEW:534 (MVP), NEW:600 (S6-S8) | Duplicate in NEW |
| Release pipelines to SoundOn/DistroKid | OLD:355 (S6) | Replaced by `/release prep` packager (NEW:600) and "no public indie upload API" (NEW:22) | Distribution path unresolved |
| Hook machine | OLD:352 (S3) | NEW:599 (S3-S5) | Same |

---

## 3. HANDOFF_CLAUDE.md: every instruction, open item and status

### 3.1 Standing instructions to the next agent
1. Read `HANDOFF_CLAUDE.md` first, then follow the reading order: gap-audit-final, canonical-names, ADR, impl-plan, then specific docs (HO:73-82).
2. Do not invent artist name, Slack IDs, Tailscale emails, Neon region, SoundCloud playlist ID, GitHub org, Helium vs personal, or REAPER license. Leave placeholders or ask Bryson (HO:82, 162).
3. ADR wins over PRD on conflict; gap-audit and canonical-names win over older ops prose on accept/make and migration ceiling (HO:14, 194).
4. Grayson uses Slack slash commands only for GPU: `/music start|stop|status|make|extend`. No RunPod UI, no studio SSH, no overnight GPU (HO:31-33).
5. Accept does not equal make. Accept promotes to library only and never enqueues a make job (HO:124-126).
6. Migration ceiling is 0012 everywhere; Neon roles may be 0013 or an ops runbook (HO:99, 197).
7. Ownership: Claude = control plane and identity. Codex = music and data. Bryson = ops locks (HO:37-43).
8. Do not start Phase 1+ implementation until Phase -1 closes P0s and Bryson fills BLOCKER TBD or defers with placeholders (HO:97).
9. Phases are sequential gates (HO:152-155).
10. Re-read gap-audit and canonical-names at the start of every coding session until Phase 0.5 closes (HO:200).
11. Out of scope this session: production DAW make, inventing secrets, committing real `.env`, starting Phase 1+ full build (HO:171).

### 3.2 First concrete tasks (HO:160-171)
1. Confirm or fix doc drift: accept != make, ceiling 0012, QWEN_BASE_URL_* split, actor_type map vs access-doc logging language.
2. Draft Phase 0.5 specs for: single-active GPU (B1), orphan reconciler (B2), health timeout (B3), idle vs in-flight (B4), stock retry and lease TTL (S1, S2).
3. Align `.env.example` and README acceptance language with ceiling 0012 and channel env keys (incl. `SLACK_CHANNEL_BRAIN`).
4. Leave Bryson ops-checklist items as asks.

Status as observed in these files:
- Task 1: partly done. ENV:4 has accept != make. ENV:74-78 `QWEN_BASE_URL_POD` and `QWEN_BASE_URL_CONTROL` split exists (ENV:74-78). RM:107 and ENV reference 0012. `actor_type` map is in NEW:85-96 but OLD is still in the repo. Doc drift remains in the stored PRD (OLD) and in cache TTLs and Drive storage (section 6).
- Task 3: `SLACK_CHANNEL_BRAIN` present (ENV:26). Not in `src/config.ts` schema (config.ts:6-23).
- Tasks 2 and 4: outside this file set.

### 3.3 Open blockers (HO:103-122)

| ID | Blocker | Status per this audit |
| --- | --- | --- |
| B1 | No single-active GPU lock | NEW:288-291 partial unique index. Done in NEW design only. |
| B2 | No orphan reconciler | NEW:519 (60 s). Not in code. |
| B3 | health_gate no timeout | NEW:511 (Stage B 300 s; Stage A 180 s has no env). |
| B4 | Idle vs in-flight race | NEW:513-514 pauses while leases valid. |
| B5 | accept != make contradicted | NEW:42, 367-368, 102-105. Hydration job can run on next boot, not on accept. OK. |
| B6 | make I/O contract | Not in NEW. |
| B7 | REAPER license / headless / null-audio | NEW:400 gives config; T10 licence open. |
| B8 | commercial_track 'unknown' forever | NEW:191, 199 keep the default. Unresolved. |
| B9 | Neon roles not in migrations | NEW:176-180 defers to 0013 or runbook. |
| B10 | actor_type triple conflict | NEW:85-96 fixes the enum. Resolved in design. |
| B11 | Migration ceiling inconsistent | NEW:150 says 0001-0012; NEW:176 says 0013 for roles. Ambiguous. |
| B12 | Dual QWEN_BASE_URL | ENV:74-78 and NEW:511, 585 both use POD and CONTROL. Resolved. |
| B13 | Jev outage matrix | NEW:344-351. Gate fail mode changed (see 6.1). |
| B14 | Human/SaaS IDs missing | NEW:656-667 lists T1-T11. Open. |

### 3.4 Bryson TBD list (HO:130-146) and NEW's version (NEW:656-667)
T1 to T11 match in content. NEW adds: T1 handles on TikTok/IG/YT/Mixcloud/SoundCloud (NEW:657), T4 names the six channels including `#wfdj-brain` (NEW:660), T11 is "final sign-off" (NEW:667). Both list T11 as required 02:00 CT.

### 3.5 Zip contents (HO:175-188)
- The zip exists at repo root (141,837 bytes, 50 entries). It contains `.env.example` (5,270 bytes), `Main Stage PRD.md` (OLD, 31,580 bytes), `package.json`, `package-lock.json`, `tsconfig.json`, `HANDOFF_CLAUDE.md`, `README.md`, and 43 entries under `docs/`, `migrations/` and `src/`. No `.env`, `.pem`, `*-sa.json` or key file was listed.
- The zip therefore ships the OLD PRD, not NEW. Anyone reading the zip reads OLD.

### 3.6 Quick rules card (HO:192-200)
Consistent with NEW except: "Migration ceiling = 0012" (NEW:150, 176 ambiguity) and "Claude = control; Codex = music and data" (NEW:74 lists Claude and Codex together as ops agents without splitting music work).

---

## 4. `.env.example`: variables, service, PRD coverage

Legend: "covered" means NEW names the service and the variable's role. "partial" means the service is named but not the variable or its semantics. Line numbers are ENV unless marked.

### 4.1 Variables

| Variable (ENV line) | Service implied | NEW coverage | Status |
| --- | --- | --- | --- |
| `DATABASE_URL` (8) | Neon, role `wfdj_app` | NEW:143, 150-180 | covered |
| `DATABASE_URL_MUSIC` (10, commented) | Neon, role `wfdj_music` on pod | NEW:144, 179 | covered |
| `DATABASE_URL_READONLY` (12, commented) | Neon, role `wfdj_readonly` | NEW:180 | covered |
| `SLACK_BOT_TOKEN` (15) | Slack bot | NEW:143 | covered; optional in config.ts:8 |
| `SLACK_APP_TOKEN` (16) | Slack Socket Mode | NEW:143, 73 | covered |
| `SLACK_SIGNING_SECRET` (17) | Slack | NEW:143 | covered; relevance under Socket Mode unstated |
| `SLACK_TEAM_ID` (18) | Slack workspace | NEW:660 (T4) | partial; not in config.ts schema |
| `SLACK_CHANNEL_INGEST` (21) | `#wfdj-ingest` | NEW:660 | covered; config.ts:11 |
| `SLACK_CHANNEL_GRADES` (22) | `#wfdj-grades` | NEW:100, 660 | covered; config.ts:12 |
| `SLACK_CHANNEL_GEN` (23) | `#wfdj-gen` | NEW:660 | covered; config.ts:13 |
| `SLACK_CHANNEL_STATS` (24) | `#wfdj-stats` | NEW:463, 660 | covered; config.ts:14 |
| `SLACK_CHANNEL_OPS` (25) | `#wfdj-ops` | NEW:144, 660 | covered; config.ts:15 |
| `SLACK_CHANNEL_BRAIN` (26) | `#wfdj-brain` | NEW:534, 660 | covered; NOT in config.ts |
| `SLACK_USER_BRYSON` (29) | curator actor map | NEW:92, 660 | covered; config.ts:16 |
| `SLACK_USER_GRAYSON` (30) | collaborator actor map | NEW:93, 660 | covered; config.ts:17 |
| `GDRIVE_ROOT` (34) | Drive root path | none | partial; no path layout in NEW |
| `GDRIVE_MEDIA_PATH` (35) | Drive media | NEW:367 (Shared Drive, no path) | partial; conflicts with Shared Drive requirement |
| `GDRIVE_DATASETS_PATH` (36) | Drive datasets | NEW:293 (`dataset_exports`) | partial |
| `GOOGLE_APPLICATION_CREDENTIALS` (37) | Drive SA JSON | NEW:476 path | partial; SA alone cannot meet CP6 |
| `HF_TOKEN` (39, commented) | Hugging Face gated pulls | NEW:144 | covered |
| `LOCAL_MEDIA_ROOT` (43) | ttt-ci media | NEW:476 | covered; config.ts:18 |
| `CACHE_ROOT` (44) | ttt-ci cache | NEW:476 | covered |
| `CACHE_SLACK_FILES_TTL_DAYS=7` (45) | cache TTL | NEW:476, 556 say 72 h | CONFLICT |
| `CACHE_EXPORTS_TTL_DAYS=2` (46) | cache TTL | NEW:476 says 72 h | CONFLICT |
| `WFDJ_ENV_FILE` (47) | systemd env file | NEW:142, 206 | covered |
| `LOG_LEVEL` (48) | logging | none | no PRD coverage |
| `TZ=America/Chicago` (49) | Scheduling | NEW:517, 533, 534 | covered |
| `TAILSCALE_HOSTNAME_VPS=ttt-ci` (54) | Tailscale host | NEW:109, 472 | covered |
| `TAILSCALE_HOSTNAME_GPU_POD=wfdj-music` (55) | Tailscale pod host | NEW:511 | covered |
| `TAILSCALE_AUTHKEY_CONTROL`, `_STUDIO` (56-57, commented) | Tailscale auth keys | none | no PRD coverage |
| `RUNPOD_API_KEY` (62) | RunPod | NEW:143 | covered; not on pod (NEW:144) |
| `RUNPOD_TEMPLATE_ID` (63) | RunPod template | NEW:272 uses a template name `wfdj-pro6000-qwen-dsh`, not an ID | partial |
| `RUNPOD_NETWORK_VOLUME_ID` (64) | RunPod network volume | NEW:581 names `wfdj-qwen-weights` | partial |
| `RUNPOD_GPU_TYPE="NVIDIA RTX PRO 6000"` (65) | RunPod GPU | NEW:273 `RTX PRO 6000` | partial; naming differs |
| `RUNPOD_CLOUD=SECURE` (66) | RunPod cloud tier | OLD:134 only | partial |
| `RUNPOD_IDLE_MINUTES=20` (67) | idle stop | NEW:514 | covered |
| `RUNPOD_IDLE_WARN_MINUTES=5` (68) | idle warning | NEW:514 warns at 15 min (i.e., 5 min before 20) | covered; semantic ambiguity |
| `RUNPOD_HARD_CAP_MINUTES=240` (69) | 4 h cap | NEW:516 | covered |
| `RUNPOD_HEALTH_TIMEOUT_SEC=300` (70) | health gate Stage B | NEW:511 | covered; Stage A 180 s has no var |
| `RUNPOD_STOCK_RETRY_MAX=3` (71) | stock retry | NEW:508 | covered; backoff 0/15/45 s not in env |
| `QWEN_MODEL=Qwen/Qwen3.8-27B-FP8` (72) | model id | NEW:580 names the model, not the repo | partial; MTP has no var |
| `QWEN_MAX_MODEL_LEN=262144` (73) | context | NEW:580 `--max-model-len 262144` | covered |
| `QWEN_BASE_URL_POD` (76) | pod-local vLLM | NEW:585, 580 | covered |
| `QWEN_BASE_URL_CONTROL` (78) | health probe | NEW:511, 585 | covered |
| `QWEN_BASE_URL` (80, commented legacy) | legacy alias | HO:120 (B12) | covered; should be removed |
| `DSH_REAPER_PLUGIN` (83, commented) | dsh REAPER MCP | NEW:402 names `dsh-reaper-mcp` | partial |
| `SOUNDCLOUD_CLIENT_ID` (88) | SoundCloud Pro OAuth | NEW:143 | covered |
| `SOUNDCLOUD_CLIENT_SECRET` (89) | SoundCloud Pro OAuth | NEW:143 | covered |
| `SOUNDCLOUD_REDIRECT_URI=https://localhost/...` (90) | OAuth callback | NEW:662 (T6, open) | partial; placeholder looks like a live default |
| `SOUNDCLOUD_REVIEW_PLAYLIST_ID` (91) | `WFDJ Review` | NEW:661 (T5), 570 | covered |
| `SOUNDCLOUD_POLL_SECONDS=180` (92) | poll cadence | NEW:365, 570 say 5 min | CONFLICT |
| `GOOGLE_EMBEDDING_MODEL=gemini-embedding-2` (97) | embeddings | NEW:128, 301-304 | covered |
| `GOOGLE_EMBEDDING_DIM=1536` (98) | embedding dim | NEW:128 | covered |
| `GOOGLE_CLOUD_PROJECT`, `GOOGLE_CLOUD_LOCATION` (100-101, commented) | Vertex AI route | none | no PRD coverage |
| `GEMINI_API_KEY` (102, commented) | Gemini API route | NEW:143 names `GOOGLE_GENAI_API_KEY` | NAME MISMATCH; auth path undecided |
| `NEON_AI_GATEWAY_TOKEN` (109) | Gateway auth | NEW:143, 144, 344 name `NEON_AI_GATEWAY_KEY` | NAME MISMATCH |
| `NEON_AI_GATEWAY_BASE_URL` (110) | Gateway base | NEW:344 | covered |
| `NEON_AI_GATEWAY_CHAT_BASE_URL` (112, commented) | chat via Gateway | none | no PRD coverage |
| `JEV_MODEL=typesafeai-jev-1-14-0` (115) | Jev 1.14 | NEW:344-351 (model id not given) | partial |
| `JEV_MIN_RELEVANCE=0.35` (116) | rerank threshold | NEW:348 uses 0.55 for keep and 0.35 for answerability | CONFLICT |
| `JEV_RERANK_CANDIDATES=40` (117) | K | NEW:313, 344 | covered; 40 candidates vs 30 to Jev |
| `JEV_ENABLED=true` (118) | feature flag | none; NEW treats Jev as required | no PRD coverage; disabling changes safety posture |
| `JEV_TOOL_GATE=true` (119) | tool-call gate | NEW:351, 402 say "mandatory" | CONFLICT (toggle vs mandatory) |
| `SCALEDOWN_API_KEY`, `CDM_COMPRESS_ENABLED=false`, `CDM_EXTRACT_ENABLED=false` (122-124, commented) | ScaleDown CDMs | NEW:353 treats as active on >12,000 tokens; OLD:130 says Phase 1 | status conflict |
| `NEON_API_KEY` (128, commented) | Neon CLI and MCP | NEW:74 names Neon MCP only | partial |
| `ANTHROPIC_API_KEY` (129) | Claude API | none | no PRD coverage |
| `OPENAI_API_KEY` (130) | OpenAI API | none | no PRD coverage |
| `WORKER_ID=ttt-ci-1` (133) | worker identity | NEW:95 uses `wfdj-worker` as actor_id | naming differs |
| `WORKER_POLL_MS=5000` (134) | poll interval | NEW:482 says 2 s | CONFLICT; config.ts:22 default 5000 |
| `WORKER_LEASE_TTL_SEC=900` (135) | lease | NEW:503 | covered |

### 4.2 PRD services with no env var
- Cloudflare R2 (account, bucket `wfdj-media`, access keys): NEW:144, 367, 557, 638, 650. No R2 variables.
- Google Workspace Shared Drive ID and `supportsAllDrives` config: NEW:367, 557, 650. No variable.
- TikTok Display API credentials for nightly pull: NEW:462. No `TIKTOK_*` variables.
- Gemini for Vision OCR on `#wfdj-stats`: NEW:463. Key is commented out in ENV:102.
- 1Password CLI auth for `op` injection to `/etc/wfdj/env`: NEW:142, 554; OLD:206. No `OP_*` variable and no vault name variable.
- Watchdog cadences (30 s tick, 60 s sweep and reconciler): NEW:503, 513, 519. No variables.
- Orphan reconciler tag `wfdj-studio` on RunPod pods: NEW:519. No variable.
- Drain and force-stop window 01:45-02:00 CT, and force-stop hour: NEW:517, HO:146 (T11 "hour may move"). No variable.
- Stage A readiness timeout 180 s: NEW:510. No variable.
- Nightly rollup 03:00 CT and Sunday 18:00 CT lesson synthesis: NEW:533-534. No variables.
- Pod actor and worker names `wfdj-pod-worker`, `wfdj-watchdog`: NEW:95, 73. No variables.
- Deferred but named: Chartmetric / Soundcharts (NEW:464), IG Reels, YouTube Shorts, Mixcloud APIs (NEW:600), SoundOn and DistroKid (NEW:22). No variables. Acceptable if still deferred, but record it.
- Mixcloud host, Instagram Graph API and YouTube Data API: deferred (S6-S8). No variables.

### 4.3 Env vars with no PRD coverage
- `LOG_LEVEL` (ENV:48)
- `TAILSCALE_AUTHKEY_CONTROL`, `TAILSCALE_AUTHKEY_STUDIO` (ENV:56-57): NEW names no Tailscale auth-key lifecycle. Only the ACL.
- `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` (ENV:129-130): NEW names "Claude Code + Codex" as ops agents (NEW:74) and says Claude and Codex run weekly synthesis (NEW:534), but never says the API keys are used.
- `NEON_AI_GATEWAY_CHAT_BASE_URL` (ENV:112, commented): NEW does not say chat helpers go through Gateway.
- `JEV_ENABLED`, `JEV_TOOL_GATE` (ENV:118-119): toggles for behavior NEW calls mandatory or fail-closed.
- `GOOGLE_CLOUD_PROJECT`, `GOOGLE_CLOUD_LOCATION` (ENV:100-101): Vertex route, not named in NEW.
- `SLACK_TEAM_ID` (ENV:18): only in T4 (NEW:660).
- `WORKER_ID` (ENV:133): naming differs from NEW actor_id convention (NEW:95).
- `SOUNDCLOUD_REDIRECT_URI` (ENV:90): placeholder is a localhost URL while T6 (production callback) is open. Mark as placeholder.

---

## 5. `package.json` dependencies vs PRD

### 5.1 Declared dependencies

| Package (spec, lock) | PRD reference | Verdict |
| --- | --- | --- |
| `@slack/bolt ^4.4.0` (4.7.3) | Slack Socket Mode, slash commands, Block Kit, `chat.update` (NEW:73, 523, 143) | aligned |
| `dotenv ^16.5.0` (16.6.1) | None. PRD says prod reads `/etc/wfdj/env` and "bot starts without repo .env" (OLD:219 CP3) | dev-only; `config.ts:4` loads `.env` in every environment. Minor conflict with CP3. |
| `pg ^8.16.0` (lock resolves) | Neon Postgres, `FOR UPDATE SKIP LOCKED` queue (NEW:150, 483) | aligned; driver not named |
| `zod ^3.25.0` | None | undocumented; used by `src/config.ts:2, 6` |
| `@types/node ^22.15.0` (22.20.7) | PRD says Node 20 (NEW:472) | types ahead of runtime; minor |
| `@types/pg ^8.15.0` (8.23.1) | Neon / pg | aligned |
| `tsx ^4.19.0` | dev watch only (PKG:13-14) | dev only; systemd units cannot run `tsx` |
| `typescript ^5.8.0` | build | aligned |

### 5.2 Required by PRD but not declared
- Gemini SDK or REST client for `gemini-embedding-2` and Vision OCR (NEW:128, 301, 463). Not in PKG; `fetch` is possible but unspecified.
- Google Drive client with `supportsAllDrives` (NEW:367, 557). Not in PKG.
- Cloudflare R2 client (S3-compatible) (NEW:367). Not in PKG.
- RunPod REST/GraphQL client (`runpod_client`, R1) (NEW:508, 579). Not in PKG.
- SoundCloud API and OAuth client, poller (P5-P7) (NEW:570-571). Not in PKG.
- Jev / Gateway client (NEW:344). Not in PKG.
- ScaleDown client (NEW:353). Not in PKG.
- Scheduler for nightly, monthly and weekly jobs (NEW:533-535). PRD says systemd, but no timer units exist in the repo.
- Python environment for `wfdj-theory-check` (music21), `wfdj-audio-qa` (pyloudnorm, librosa, scipy), audio-separator, allin1, Matchering (NEW:382-384, 444, 440). No `requirements.txt` or `pyproject.toml` in the repo.
- `ffmpeg` (CP1, NEW:473) is a system package; no install step in repo.

### 5.3 Scripts vs PRD runbook and systemd
- CP7 deploy runbook: `git pull`, `npm ci && npm run build`, `./migrations/apply.sh`, `systemctl restart wfdj-*` (NEW:558). `npm run build` exists (PKG:11). `apply.sh` is not wired to npm; `db:migrate` runs PowerShell (PKG:16) and is Windows-only.
- CP4 systemd trio (`wfdj-bot`, `wfdj-worker`, `wfdj-watchdog`) (NEW:555). No `start` or `start:*` script. `dev:*` scripts use `tsx watch`, which is not a production runtime. No `wfdj-watchdog` file exists under `src/`. The `dev:worker` path is `src/workers/queue-worker.ts` (PKG:14).
- `wfdj-pod-worker` (NEW:73, 585), `wfdj-video-prep` (NEW:455), `wfdj-reaper-proxy` (NEW:402), `wfdj-theory-check` (NEW:384): no source in repo.

### 5.4 Other package-level observations
- `engines.node >=20` (PKG:7-9) matches NEW:472 (Node 20+).
- `"type": "module"` (PKG:6) with `module: NodeNext` (TS:4-5) requires `.js` import suffixes. `src/workers/queue-worker.ts:8` imports `../db/client.js`, which is consistent.
- `tsconfig.include` is `src/**/*` only (TS:20). Migrations, scripts and any future `wfdj-*` helpers outside `src` are not type-checked.

---

## 6. Gaps, contradictions, unverified claims

### 6.1 Contradictions inside NEW, or between NEW and OLD/HO/ENV/RM/code

1. **Tempo ratio sets.** NEW:392 allows r in {1.0, 2.0, 0.5, 1.5, 0.75}. NEW:187 (`genre_bridges.tempo_ratio`) and OLD:306 specify bridges {1:1, 2:1, 3:2, 4:3}. The 4:3 bridge is not allowed by NEW:392.
2. **Pre-filter not in SQL.** NEW:312 says pre-filter restricts `library_assets` to `is_active`, Camelot-compatible keys, and `commercial_track='commercial_clear'` when gear=2. The SQL at NEW:316-339 queries `embedding_registry` with only `entity_type` and never joins `library_assets`, so none of the three filters applies.
3. **Jev threshold.** NEW:348 uses 0.55 for keep and 0.35 for answerability. ENV:116 and `docs/jev-decisions.md:217` use `JEV_MIN_RELEVANCE=0.35`.
4. **Ack budget.** NEW:523 says under 1,500 ms. NEW:567 (P2) and NEW:478 say under 3 s. HO:42 says 3 s.
5. **Jev gate during outage.** HO:121 (B13) says fail-closed for make and start. NEW:350 fail-closes automated triggers but allows human `/music start` if the lock is clear.
6. **Jev tool gate.** NEW:351 and NEW:402 call it mandatory and enforced in the proxy. ENV:119 makes it a boolean (`JEV_TOOL_GATE=true`) that can be switched off.
7. **Bass and sub cutoffs.** Bass defined as <150 Hz (NEW:394), mono sub at 120 Hz (NEW:420, 449), 110 Hz HPF on Mid_Bass (NEW:415), 100 Hz HPF on vocals (NEW:417), 180 Hz crossover HPF at 24 dB/oct (NEW:394), and E2 82.4 Hz (NEW:395). One definition is needed.
8. **Workflow B length vs Scale.** NEW:437 describes a ~2m45s Gear 2 double-down as current behavior (Workflow B). NEW:599 lists "full 3-minute multi-section Gear 2 arrangement studio" as S3-S5 scale.
9. **Lessons engine listed twice.** NEW:534 and §8 place weekly synthesis in MVP. NEW:600 lists "weekly Claude lesson synthesis" under S6-S8.
10. **Genre engine listed twice.** NEW:382-395 (MVP M4a) and NEW:597 (S1) both describe genre and theory engine work.
11. **Storage.** NEW:367 requires Shared Drive or R2. ENV:34-37, RM:50, RM:106, RM:112 and HO assume a service account on consumer Drive. The quota reason is cited only to Google's docs in NEW:367.
12. **Stock retry.** NEW:508 says "never failing silently". OK. But NEW:507 treats `23505` as "Studio already ON" while NEW:508 writes ERROR on stockout. No conflict, but both paths need a Slack message. Flag for the spec writer.
13. **`commercial_track` default.** NEW:191 (songs) and NEW:199 (generations) default `'unknown'`. HO:116 (B8) says this is a blocker. NEW does not fix it.
14. **Migration ceiling.** NEW:150 says 0001-0012 are "single source of truth". NEW:176 defines roles as `0013 / Ops Runbook`. HO:99 says 0013 may land without moving the ceiling. Mixed wording.
15. **Phase 0 buffer feasibility.** NEW:613 requires 5 live_on_tiktok sounds and 30+ clips in Month 0-1, while NEW:22 says ingest takes 2-7 business days and NEW:613 also requires the full MVP M0-M7. Schedule conflict.
16. **Grayson accept promotes.** NEW:102-103 lets collaborator accept promote to in_library. HO:124-126 and OLD:332 say the curator's verdict gates publish. The rule is consistent for library but should be checked against "curator grades only for publish" (OLD:332).
17. **Rejected state.** NEW:104 says Bryson reject sets `rejected`. NEW:105 says Grayson reject sets `pending_curator`. NEW does not say whether `rejected` is final if Grayson later accepts.
18. **Pod runtime model.** OLD:258 said the worker reaches pod :8000 only when ON. NEW:585 says ttt-ci only probes and the pod-worker runs dsh locally against 127.0.0.1. The ACL (NEW:129-131) still grants control to studio :8000, which is now only a health probe. Confirm intent.
19. **Owners' studio SSH.** NEW:133-136 grants owners tcp:22 to the pod. ENV:52-53 lists only crew denial and control to studio :8000. Not contradictory, but undocumented in ENV.
20. **ACL and Grayson's Claude/Codex remote.** NEW:123-125 grants crew tcp:22 to control. HO:33 says no studio SSH. Consistent. Note the crew control SSH is needed for Claude/Codex remotes (OLD:58).
21. **Doc says ADR embedded; NEW is silent on ADR-IDs.** NEW:5-7 says ADR locks are embedded. Not verified here.
22. **Stage A and B timeouts.** NEW:510-511: Stage A <=180 s, Stage B <=300 s post-container. Env has only 300 s (ENV:70). Total worst case 480 s, not stated.
23. **Idle warning semantics.** ENV:68 uses 5 min as "warn" minutes, but NEW:514 posts warning at 15 min since last activity (20 min idle). Equivalent but not expressed the same way.
24. **Ops agents vs Codex ownership.** NEW:74 lists Claude and Codex together as ops agents and says "never primary DAW music-maker". HO:37-43 assigns Codex the music pod and make I/O. NEW does not assign work between them.
25. **Actor fallback.** `src/config.ts:32-36` maps unknown Slack users to `system`. NEW:85-96 says `system` is telemetry only and feedback must be curator or collaborator. The fallback is unspecified in NEW.
26. **Pending vs queued.** `src/workers/queue-worker.ts:5` documents polling `status=pending`. NEW:247 and NEW:244-245 use `queued` and a closed job_type list. Code and DDL differ.
27. **Job type names.** `src/workers/queue-worker.ts:10` defines `JobType = 'ingest' | 'generate' | 'stats_pull' | 'export'`. NEW:244-245 CHECK list is `sc_poll, deconstruct_track, embed_entity, music_make, video_prep, ocr_stats, export_dataset`. No names overlap between the two sets. Code must change before use.
28. **Slack env in config.ts.** `src/config.ts:8-17` makes all Slack secrets optional, so a missing token silently runs stub mode (RM:89). NEW:508 and OLD:246 say never silent or never failing silently. Flag.
29. **Bot HTTP port.** `src/slack/bot.ts:97-98` calls `app.start(PORT ?? 3000)`. OLD:210 and NEW:109 require outbound-only Socket Mode with the inbound firewall closed (NEW:109 ufw default deny). An HTTP listener on 3000 conflicts unless Bolt runs only on `tailscale0`. Verify.
30. **Bot TODO.** `src/slack/bot.ts:92` is a TODO for the rubric modal. P2 (NEW:567) is not implemented.
31. **Trend radar.** OLD:285 said stub early. NEW does not stub it (S11 only, NEW:601).

### 6.2 Unverified claims (external facts or numbers with no source in the repo)
- Indie distributors need 2-7 business days to ingest and fingerprint, and have no public upload API (NEW:22). Unsourced; FUGA link is OLD's cite and does not say this.
- TikTok Display API v2 omits `saves` and sound-wide UGC counts (NEW:461). Unsourced by the cited page in this audit.
- Google 0 GB consumer SA quota (NEW:367, 638). Linked doc is about Shared Drives, not the quota statement itself.
- BS-RoFormer checkpoint is MIT (NEW:374). Model weights' license not verified.
- allin1 MIT (NEW:376), HTDemucs MIT (NEW:375), BTC MIT (NEW:378 via OLD:314). Not verified here.
- Matchering is GPLv3 (NEW:440). Surge XT is GPLv3 but "100% commercial-clear audio output" (NEW:408). The PRD's "commercial-clear" term is never defined. GPL tools in a commercial release chain need legal review under T9 and T10.
- Club loudness target -8.8 LUFS for TikTok, Reels and CDJs (NEW:442). No source in repo or OLD.
- TikTok safe zone y=280..1350 (NEW:457). No source.
- 15-25 s deconstruction per song on RTX PRO 6000 (NEW:368). Benchmark not given.
- 10x-30x offline render speed (NEW:400). Not given.
- Surge XT "2,500+" factory presets (NEW:407). Not verified.
- Pop trigger at 2.5x median and 1,000 views (NEW:540); 10% monthly decay (NEW:535); 5-sound buffer (NEW:26); 15-post floor (NEW:538); 3 retries with 0/15/45 s backoff (NEW:508). These are new numbers without source. OLD:380 said thresholds are planning estimates; NEW dropped that caveat.
- RunPod Secure at $2.69/hr (NEW:285, OLD:134). Not checked against RunPod pricing.
- Fish56Octagon timeline (OLD:26, NEW:30). Not verified.
- Chartmetric claim that streams per TikTok post have fallen (OLD:404; NEW:464 cites Chartmetric only for S6).
- The Pudding base rates (OLD:420, NEW:541). Not verified.
- APA earworm research (OLD:308, NEW:597). Not verified.
- Insomniac Discovery Project dates and EDC booking lead times (NEW:607; OLD:368). Not verified.
- NEW:22 and NEW:461 are presented as fact, not as estimates.
- The "5-sound" and "solo window" are operational laws (NEW:24-26), stated as rules. Their enforcement path (`official_sounds.status`) exists in DDL (NEW:207, migration 0005) but the 2-7 day gate is not modeled.
- The "15-25 posts/week" honest constraint is dropped; the brain's proof rate is not restated (see 2.3).

### 6.3 Gaps (missing decisions or specs)
- No owner for the Gear 2 pop-sprint decision beyond "curator manual" until 15 posts (NEW:538).
- No acceptance test for Qwen throughput (OLD:135 dropped).
- No spec for `wfdj-watchdog` cadence values in env (see 4.2).
- No spec for R2 bucket layout, access keys or lifecycle beyond `r2://wfdj-media/masters/{song_id}.wav` (NEW:367).
- No spec for the Shared Drive ID or folder layout.
- No definition of "commercial-clear" for generated assets, mixes or stems.
- No spec for TikTok Display API auth or token storage.
- No spec for 1Password item names beyond vault `WorldFamousDJ` (RM:51; NEW:142).
- No spec for how `wfdj-pod-worker` boots `dsh` and its health check (NEW:585), beyond "reaper_ready_at".
- No spec for Vision OCR schema, model version or error handling (NEW:463).
- No DDL for `clip_elements` in NEW (exists in 0005, but NEW:207 depends on it).
- No mapping of NEW rubric fields to migration 0004 `feedback_events` (the 10 fields in NEW:202-203 match the DDL shape, not verified against the file).
- No stated owner or path for `docs/agent-manual/` playbooks in `playbooks` table (NEW:236).
- No explicit handling for TikTok's "Official Sound" binding in TikTok UI besides the Slack note (NEW:625).
- Rubric is "10-field" in NEW (NEW:202, 567) but OLD listed 7 items (OLD:275). Confirm.
- Accept-without-hydration path: NEW:366 prompts for WAV only when `intended_use IN ('cover_inspire','mix_fuel')`. Behavior for `learn` and `skip_create` not stated.

### 6.4 Repo hygiene and config
- `.gitignore:2-4` ignores `.env` and `.env.*.local` only. `.env.production`, `.env.staging` and similar would be committed.
- `.gitignore` has no pattern for service-account or credential JSON (`gdrive-sa.json`, `*-sa.json`, `*credentials*.json`). CP3 keeps the SA at `/etc/wfdj/gdrive-sa.json` (NEW:476), outside the repo, but a copy into the repo would not be ignored.
- `.gitignore` does not ignore `.claude/`. The directory exists at the repo root (`.claude/worktrees/`). Its `settings.local.json`, if created, would be committed.
- `wfdj-claude-handoff.zip` (141 KB) sits in the repo root untracked and un-ignored. It duplicates OLD PRD and other docs.
- No commits exist. The first commit would include `package-lock.json` (76,928 bytes, lockfileVersion 3) and the zip unless excluded.
- `.env.example` lists about 70 variables with some active values that are placeholders (`USER:PASSWORD@HOST`) and some with real-looking defaults (`SOUNDCLOUD_REDIRECT_URI=https://localhost/...`, `WORKER_ID=ttt-ci-1`, `TZ=America/Chicago`, `RUNPOD_CLOUD=SECURE`). Acceptable, but record which are placeholders.
- `README.md:121-123` says "Personal Neon + GitHub" as settled. T8 (GitHub org) and T9 (Helium vs personal) are open (NEW:662-665). Remove or mark as pending.
- `README.md:50` asks for a Drive folder and service account. Conflicts with NEW:367 (Shared Drive or R2).
- `README.md:96-100` MVP loop omits hydration and stems. NEW:41-47 adds them. README is stale.
- `README.md:89` says bot runs in stub mode without SLACK_*. This is a silent failure mode. NEW:508 says never failing silently.
- `package.json:16` `db:migrate` is Windows-only. CP7 uses `./migrations/apply.sh` on Linux (NEW:558). No npm script for apply.sh.
- `package.json` has no `start` script. CP4 systemd units need `node dist/...` or an equivalent.
- `src/config.ts:6-23` validates only 16 variables. ENV has about 70 (active and commented). RunPod, Jev, Gateway, SoundCloud, embedding and cache vars are never parsed or validated at boot. Missing or misnamed values fail at runtime.
- `src/config.ts:27` parses `process.env` after `loadEnv()` (`config.ts:4`), so a repo `.env` is read in prod. OLD:219 (CP3) says the bot starts without repo `.env`.
- `src/config.ts:18-21` default `LOCAL_MEDIA_ROOT` to `./media` and `WORKER_ID` to `local-dev`. Prod must override or the worker claims as `local-dev`.
- `src/config.ts:32-36` maps unknown Slack users to `system`. See 6.1-25.
- `src/workers/queue-worker.ts:110`: `WORKER_ONCE=1` is undocumented in ENV and RM.
- `src/slack/bot.ts:97` `PORT` is undocumented in ENV.

---

## 7. Five-line summary (for the caller)

1. Repo still holds the OLD PRD (468 lines); NEW (666 lines, Dec 1) lives only in Downloads and has no git presence; HANDOFF, README and the zip all point to OLD.
2. NEW changes storage to Shared Drive or R2 (NEW:367, 638, 650), contradicting ENV:34-37, README:50 and HANDOFF, and it adds no R2 or Shared Drive env vars; Jev threshold (0.55 in NEW:348 vs 0.35 in ENV:116), tempo-ratio sets (NEW:392 vs NEW:187 and OLD:306), Slack ack (<1.5 s vs <3 s), and Jev outage policy (NEW:350 vs HO:121) all conflict.
3. Env drift: NEON_AI_GATEWAY_KEY vs _TOKEN, GOOGLE_GENAI_API_KEY vs GEMINI_API_KEY, SOUNDCLOUD_POLL 180 s vs 5 min, WORKER_POLL 5 s vs 2 s, cache TTLs 7d/2d vs 72 h; about 15 PRD services have no env var; about 14 env vars have no PRD coverage.
4. NEW drops or changes OLD decisions (Scoreboard table, Burnout and three other risks, signature and genre-lane open decisions, 15-25 posts/week constraint, >=100 tok/s target, "Music Qwen NOT via Gateway", planning-estimate caveat) and pulls Scale work (stems, allin1, theory engine, lessons loop) into MVP.
5. package.json has no Google, R2, RunPod, SoundCloud or Jev clients and no Python manifest; no entrypoints exist for wfdj-watchdog, wfdj-pod-worker or video-prep, and no production start script; `.gitignore` misses `.env.*` variants, credential JSON and `.claude/`; no commits exist yet.
