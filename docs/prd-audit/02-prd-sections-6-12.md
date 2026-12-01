# PRD Ingestion Audit 02: Sections 6-12 (World Famous DJ "Studio to Main Stage" PRD)

**Source:** `C:\Users\Owner\Downloads\main_stage_prd.md`
**Read in full:** lines 357-666 (sections 6-12).
**Skimmed for cross-references only:** lines 1-356 (sections 1-5 and the header).
**Method:** line numbers refer to the source file. "Cited" means an inline link is given in the PRD. "Uncited" means no source is given. Nothing outside the file was verified against live external sources in this audit; section 6 lists what needs checking.

---

## 1. Section-by-section summary

### 6. Music production, mastering and video engineering (lines 357-465)

**6.1 Discovery to lossless hydration (lines 361-368).**
- `wfdj-worker` polls the SoundCloud `WFDJ Review` playlist every 5 minutes (or on `/review add <url>`). It inserts `songs` with `progression_status='in_review'` and `hydration_status='metadata_only'` and posts a 10-field rubric card to `#wfdj-grades` (365).
- On Accept with `intended_use IN ('cover_inspire','mix_fuel')`, the thread asks for a lossless WAV/AIFF/FLAC drop from Beatport, Bandcamp or DJ Pool (366).
- The file goes to Google Workspace Shared Drive (`supportsAllDrives=true`) or Cloudflare R2 (`r2://wfdj-media/masters/{song_id}.wav`). `hydration_status` becomes `awaiting_deconstruct`, and a `jobs` row is inserted with `queue_name='pod'`, `job_type='deconstruct_track'`, `auto_boot_gpu=false` (367).
- Claimed batch behavior: deconstruction is drained first on the next pod boot, about 15-25 s per song on RTX PRO 6000, and "uploading 10 WAVs costs $0.00" (368).
- SoundCloud `download_url` is returned only when `downloadable: true`, which the PRD says is set on "<10%" of commercial tracks (363). Unofficial ripping is rejected per `ADR.md` (363), which is not in this file.

**6.2 GPU deconstruction (lines 370-380).** Canonical rate 44.1 kHz / 24-bit (372). Ordered steps:
1. `python-audio-separator` with `model_bs_roformer_ep_317_sdr_12.9755.ckpt` writes `vocals_roformer.wav` and `instrumental_roformer.wav` (374).
2. HTDemucs v4 `htdemucs_ft` writes `drums_htdemucs.wav`, `bass_htdemucs.wav`, `other_htdemucs.wav` (375).
3. KAIST `allin1` on the original master stores `bpm`, `beats[]`, `downbeats[]`, `segments[]` (intro/verse/chorus/drop/break/outro) into `song_analysis` (376).
4. BTC chords on `other_htdemucs.wav` plus `music21` key correlation lock `musical_key` and `camelot_code` (378). Whisper large-v3-turbo plus WhisperX "forced phoneme alignment" on the vocal stem gives per-word ms timestamps (379).
5. Human `song_highlights` are snapped to the nearest `allin1` downbeat, sliced into stem clips, embedded via `gemini-embedding-2` (1536d audio + text), and "marked ready in `library_assets`" (380).

**6.3 Deterministic hard-rules engine `wfdj-theory-check` (lines 382-395).** Runs before `dsh` may write MIDI or place stems. "Jev and Qwen never override Hard Rules" (384).
- Camelot compatibility (386-391): exact match; fifth/fourth step `((N1-N2) mod 12) in {1,11}` with same mode; relative major/minor; "Energy Boost Modulation" `(N2-N1) mod 12 in {1,2}` with pitch transpose "if Δsemitones <= ±2". Pitch-shift guardrail: `élastique 3.3 Pro` formant-preserved transposition clamped to |Δ| <= 3, soft default <= 2 (391).
- Tempo (392): ratio r in {1.0, 2.0, 0.5, 1.5, 0.75}; `|(Bt/(r·Bs)) - 1| <= 0.12`.
- Phrase boundary (393): transitions, drop entries and vocal hook entrances land on 4/8/16/32-bar boundaries anchored to `allin1_downbeats`.
- Single bass / single lead vocal (394): over any window > 2 bars, at most one un-muted bass track (`<150 Hz` energy) and one lead vocal. During a 1-2 bar crossover the outgoing bass uses a 24 dB/oct HPF at >= 180 Hz.
- MIDI filter (395): out-of-key tones and sub-bass intervals narrower than a perfect fifth below E2 (82.4 Hz) are rejected with JSON feedback to `dsh`.

**6.4 Headless REAPER, sound palette and genre templates (lines 397-420).**
- Runtime (400): REAPER x86_64 commercial license `T10` at `/opt/REAPER/reaper`; `Xvfb :99 -screen 0 1280x720x24`; Dummy/Null audio at 44100 Hz, block 1024; offline `RENDER_SETTINGS` at "10x-30x real-time" (uncited).
- `wfdj-reaper-proxy` (401-405) is the only path for `dsh-reaper-mcp` and `cli-anything-reaper`. Three controls: (1) path jail via `realpath()` to `/studio/{projects,renders,templates,samples,references,manuals}` or `/tmp/wfdj-staging`; (2) `Undo_BeginBlock`/`Undo_EndBlock` wrapping of mutating commands; (3) Jev gate on `track.delete`, `render.overwrite`, `lua.execute`, `project.clear`, logged to `decision_log`.
- Instrument stack (407-410): Surge XT (2,500+ factory patches indexed as `library_assets.asset_kind='surge_preset'`; CLI example `fx load-preset --plugin "Surge XT"`); `sfizz` for `.sfz` instruments under `/studio/samples/sfz/`; ReaSamplOmatic5000 plus a royalty-free sample vault (`kicks/`, `claps/`, `top_loops/`, `808s/`, `risers/`, `downlifters/`, `impacts/`, `snare_builds/`, `white_noise_sweeps/`).
- Five pre-wired `.rpp` templates (413): `TechHouse_126`, `FestivalEDM_128`, `CountryEDM_130`, `MelodicBass_140`, `OpenFormat_Mashup`. Bus layout (414-420):
  - `DRUMS_BUS` (Kick sends sidechain trigger on channels 3/4; clap, hats, fills).
  - `BASS_BUS` (Sub_Bass Surge XT <120 Hz mono; Mid_Bass Surge XT with ReaEQ HPF 110 Hz; ReaComp 4:1, 2/90 ms, -4.5 dB duck).
  - `SYNTH_INST_BUS` (Chords_Pad, Lead_Hook, Acoustic_SFZ; ReaComp -3.0 dB duck; ReaEQ -2.0 dB dip at 2.5 kHz keyed by `VOX_BUS`).
  - `VOX_BUS` (Lead_Vocal_Stem with élastique "3.3.3 Pro Preserve Formants (Most)"; HPF 100 Hz; ReaComp 3:1; de-esser at 6.5 kHz; Vocal_Chop_Owned).
  - `FX_TRANSITION_BUS` (Riser_Sweep, Impact_Downlifter).
  - Sends A/B/C (plate, big drop reverb, ping-pong delay); every bus carries `WFDJ_Transition_Washout.jsfx` (one-knob macro, 20 Hz to 450 Hz HPF sweep plus reverb swell).
  - `MASTER`: JS Bass Manager/Mono Maker (<120 Hz to mono), ReaEQ 20 Hz subsonic cut, ReaComp 1.5:1, 30 ms attack, max 1.5 dB GR; output calibrated to "-6.0 dBFS peak headroom for Matchering" (420).

**6.5 How `/music make` builds a track (lines 422-436).**
- Workflow A, Gear 1 viral mashup, about 30 s (424-431). Steps: (1) `wfdj-pod-worker` claims `music_make`; `retrieve()` plus `jev.rerank` pulls a hydrated vocal, a `live_on_tiktok` owned element, and riser/impact assets. (2) `dsh` loads `SKILL.md`, `00-safety.md`, `09-wfdj-workflows.md`, then `wfdj-reaper --json project open --template CountryEDM_130.rpp`. (3) Arrangement at 130 BPM, 16 bars about 29.5 s: bars 1-8 vocal tease with washout 0.2 to 0.85 across bars 7-8; bars 9-10 mute borrowed stems to <= -60 dBFS and play the owned hook solo for 3.69 s; bars 11-16 full drop. (4) Render premaster to `/studio/renders/{gen_id}_premaster.wav` (44.1 kHz, 24-bit).
- Workflow B, Gear 2 original sprint (433-436). Triggered by `pop_triggered` or `/music make --gear 2 --owned <id>`. `wfdj-theory-check` requires `commercial_clear` on 100% of assets. Arrangement: Intro 8 / Verse 16 / Build 8 / Drop1 16 / Break 8 / Build2 8 / Drop2 16 / Outro 8 = 88 bars, "about 2m45s". Exports stereo masters and separated stems for "Bryson's human studio finishing night".

**6.6 Mastering and deterministic QA (lines 438-451).**
- Matchering 2.0 (`matchering-cli`, GPLv3) matches premaster to `/studio/references/tech_house_ref.wav` (440).
- Club target `{gen_id}_club_social.wav`: "two-pass loudness limiting" to -8.8 LUFS integrated (tolerance [-9.5, -8.2]) and -1.0 dBTP (442). Streaming `{gen_id}_streaming.wav`: two-pass normalization to -14.0 LUFS integrated, -1.0 dBTP, citing Spotify (443).
- `wfdj-audio-qa` (444-450) fails the render on: silence < -50 dBFS longer than 1.5 s between first and last transient; true peak > -0.5 dBTP or > 3 consecutive 0.0 dBFS samples; integrated loudness outside [-10.5, -7.5] LUFS; left/right low-passed (4th-order Butterworth, 120 Hz) Pearson r < +0.20 required; owned-solo check (when `owned_element_id` set) requires borrowed stems muted for >= 3.0 s in `.rpp` telemetry.
- Auto-recovery (451): one `session undo` / gain or arrangement fix and re-render, then `ops_incidents` row and `#wfdj-ops` alert on a second failure.

**6.7 Video muxing and stats (lines 453-464).**
- `wfdj-video-prep` runs on `ttt-ci` CPU via ffmpeg (455-459): pulls club WAV, raw vertical camera clip from `WorldFamousDJ/media/camera_broll/`, WhisperX/hook caption text; scales/crops to 1080x1920 at 30/60 fps; aligns peak action to the drop bar; burns outlined text in safe zone y=280..1350; `libx264 -crf 18 -pix_fmt yuv420p`, `aac -b:a 320k`.
- Official Sound gate (458): if `official_sounds.status='submitted_to_distro'`, stamp red "HOLD - OFFICIAL SOUND NOT LIVE YET" on the Slack card. Posts `.mp4`, `.wav`, Official Sound link and caption to `#wfdj-gen` (459).
- Stats (460-464): nightly TikTok Display API v2 cron on `ttt-ci` pulls view/like/comment/share counts (claims Display API omits `saves`). `#wfdj-stats` Vision OCR via multimodal Gemini with structured JSON writes `post_stat_snapshots` (`capture_method='slack_vision_ocr'`), recalculates `post_scores`, and replies with an efficiency delta. Scale (`S6`): Chartmetric/Soundcharts sync.

### 7. Control plane, queue and GPU billing guards (lines 468-523)

**7.1 Host and resource isolation (470-478).** Hostinger `srv2077148`, 4 vCPU, about 15 GB RAM, Tailscale `ttt-ci`, tag `tag:wfdj-control`. Installed: Node 20+, git, psql, ffmpeg, curl, jq, tmux, 1Password CLI, Claude Code and Codex CLIs; no Redis, Postgres or Docker. Users `wfdj` (nologin), `bryson`, `grayson`. Groups `wfdj`, `wfdj-deploy`, `wfdj-media`. Paths `/opt/wfdj/app`, `/etc/wfdj/env` (0640 root:wfdj), `/etc/wfdj/gdrive-sa.json`, `/var/lib/wfdj/media`, `/var/cache/wfdj/{slack-files,exports,http,video}` (72 h TTL), `/var/log/wfdj`. `wfdj.slice`: `CPUWeight=400`, `MemoryLow=3G`, `MemoryMax=6G` for bot, worker and watchdog. User slices `user-bryson` and `user-grayson`: `MemoryHigh=7G` combined. The PRD says an agent `tsc` build "can never OOM-kill `wfdj-watchdog`" (477-478).

**7.2 Postgres lease queue (480-503).** SQL claim (485-500) with `FOR UPDATE SKIP LOCKED`, ordered by `priority ASC, created_at ASC`. `wfdj-worker` polls `control` every 2 s; `wfdj-pod-worker` polls `pod` every 2 s while GPU is ON. Heartbeat every 30 s; `WORKER_LEASE_TTL_SEC=900`. Watchdog sweeps every 60 s: `status IN ('claimed','running') AND lease_expires_at < now()` returns to `queued` if `attempts < max_attempts`, else `dead_letter` with alert (503).

**7.3 RunPod GPU lifecycle and billing guards (lines 505-519).**
- B1 (507): `INSERT INTO gpu_sessions` in a transaction; partial unique index `uniq_single_active_gpu_session` on statuses `STARTING`, `ON`, `DRAINING`. Second caller gets `23505` and "Studio is already starting/ON".
- S1 (508): if RunPod reports RTX PRO 6000 stockout, `runpod_client` retries 3 times at 0 s, 15 s, 45 s, then sets `gpu_sessions.status='ERROR'` and updates the card. Network volume `wfdj-qwen-weights` is single-AZ.
- B3 (509-511): Stage A <= 180 s to RUNNING and Tailscale join as `wfdj-music`. Stage B <= 300 s post-container-up: `ttt-ci` polls `http://wfdj-music:8000/v1/models` for 200 (`vllm_ready_at`) and waits for `wfdj-pod-worker` to write `reaper_ready_at`. Timeout terminates with `stop_reason='health_timeout'`.
- B4 (512-514): watchdog ticks every 30 s; idle countdown is paused while a pod-queue job has a live lease. With 0 active jobs: at 15 min since `GREATEST(last_activity_at, idle_snooze_until)` post a warning with `Extend +20m` button; at 20 min terminate (`idle_20m`).
- T11 (515-517): 4-hour hard cap (`hard_cap_4h`). Between 01:45 and 02:00 America/Chicago, new `/music make` and `/music start` are rejected; at 02:00:00 America/Chicago, force terminate (`force_0200_cst`).
- B2 (518-519): every 60 s, watchdog diffs RunPod pods tagged `wfdj-studio` against `gpu_sessions` in `STARTING`, `ON`, `DRAINING`. Unmatched pods are terminated and logged `ORPHAN_KILLED`.

**7.4 Slack contract (521-523).** Each slash command acks within "< 1,500 ms" (note 478 and 567 say <3 s), posts a Block Kit card via `chat.postMessage` (IDs on `jobs`), then mutates via `chat.update` to avoid the `response_url` 30-minute / 5-use expiry (cited Slack docs).

### 8. Learning loop, scoreboard and statistical guards (lines 527-541)

- Logging (531): Slack grades to `feedback_events`; RAG/Jev/DAW plans to `decision_log` and `provenance_events`; partner actions to `collab_events`.
- Loop closure (532): Slack verdicts and 72 h `post_scores` populate `decision_outcomes` and `lesson_applications`.
- Nightly rollup at 03:00 America/Chicago on `ttt-ci` (533): pulls Display API stats, computes `save_share_per_view`, updates genre-card sample counts (empirical stats override drafts at >= 50 analyzed library songs), writes `cost_daily` (RunPod minutes plus Gateway and Gemini spend).
- Weekly brain synthesis, Sunday 18:00 CT in `#wfdj-brain` (534): Claude/Codex propose <= 5 lessons with Approve/Reject buttons; approved lessons go into `embedding_registry`.
- Monthly hygiene, 1st of month (535): flags `learning_contradictions`, applies 10% monthly confidence decay to unconfirmed lessons, schedules challenge tests in the 15-20% exploration budget.
- Guards: cold-start floor `posts_count >= 15` (538); `approved` to `proven` only with N >= 8 non-exploration posts per variant, positive lift, across >= 2 calendar weeks (539); Pop Sprint: within 72 h, `save_share_per_view` >= 2.5x rolling median with `views >= 1,000` and/or accelerating fan-video velocity, triggering a 7-14 day Gear 2 sprint (540); 60-post kill/pivot rule at 5.0x median (541).

### 9. Component backlogs and phased gates (lines 545-601)

- Gate rule (547): `Phase -1 -> Phase 0.5 -> Phase 0 -> Phases 1-8`; never advance until exit criteria pass.
- CP1-CP10 control-plane bootstrap, "Claude Owned" (549-561). Covers host wipe, users and cgroups, 1Password injection, systemd trio, 72 h TTL cron, Shared Drive/R2 verification, deploy runbook, `#wfdj-ops` alerts, secret rotation drill, logrotate and 30-day render prune.
- P1-P10 progression pipeline, "Claude + Codex" (563-574). Schema through migration `0012`; `/review add` modal; Accept goes to library with zero GPU; `/review status`; SoundCloud OAuth poller; playlist write-back; hybrid HNSW+BM25 retrieval with Jev rerank; WAV hydration and pod deconstruct; reject hygiene.
- R1-R7 RunPod studio automation, "Claude Control + Codex Pod" (576-585). Lock and reconciler; pod image `wfdj-pro6000-qwen-dsh`; network volume; `gpu_sessions` lease linkage; Slack `/music` commands; idle, cap and drain; `QWEN_BASE_URL_*` split.
- A1-A2, A3-A4, A5-A7, A8-A9, M5-M7 (588-595). Headless REAPER and proxy; manual chapters `00-09` into `playbooks`; genre RPPs with Surge XT and sfizz; Matchering and `wfdj-audio-qa`, including "Golden Paths #1-#4" (undefined); M5-M7 Official Sound gate, video prep, OCR stats and Work Ledger.
- S1-S11 post-MVP roadmap (597-601): 50-song genre cards and FFT clash resolver; RMVPE and Essentia `research_only`; hook slicer, brand signature, Pop detector; 3-minute Gear 2 arrangement; `/release prep`, IG Reels, YouTube Shorts, Mixcloud, Chartmetric/Soundcharts; ANN fingerprint, crowd judge page, chart radar.

### 10. 12-month stage plan and operating rhythm (lines 605-626)

- Goal (607): Texas festival slot or sold-out 300-500 cap DFW headline by December 2027; EDC 2027 "effectively out of reach"; Insomniac Discovery Project as door; EDC 2028 stretch.
- Must play live (609): 30-minute filmed live controller set starts Month 1.
- Phases (611-617): 0 Foundation (0-1 mo): ship M0-M7 MVP, lock T1-T11, distributor accounts, 5-sound `live_on_tiktok` buffer, 30-min filmed set; proof: 30+ clips posted. 1 Attention (1-4): 2-3 clips/day, owned element every 2-3 weeks, one sound with 1,000+ fan videos. 2 Proof (3-7): 3-6 released originals, DFW shows toward 200-500 cap, 10,000+ fan videos on one sound. 3 Leverage (6-10): Discovery Project, Texas bookers, hard tickets in 2+ markets. 4 Main Stage (9-12): festival undercard or DFW headline contract.
- Daily rhythm (619-626): ~45 min human time across morning, midday and evening 15-min blocks; weekly two studio nights, Saturday live play-out, Sunday `/checkin` and lesson approvals.

### 11. Risks and mitigations (lines 630-641)

Eight risks, each with a mitigation: account strikes from Gear 1 mashups (H); clip viral before Official Sound indexed (H); headless DAW silence or mud (H); SoundCloud blocks master download (H); Google SA 0 GB quota (H); RunPod orphan billing or AZ stockout (H); `dsh` bypassing wrapper via direct MCP (H); brain learning from small-sample luck (H). All rated H.

### 12. MVP acceptance checklist and Bryson locks (lines 645-666)

- Engineering exit groups (647-654): Control plane CP1-CP10; database and roles M1 (migrations `0001`-`0012`, roles, append-only triggers); media CP6; progression and hydration P1-P10, M2b; studio loop R1-R7, M4a-M4c; packaging and stats M5-M7; billing safety (20 min idle, 60 s reconciler, 4 h cap, 01:45-02:00 CT drain, all verified in `#wfdj-ops`).
- Bryson operational locks T1-T10 (656-666): T1 artist handles; T2 Tailscale emails; T3 tailnet FQDN; T4 Slack IDs; T5 SoundCloud playlist ID; T6 OAuth callback; T7 Neon region plus AI Gateway; T8 GitHub ownership; T9 commercial release entity; T10 REAPER Linux license. **T11 is referenced but not defined** (see section 5).

---

## 2. Every named component, tool, model, service and vendor

Format: name, where it appears (line), role in the PRD. "Unverified" means no citation and no independent check was done here (see section 6).

### 2a. Internal services, daemons, scripts

| Name | Lines | Role |
| :--- | :--- | :--- |
| `wfdj-worker` | 365, 503, 507, 570 | ttt-ci control worker; polls `control` queue every 2 s; SoundCloud poll; embeds text (305). |
| `wfdj-bot` | 367, 373 (implied), 472 | Slack Socket Mode bot; streams WAV uploads to Drive or R2; slash commands. |
| `wfdj-watchdog` | 478, 503, 513, 519 | Lease sweeper (60 s), idle watchdog (30 s), orphan reconciler (60 s). |
| `wfdj-pod-worker` | 368, 503, 507, 527, 578-585 | Pod-side worker; claims `pod` queue jobs; writes `reaper_ready_at`; runs `dsh` against `127.0.0.1:8000/v1`. |
| `wfdj-theory-check` | 384, 386-395, 435, 652 | Music21-based hard-rules validator before MIDI and stem placement. Host (pod or ttt-ci) unspecified. |
| `wfdj-reaper-proxy` | 402-405, 590, 640 | Path-jail, undo-wrapper and Jev-gate in front of REAPER MCP and CLI. |
| `wfdj-reaper` (CLI) | 404, 408, 426, 428 | REAPER command surface: `project open`, `project describe`, `midi write`, `fx load-preset`, `session undo`, `render`. |
| `wfdj-audio-qa` | 444-451, 590, 593, 652 | Python DSP QA gate on club master. |
| `wfdj-video-prep` | 455-459, 594, 653 | ffmpeg 9:16 muxer on ttt-ci. |
| `dsh-reaper-mcp` | 402, 640 | MCP server for REAPER. Name only. |
| `cli-anything-reaper` | 402, 640 | CLI wrapper for REAPER. Name only. |
| `WFDJ_Transition_Washout.jsfx` | 419, 428 | Custom 1-knob JSFX macro. No spec. |
| JS Bass Manager / Mono Maker | 420 | JSFX; <120 Hz to mono. No spec. |
| Lua bridge / heartbeat | 510, 592 | REAPER Lua bridge heartbeat, source of `reaper_ready_at`. No spec. |
| `wfdj-stats` Vision OCR | 463, 593 | Gemini multimodal OCR of TikTok Studio and Official Sound screenshots. |
| `wfdj-brain` loop | 534, 592 | Weekly and monthly synthesis (Claude/Codex). |
| `./migrations/apply.sh` / `apply.ps1` | 150, 558, 649 | Migration runner. |
| `src/rag/retrieve.ts` | 310 | Retrieval function. Only file path cited. |
| `ops_incidents` alerts | 144, 451, 559, 639 | Pod error path to `#wfdj-ops`. |

### 2b. Agents and LLMs

| Name | Lines | Role |
| :--- | :--- | :--- |
| Qwen3.8-27B (FP8 + MTP) | 359, 507, 580, 75, 145 | Music studio agent on RunPod, served by vLLM. Model existence and flags unverified. |
| vLLM | 580, 511, 575 | Serves Qwen on `:8000` with `--max-model-len 262144`, `--reasoning-parser qwen3`, `--tool-call-parser qwen3_coder`. |
| `dsh` ("DeepSeek Harness") | 75, 359, 426, 580 | Agent harness with skills and tools (`SKILL.md`, `00-safety.md`, `09-wfdj-workflows.md`). Expansion of acronym is not explained and reads like a third-party name. |
| Jev 1.14 | 76, 344-352, 405, 640 | Decision model via Neon AI Gateway; four call sites: rerank, explore/exploit, GPU start gate, tool-call gate. |
| Neon AI Gateway | 143, 344, 345, 580 (`NEON_AI_GATEWAY_*`) | HTTPS gateway for Jev; key on ttt-ci and pod. |
| ScaleDown CDM | 353 | Context compression for >12,000-token prompts. Unverified product. |
| Claude Code CLI / Codex CLI | 473, 75, 531, 534 | Ops agents in tmux. |
| Gemini (`gemini-embedding-2`, 1536d) | 6.2 at 380, 305-306, 303, 226-227 (5.1 and DDL) | Multimodal text and audio embeddings; model code `gemini-embedding-2-1536` in DDL. |
| Gemini multimodal (OCR) | 463 | Structured JSON extraction from screenshots; model not named. |
| `GOOGLE_GENAI_API_KEY` | 143 | Gemini key on ttt-ci. |

### 2c. Audio analysis and separation models

| Name | Lines | Role |
| :--- | :--- | :--- |
| `python-audio-separator` (nomadkaraoke) | 374 | Runner for BS-RoFormer. Cited, MIT claimed. |
| BS-RoFormer `ep_317_sdr_12.9755` | 374 | Vocal and instrumental separation. Cited to GitHub (indirectly). License claimed MIT, not cited. |
| HTDemucs v4 (`htdemucs_ft`) by Meta AI | 375 | 4-stem split. Cited, MIT claimed. |
| KAIST `allin1` (all-in-one) | 376, 6.2, 9.2 P9 | Beats, downbeats, segments. Cited, MIT claimed. |
| BTC (ISMIR19) | 378 | Chord recognition. Cited. |
| `music21` | 378, 384, 395, 9.x | Key correlation and music theory. Cited. |
| Whisper large-v3-turbo | 379 | Transcription. Cited (Hugging Face). |
| WhisperX | 379 | Forced alignment. Cited. |
| Matchering 2.0 / `matchering-cli` | 440, 591, 652 | Reference mastering. Cited, GPLv3 claimed. |
| `pyloudnorm`, `librosa`, `scipy.signal` | 445 | QA DSP libraries. No links. |
| FFmpeg `loudnorm`, `ebur128`, `silencedetect`, `aphasemeter`, `drawtext` | 441-457 | Loudness, silence and phase tooling. Cited to ffmpeg filter docs (loudnorm only). |
| ITU-R BS.1770-4 | 441 | Loudness measurement. Cited. |
| `ReaLimit` | 441 | Named as a limiting option. No link; existence unverified. |
| RMVPE | 598 | Vocal melody contours. Cited. |
| Essentia | 598 | Research probes, `research_only`. Cited. |
| APA earworm melodic contour research | 597 | Scorer concept. Cited (2016 press release). |
| Apache-2.0 open-weights audio loop model | 598 | Unnamed model. |
| `gemini-embedding-2` audio input | 380 | See 2b. |

### 2d. DAW, instruments and plugins

| Name | Lines | Role |
| :--- | :--- | :--- |
| REAPER (Linux x86_64, license T10) | 359, 400, 402, 592, 640, 666 | DAW. Headless via Xvfb and Dummy audio. |
| Xvfb | 400, 510, 592 | Virtual display. |
| ReaSamplOmatic5000 | 410 | Sampler (stock REAPER). |
| ReaEQ, ReaComp | 415-420 | Stock REAPER plugins. |
| Surge XT (`.clap`/`.vst3`, GPLv3) | 408, 415, 436, 593 | Synth; 2,500+ factory patches; 100% commercial-clear output claimed. Cited. |
| sfizz (BSD-2-Clause) | 409, 417 | SFZ sampler. Cited. |
| élastique 3.3.3 Pro / "3.3 Pro" / "3 Pro Formant" | 391, 417, 428 | Time-stretch and formant-preserving pitch. Commercial; version string differs across lines. |
| `sample vault` `/studio/samples/` | 410, 436 | Royalty-free WAV one-shots. Licensing provenance unspecified. |
| Five `.rpp` templates | 413 | See 6.4. |

### 2e. Storage, data and queues

| Name | Lines | Role |
| :--- | :--- | :--- |
| Neon Postgres (PITR) | 149, 144, 649 | Source of truth. |
| pgvector (`vector`), HNSW | 157, 232, 313-340 | 1536-dim vector index. |
| `pg_trgm` | 158 | Declared, not used in SQL shown. |
| `pgcrypto` | 156 | UUID and crypto. |
| `tsvector` / `ts_rank_cd` | 226, 326, 313 | Full text; PRD calls it "BM25" (313, 572). |
| Google Workspace Shared Drive | 367, 638, 650, 22 | Lossless master storage. Cited. |
| Cloudflare R2 | 367, 638, 650 | Object storage alternative. |
| `/studio/...` pod volume paths | 403, 415, 426, 431, 581 | Renders, templates, samples, references, manuals. |
| `/var/cache/wfdj/...` | 476, 556 | 72 h TTL caches. |
| `/etc/wfdj/env`, `/etc/wfdj/gdrive-sa.json` | 143, 476 | Secrets on ttt-ci. |
| 1Password (`WorldFamousDJ` vault, `op`) | 143, 473, 554, 560 | Secrets injection. |
| `jobs`, `gpu_sessions`, `songs`, `song_analysis`, `song_stems`, `song_highlights`, `library_assets`, `embedding_registry`, `generations`, `decision_log`, `feedback_events`, `owned_elements`, `official_sounds`, `posts`, `post_stat_snapshots`, `post_scores` | 189-293 | See 3. |
| `clip_elements` | 207 | Referenced as the link between posts and elements. **Not defined anywhere in sections 4 or 6-12.** |
| `planning_sessions` | 198 | Written by RAG step. Not granted to `wfdj_music`. |
| `official_sounds` | 207 | Distributor state machine. |
| `releases` | 208 | DSP release metadata. |
| `cost_daily` | 293, 533 | Spend rollup. |
| `dataset_exports` | 293 | Export job output. |

### 2f. Infrastructure, network and vendors

| Name | Lines | Role |
| :--- | :--- | :--- |
| Hostinger `srv2077148` (`ttt-ci`) | 472 | Control host, Ubuntu LTS. |
| RunPod (pods, network volumes, tags, GraphQL/REST) | 367, 508, 519, 580, 587 | GPU host. Pod tag `wfdj-studio` assumed. |
| RTX PRO 6000 (RunPod SKU), $2.69/h | 299, 508, 285 (DDL default 2.690) | GPU. Price uncited. |
| Tailscale (`tag:wfdj-control`, `tag:wfdj-studio`, `group:wfdj-owners`, `group:wfdj-crew`) | 472, 109-139 | Network ACL. Cited. |
| systemd (slices, `wfdj-bot`, `wfdj-worker`, `wfdj-watchdog`, `wfdj-pod-worker`) | 477-478, 555 | Services. |
| `tmux` | 473, 74 | Agent sessions. |
| Slack (Socket Mode, `chat.postMessage`, `chat.update`, Block Kit, slash commands, `response_url`) | 521-523, 478, 567 | Cited to Slack slash-command docs. |
| SoundCloud Artist Pro API (`/tracks`, `/playlists`) | 363, 365, 570, 598 | Cited. |
| TikTok Display API v2 (`video.object`) | 461 | Cited. |
| TikTok Official Sound / TikTok Studio / TikTok SoundOn | 22, 458, 463 | Distribution and stats. |
| DistroKid | 22, 207 | Distributor. |
| FUGA (distributor docs) | 22, 635 | Cited for TikTok pre-release rules. |
| Chartmetric (API) | 464, 600 | Cited to a Chartmetric blog post, not API docs. |
| Soundcharts API | 464, 600 | Uncited. |
| Instagram Reels Graph API | 600 | Cited. Post-MVP. |
| YouTube Shorts Data API v3 | 600 | Cited. Post-MVP. |
| Mixcloud API | 600, 634 | Cited. Post-MVP. |
| Spotify (loudness normalization doc, Spotify listeners) | 443, 10 | Cited. |
| Beatport, Bandcamp, DJ Pool | 366, 426 | Lossless WAV sources. |
| Insomniac (EDC, Discovery Project) | 607 | Festival. Uncited. |
| Pioneer CDJs | 442 | Playback target. Uncited. |
| The Pudding (TikTok base rates) | 541 | Cited. |
| Fish56Octagon (named artist) | 30 | Example breakout. Uncited. Factual claims unverified. |
| Helium Solutions (`T9` billing entity) | 666 | Commercial entity option. |
| GitHub (`personal` vs `On Track` org, `T8`) | 664 | Repo ownership. |
| HuggingFace (`HF_TOKEN`) | 580, 144 | Purpose of `HF_TOKEN` in the pod not stated. |

---

## 3. Data flow: object-by-object trace

### 3.1 Audio master (lossless WAV/AIFF/FLAC from Beatport, Bandcamp, DJ Pool)

1. Origin: manual purchase by Bryson or Grayson (366-367). No purchase step is in scope.
2. Upload: dropped into Slack thread. `wfdj-bot` streams to Shared Drive or R2 (367). Storage URI goes to `songs.master_audio_uri` (4.2 line 191). Shared Drive or R2 choice is per-environment, not specified per object.
3. Normalization: none specified. Canonical rate is 44.1 kHz / 24-bit (372), but the source may be 48 kHz, 16-bit FLAC, etc. No resample step, no checksum, no ffprobe validation.
4. Pod access: pod must download via scoped credentials (144). Pod cache path, retry and cleanup are unspecified.
5. Hydration status: `awaiting_deconstruct` (367) -> `deconstructing` -> `hydrated` / `failed` (enum at 166). **Only `awaiting_deconstruct` is set in the PRD.** No transition to `deconstructing`, `hydrated` or `failed` has a writer. `wfdj_music` has SELECT only on `songs` (179), so the pod cannot update hydration_status.
6. Failure path: `failed` exists in the enum but no retry, no owner and no notification are defined for a failed deconstruct. `jobs.max_attempts` applies to the job row, but the hydration status is not reset.

### 3.2 Job rows (`jobs`)

1. Insert: `deconstruct_track` with `queue_name='pod'`, `auto_boot_gpu=false` (367, DDL 249). Insert actor: `wfdj-bot` as `system` (`actor_type` NOT NULL at DDL 261-262).
2. Ordering: `ORDER BY priority ASC, created_at ASC` (496). `deconstruct_track` default priority 100 (DDL 248). `music_make` priority not specified. **6.1 step 4 says deconstruct runs first (368); the SQL does not guarantee it.**
3. Claim: pod worker sets `status='claimed'`, `attempts+1`, lease (485-500). **No transition from `claimed` to `running` is defined** (no writer for `running`).
4. Heartbeat: every 30 s (503). Lease 900 s. A hung worker with a live heartbeat holds its lease forever (see section 4).
5. Completion: `succeeded` or `failed` with `result`, `error_text`, `finished_at` (DDL 251-264). No writer for `succeeded` or `failed` is defined. `canceled` has no writer.
6. Dead letter: from watchdog only (503). No human requeue path.
7. Auto-boot: `auto_boot_gpu` is defined (249) with the comment "TRUE only for /music make". **No code path is specified that reads `auto_boot_gpu`.** The `music_make` job lives on the pod queue, which only polls while GPU is ON (482). Who boots the GPU for a queued `music_make` is undefined. `/music make` boots directly in B1 (507).

### 3.3 Stems (`song_stems`)

1. Written by pod: `vocals_roformer`, `drums_htdemucs`, `bass_htdemucs`, `other_htdemucs`, `instrumental_roformer` (193). Grant: INSERT on `song_stems` (179).
2. Storage: `storage_uri TEXT NOT NULL`. Stem upload to Shared Drive or R2 is implied, not stated.
3. `lufs` column (193): who computes it and when is not stated.
4. Idempotency: a retried deconstruct inserts duplicates. No unique constraint on `(song_id, stem_type)` in DDL.
5. Readers: retrieval and `dsh` load stems. `wfdj_music` has SELECT on `song_stems` (179). No path from stem row to local file on the pod is defined.

### 3.4 Analysis JSON (`song_analysis`)

1. Written by pod: `allin1_beats`, `allin1_downbeats`, `allin1_segments`, `btc_chords`, `whisperx_lyrics`, `analyzer_versions` (192). INSERT granted (179).
2. Key fields: `song_analysis.song_id` is the PK. A retry will hit the PK. No upsert or version semantics.
3. `musical_key` and `camelot_code` are columns on `songs` (191), not on `song_analysis`. The pod must UPDATE `songs` to write them (6.2 step 4). **`wfdj_music` has SELECT only on `songs` (179).**
4. `clap_tags`, `essentia_research_tags`: writers unspecified.

### 3.5 Highlights (`song_highlights`)

1. Written by humans in Slack (194, 101). `actor_type` and `actor_id` populated.
2. Snap: pod snaps to `allin1_downbeats` (380). **The pod has no SELECT on `song_highlights` and no UPDATE or INSERT (179).** The snap result location is not specified; `library_assets.highlight_id` (195) is the only link.
3. The snap is a write of derived data. There is no rule for whether snapped values overwrite the human value or are stored beside it.

### 3.6 Sliced clips and `library_assets`

1. Slice: standalone stem clips (380). Clip length, format (stereo 44.1 kHz vs 16 kHz mono staging per 5.1 line 306) and storage path are not specified.
2. Insert: `library_assets` (195). **The pod has SELECT only on `library_assets` (179).** Yet 6.2 step 5 says the slice is "marked ready in `library_assets`". Contradiction.
3. "Ready" state: `library_assets` has `is_active BOOLEAN DEFAULT true` (195) and no processing status. A half-processed row is retrievable as soon as it is inserted, because the pre-filter uses `is_active = true` (312).
4. Embedding: 1536d audio plus text rows in `embedding_registry` (306 and 380). Writer: pod has INSERT on `embedding_registry` (179). Text rows are written by `wfdj-worker` on ttt-ci (305). Two writers, same table, no coordination.

### 3.7 Embeddings (`embedding_registry`)

1. Schema (216-231): `entity_type`, `entity_id`, `modality`, `model_code DEFAULT 'gemini-embedding-2-1536'`, `chunk_index`, `content_text`, `search_tsv` (generated), `embedding VECTOR(1536)`, `metadata`.
2. Uniqueness: `(entity_type, entity_id, modality, chunk_index, model_code)` (230). Re-embedding after a model change adds rows under a new `model_code`; old rows are not removed; retrieval SQL does not filter on `model_code` (313-340). Mixed-model vectors can be ranked together.
3. Retrieval filter: the SQL (316-339) filters only `entity_type`. It does not join `library_assets`, so `is_active`, Camelot and `commercial_track` pre-filters described in 312 are **not enforced in the SQL shown**. Gear 2 could retrieve `research_only` or `unknown` assets.
4. `ORDER BY ts_rank_cd(...) DESC` is missing from the FTS window ordering inside the `LIMIT 40` subquery (line 330). The `LIMIT` without `ORDER BY` in the `fts` CTE returns an arbitrary 40 matches, not the top 40 by rank. The RRF rank is then computed over that arbitrary set.

### 3.8 Planning, generation and decisions

1. `planning_sessions` row (198): written by the RAG step on the pod. **Not granted to `wfdj_music` (179).**
2. `generations` row (199): INSERT granted to pod (179). Holds `premaster_wav_uri`, `master_club_wav_uri`, `master_stream_wav_uri`, `video_mp4_uri`, `qa_report`, owned-solo fields. **No `status` column.** No state for rendering, QA-failed, re-rendering, ready, published or failed.
3. QA auto-recovery (451) re-renders and therefore either inserts a second generation row or updates the first; the PRD grants no UPDATE on `generations` to the pod.
4. Render files: `/studio/renders/{gen_id}_premaster.wav` (431) is on the pod. `club_social.wav` and `streaming.wav` are also pod-side (442-443). `video_prep` on ttt-ci needs `club_social.wav` (456). **No transfer step from pod to Drive, R2 or ttt-ci is specified.** CP10 (561) and section 12 (650) prune `/studio/renders` after 30 days, implying it persists, but R3 (581) lists the network volume as containing templates, samples, references and manuals only. Renders therefore sit on pod container disk, which is lost at termination (`hard_cap`, `idle_20m`, `force_0200_cst`). Data loss path not covered.
5. `decision_log` rows (200) for `rag_rerank`, `midi_harmony_check`, `jev_tool_gate`, `qa_verdict`. INSERT granted (179).

### 3.9 Publishing: `official_sounds`, `posts`, `clip_elements`

1. Owned element (`owned_elements`, `owned_element_versions`, 206): types `synth_hook`, `vocal_chop`, `bassline`, `signature_tag`; `commercial_track = 'commercial_clear'` enforced by CHECK.
2. Official sound (`official_sounds`, 207): `draft` -> `submitted_to_distro` -> `live_on_tiktok` -> `retired`. **Writers and triggers for each transition are not defined.** Distributor rejection, fingerprint mismatch, takedown and ingestion-timeout states do not exist. `live_confirmed_at` has no source.
3. Publish gate: DDL comment and 207 require `official_sounds.status = 'live_on_tiktok'` for any Gear 1 post linked via `clip_elements`. **`clip_elements` is not defined** in any table. 6.7 step 3 (458) instead describes an advisory HOLD badge, not a block.
4. Post row (`posts`, 209): `platform_post_id`, `post_url`, `posted_at`. **No specified process creates a post row when Bryson taps Publish in TikTok (625).** The TikTok post ID capture path is undefined.
5. Post stats (`post_stat_snapshots`, 210): sources are Display API (no saves), Vision OCR (saves, official sound count) and Chartmetric/Soundcharts (scale). `raw_evidence_uri` for OCR is not stored anywhere in the PRD.
6. Scores (`post_scores`, 211): `save_share_per_view` requires saves. If saves are NULL (Display API only), the formula yields NULL, and the 72 h pop trigger (540) cannot fire. **The pop detector depends on manual screenshots every day** (625), with no validation or fallback.

### 3.10 Feedback, outcomes and lessons

1. Slack grades (`feedback_events`, 202) target generations or songs. Append-only (178, 649).
2. Post-72 h score (`decision_outcomes`, 201, outcome_source `'post_72h_score'`). Wiring from `posts` through `generations` to `decision_log` is implied but not specified as a join.
3. Lessons (`lessons`, 235): `status` enum includes `challenged`, `retired`, `rejected`. Transitions to `challenged` and `retired` are not defined; monthly hygiene (535) "flags" but does not say which status.
4. Lesson embedding: approved lessons go to `embedding_registry` (534). Writer: `wfdj-worker` on ttt-ci, presumably. Not a `jobs` job type (job_type CHECK at 244-246 has no lesson embed).

### 3.11 GPU session and cost

1. Insert (B1, 507) with status `STARTING`. The partial unique index covers `STARTING`, `ON`, `DRAINING` (290-291).
2. Status transitions: `STARTING` -> `ON` (on B3 pass), `ON` -> `DRAINING` (at 01:45 CT per T11; not explicitly stated), `DRAINING` -> `STOPPING` -> `OFF`. `ERROR` on stockout (508). `ORPHAN_KILLED` appears in the enum (274) but is a pod outcome. **No transition table exists.** `STOPPING` and `OFF` have no writer.
3. Reconciler (519) compares RunPod pods against `STARTING`, `ON`, `DRAINING`. A pod linked to a `STOPPING` row is killed as orphan mid-stop, which is probably harmless but untested. A pod linked to an `ERROR` row is also killed. Neither is specified.
4. `runpod_pod_id` is `UNIQUE NULL` (271). B1 inserts the row before RunPod creation. Between RunPod create and writing `runpod_pod_id`, the reconciler could see a live pod with no matching row and kill it. **Race condition, no grace period specified.**
5. `last_activity_at` (280): writer not specified. Without it, the 15-minute idle rule (514) has no reliable input.
6. `idle_snooze_until` (281): "Extend +20m" semantics interact with GREATEST() in 514. The effective idle deadline after an extend is ambiguous.
7. Cost: `hourly_rate_usd` default 2.690 (285); `estimated_cost_usd` NULL (286). Cost is only summarized nightly (533). No daily or monthly spend cap exists. `jev.gpu_start_gate` takes "daily spend" (350) with no threshold.

### 3.12 Timestamps and scheduled actions

| Action | Time / interval | Owner | Source | Conflict or gap |
| :--- | :--- | :--- | :--- | :--- |
| SoundCloud poll | every 5 min | `wfdj-worker` | 365 | none |
| Queue claim poll | every 2 s | worker/pod-worker | 482 | none |
| Heartbeat | every 30 s | workers | 503 | none |
| Lease sweep | every 60 s | watchdog | 503 | none |
| Idle tick | every 30 s | watchdog | 513 | none |
| Orphan reconcile | every 60 s | watchdog | 519 | none |
| Display API cron | nightly, time unspecified | `ttt-ci` | 462 | 533 says Display API pull at 03:00; two schedules, order unspecified |
| Nightly rollup | 03:00 CT | `ttt-ci` | 533 | depends on Display API cron finishing first; not sequenced |
| Drain start | 01:45 CT | ttt-ci | 517 | DRAINING transition not specified |
| Force stop | 02:00:00 CT | watchdog | 517 | DST: 02:00 does not exist on spring-forward day; 01:45-02:00 occurs twice on fall-back day |
| Weekly synthesis | Sun 18:00 CT | Claude/Codex | 534 | how an LLM agent is scheduled is not specified |
| Monthly hygiene | 1st of month | unspecified | 535 | no time |
| 72h cache TTL | cron | ttt-ci | 476, 556 | none |
| Render prune | 30 days | pod | 561, 650 | renders not on persistent volume (see 3.8) |

---

## 4. Gaps

Numbering is for cross-reference. "Missing" means no spec, owner, trigger or path given.

### 4.1 Referenced but not specified

- G-01 `clip_elements` table (207, 458) is referenced as the link between posts and elements, and as the enforcement point for the publish gate. Not in DDL.
- G-02 `T11` (515, 517, 639, 645, 654) is cited in several places as a locked item. The T1-T10 list ends at line 666. T11 is not defined.
- G-03 Golden Paths #1-#4 (593) used as the acceptance suite for A8-A9. Not defined in sections 1-12.
- G-04 `M0` (613) is used but never defined; `M3` is never referenced although the `M0-M7` range implies it exists. `M4` has no row in the 9.4 table (588-595) yet 12 (652) requires `M4a-M4c`. `A10` is listed in the header 9.4 (588) but has no row.
- G-05 `B5-B12` and `B13` (5.3 heading, 344) are used but only B1-B4 are defined in this PRD.
- G-06 Phase -1, Phase 0.5, Phases 1-8 (547) referenced but never defined. `docs/gap-audit-final.md` (7) is cited as the source of Phase -1 and 0.5 specs, but the file is not part of this PRD.
- G-07 `ADR.md` (363), `docs/canonical-names.md` (7), `docs/agent-manual/00-09` (6.5 at 426 uses `SKILL.md`, `00-safety.md`, `09-wfdj-workflows.md`; 9.4 at 591 names nine chapters for `00-09`, ten files). Chapter map is off by one.
- G-08 `Lua bridge heartbeat` (510, 592) and `reaper_ready_at` have no protocol, no file and no timeout.
- G-09 `WFDJ_Transition_Washout.jsfx` and JS Bass Manager / Mono Maker (419-420) have no spec, no owner and no build step.
- G-10 `Gear 2 owned_element` clip-level `owned_solo_start_sec` and `owned_solo_end_sec` (generations, 199) are populated by no step in 6.5 Workflow A or B.
- G-11 `HF_TOKEN` (144, 580) has no stated purpose in the pod.
- G-12 `NEON_AI_GATEWAY_BASE_URL` (344) is referenced; value and location are not given.
- G-13 `QWEN_BASE_URL_CONTROL` and `QWEN_BASE_URL_*` (511, 585) referenced; the split is not defined in env terms.
- G-14 `RUNPOD_STOCK_RETRY_MAX`, `RUNPOD_HEALTH_TIMEOUT_SEC`, `WORKER_LEASE_TTL_SEC` (508, 511, 503). Defined as constants. Config location not defined.
- G-15 `/tmp/wfdj-staging` (403) is in the path jail. Its purpose and cleanup are not defined.
- G-16 `songs.commercial_track` default `'unknown'` (191): who sets `commercial_clear` and on what evidence is not specified.
- G-17 `official_sounds.live_confirmed_at` (207): source of truth not defined.
- G-18 `wfdj-theory-check` host. Pod (`dsh` runs there), `ttt-ci` (where `wfdj-worker` runs) or both. Not stated.
- G-19 `Tailscale auth key` for the pod to join as `wfdj-music` (510). Not in the pod env list (144).
- G-20 `.env.example` placeholders (656) are referenced; the file is not part of this PRD.

### 4.2 Missing failure, retry, timeout or rollback paths

- G-21 Job state machine: `claimed` to `running` (no writer), `running` to `succeeded` or `failed` (no writer), `failed` to `queued` retry (no rule), `canceled` (no trigger), and no max runtime per job. Heartbeats keep a hung job alive indefinitely (503), so the idle timer stays paused (514) until the 4-hour hard cap.
- G-22 Deconstruct failure: `hydration_status='failed'` (166) has no retry, notification or owner. `songs` is not writable by the pod anyway.
- G-23 `music_make` boot path: no defined path from a queued `music_make` on the `pod` queue to a booted GPU when GPU is OFF.
- G-24 QA fail or re-render: `generations` has no status column (199). The second failure path inserts `ops_incidents` (451), but there is no state for the generation itself, so nothing prevents posting a failed render.
- G-25 Theory-check (`wfdj-theory-check`) rejection loop: JSON feedback goes to `dsh` (395) with no iteration limit or escalation. Unbounded retries are possible.
- G-26 Official Sound failure states: distributor rejection, fingerprint miss, takedown, ingestion past 7 days, retirement. Only the four enum values exist.
- G-27 Pod-to-ttt-ci file transfer for renders is missing (see 3.8 item 4). A pod termination (any of the four stop reasons) before transfer loses the generation.
- G-28 Renders on pod container disk: no persistent volume (581). Data loss on termination is not handled.
- G-29 DST: 02:00 CT does not exist on spring-forward day, and 01:45-02:00 occurs twice on fall-back day (517). The `force_0200_cst` label is also wrong in summer (CDT). The PRD says DST is "handled cleanly" with no algorithm.
- G-30 Stockout fallback: after 3 retries, the only outcome is ERROR (508). No alternative region, alternative SKU or queued retry window.
- G-31 Orphan race (see 3.11 item 4): no grace period before kill.
- G-32 Idempotency: `song_analysis` PK, `song_stems` without unique `(song_id, stem_type)`, `library_assets` without dedupe key. Re-running a deconstruct after a crash creates duplicates or PK violations.
- G-33 Rollback: the PRD says Undo wrapping allows `session undo` (404), but no rollback path exists for database writes (generations, library_assets, post rows). Undo covers REAPER state only.
- G-34 Lesson retirement and challenge: no transition from `approved` or `proven` to `challenged` or `retired` (539, 535).
- G-35 Slack ack failures: 1,500 ms budget (523) has no fallback when the bot is down or Socket Mode disconnects.
- G-36 Backup and restore: Neon PITR (149, 649) covers the DB only. No restore drill is listed (CP9 is secret rotation only, 560). Media (Shared Drive, R2, pod renders) has no backup.

### 4.3 Missing acceptance criteria

- G-37 Phase 0 proof (613): "Grades, deconstructed stems and .mp4 candidates flowing; 30+ clips posted; live set on video". No numeric or time-bound criteria for stems or latency.
- G-38 Stage 2 deconstruct (368): "15-25 s per song" is the only performance target and is uncited.
- G-39 Jev calibration (344-352): thresholds (`relevance >= 0.55`, `answerable_prob < 0.35`, `risk_prob`) have no evaluation set, no calibration target and no acceptance test.
- G-40 Stats OCR (463): no accuracy threshold, no validation pass, no review of misread numbers.
- G-41 TikTok Display API ingestion (461-462): no SLA or freshness target.
- G-42 Matchering quality (440): "without phase warble" is an acceptance claim with no measure.
- G-43 Video (457): "aligning video peak action to the drop bar" has no tolerance (ms or frames) and no detection method.
- G-44 Phrase-boundary rule (393): enforcement is said to be by `wfdj-theory-check`, but there is no tolerance for `allin1` downbeat error.
- G-45 Hook scorer, fingerprint (S1, S2), and the "owned element hook quality" are undefined.
- G-46 Statistical tests (538-541): "consistent positive lift" (539) has no test, no significance level, no multiple-comparison correction. The 2.5x and 5.0x thresholds (540-541) have no derivation.
- G-47 Section 12 checklist (647-654) has no measurable thresholds for "live" or "verified".

### 4.4 Missing owners

- G-48 Section 9 tables (550-601) have an owner column only in the headers ("Claude Owned", "Claude + Codex", etc.). Owners for A1-A10, M4-M7, and S1-S11 are missing or inferred.
- G-49 Human tasks have no owner in the gates: distributor accounts, Official Sound submission (22, 207), manual TikTok publish, screenshot upload, lesson approval. Ownership is implied by Bryson's name in 10 but not in the gate tables.
- G-50 Lesson-approval writer and approval authority: 534 says Approve/Reject buttons; `actor_type` for approval is not specified.
- G-51 Scheduled LLM jobs (weekly synthesis, monthly hygiene): owner process and scheduler are not defined in `job_type` (244-246).
- G-52 `Golden Paths` (593) owner: none.
- G-53 `gemini-embedding-2` and Gemini OCR key ownership and billing: `GOOGLE_GENAI_API_KEY` (143) lives on ttt-ci only, but audio embeddings are written from the pod (6.2 step 5) which has no Gemini key listed in its env (144).

### 4.5 Security and privacy gaps

- G-54 Prompt injection from ingested content: SoundCloud titles and descriptions, Slack review text, lyrics from WhisperX, and playbooks are fed to `dsh` (Qwen) which has tool access (5.3, 426). No sanitization, no tool allow-list per content source.
- G-55 `lua.execute` bypasses the path jail: the jail checks only file arguments (403). Lua can call `io.open` anywhere. `lua.execute` is Jev-gated (405) but Jev decisions are probabilistic and fail-closed only on outage (350-352), not on deny. A hard deny or sandbox is missing.
- G-56 Tailscale ACL: `tag:wfdj-control` to `tag:wfdj-studio` tcp:8000 (127-131) applies to every OS user on `ttt-ci`, including `grayson`. The stated rule "Grayson cannot hit vLLM :8000" (141) is not enforced by the ACL shown.
- G-57 RunPod pod public exposure: no statement that RunPod public HTTP proxy ports are disabled. Only Tailscale ingress is described.
- G-58 Pod env exposes `NEON_AI_GATEWAY_KEY` and `DATABASE_URL_MUSIC` to `dsh`, which runs arbitrary Lua via `lua.execute`. The "zero Slack tokens" claim (144) is true for those tokens only.
- G-59 Copyright and legal: Gear 1 mashups with "unknown" or "research_only" stems are generated and posted publicly (424-431, 19). The PRD's risk mitigation is "keep clips transformative" (634). No legal review, no takedown process, and no counsel owner is named (T9 is a billing entity, not a legal owner).
- G-60 Reference track (`tech_house_ref.wav`, 440) is a commercial recording by implication. Its licensing and use in a published master is not addressed.
- G-61 Lyric example (379) reproduces a short lyric fragment. Minor, but flag for the copyright check the PRD itself requires (section 6 of the source is a spec, not a publication).

### 4.6 Missing scope and feasibility checks

- G-62 Phase 0 (613) requires within 0-1 month: the whole M0-M7 MVP, 5 `live_on_tiktok` owned elements (each needing a distributor, 2-7 days ingest per 22), 30+ clips posted, and a filmed 30-minute live set. Not feasible on the stated sequencing. The PRD has no critical path.
- G-63 Gear 2 release (`releases`, 208; Phase 2 at 615) requires a DSP-ready master, ISRC, cover art and distributor packaging. `/release prep` is S6-S8 (600), post-MVP. The MVP has no release packager.
- G-64 Gear 1 genre coverage: Section 1 promises country, pop, hip-hop, Latin, rock and EDM (19). The five templates (413) and the genre slugs (186) do not cover hip-hop, Latin or rock specifically.
- G-65 Human time: the 45-minute daily budget (619) excludes two studio nights per week (626), Saturday live play-out, and batch-filming two days a week (623-624). Weekly human time is not totaled.
- G-66 `ttt-ci` capacity: 4 vCPU runs the bot, worker, watchdog, ffmpeg 1080x1920 x264 encodes, Claude Code and Codex agents, and `tsc` builds (7.1, 455-457). Cgroups cap memory but ffmpeg is not placed in a slice with CPU limits.
- G-67 Data volume: `embedding_registry` growth, `post_stat_snapshots` growth, and Shared Drive or R2 storage growth are not estimated. `/var/cache` is 72 h TTL but storage budget is not stated.
- G-68 Cost model: GPU cost estimate exists (285). Storage, Gemini, Neon and Jev gateway costs are not estimated. `cost_daily` has no alert threshold.

### 4.7 Missing risks from section 11

- G-69 Risk register omits: distributor or TikTok policy change for AI-generated audio; account suspension for mass posting; Neon or RunPod price change; Qwen model licensing change; loss of pod renders (see G-27); GPU stockout beyond the 3-retry window; Slack workspace token leak; SoundCloud API terms change.

---

## 5. Internal contradictions

Each item lists the conflicting statements and their lines. Severity: H = blocks implementation or creates a financial or legal risk; M = creates ambiguity that will produce divergent builds; L = naming or cosmetic.

**C-01 (H). Publish gate: hard block vs advisory badge.**
- Hard: line 24 ("must hit `official_sounds.status = 'live_on_tiktok'` ... **before** any Gear 1 mashup clips ... are queued"); line 207 ("Any Gear 1 post linked via `clip_elements` requires `official_sounds.status = 'live_on_tiktok'`").
- Advisory: line 458 ("stamps a red HOLD ... badge ... so neither partner posts early by mistake").
- Also 459 posts links regardless, and 625 has Bryson tapping Publish manually, so the badge is the only check in the manual path.

**C-02 (H). Pod database grants vs pod writes.**
- Grants (179): `wfdj_music` has SELECT on `songs`, `song_analysis`, `song_stems`, `library_assets`, `rules`, `genres`, `genre_cards`, `lessons`, `playbooks`, `owned_elements`, `embedding_registry`; SELECT and UPDATE on `jobs` (pod queue only); INSERT on `generations`, `decision_log`, `provenance_events`, `ops_incidents`, `song_analysis`, `song_stems`, `embedding_registry`. No grant of any kind is listed for `song_highlights`, `planning_sessions`, `gpu_sessions` or `songs` (update).
- Writes required by the PRD: `songs.hydration_status` and `songs.musical_key`/`camelot_code` (367, 6.2 step 4); `library_assets` ready (380); `song_highlights` snap (380, no grant at all); `gpu_sessions.reaper_ready_at` (510, 585); `planning_sessions` (198, 310); `generations` updates for re-render (451).
- Lines: 179 vs 367, 378, 380, 510, 585, 198, 451.

**C-03 (H). QA scope: club master only vs both masters.**
- 445 ("evaluates `{gen_id}_club_social.wav`") and 448 (loudness band applied to club/social master) say QA is club-only.
- 593 (A8-A9): "Dual -8.8 LUFS / -14.0 LUFS masters pass silence, -0.5 dBTP peak, <120 Hz mono-sub phase ...".
- 652: "Matchering 2.0 (-8.8 and -14.0 LUFS)" and "`wfdj-audio-qa` DSP gate" with no scope.
- The streaming master (-14 LUFS, 443) has no QA gate in 6.6.

**C-04 (H). Target loudness for club master: -8.8 vs -8.5 vs bands.**
- -8.8 LUFS target with tolerance [-9.5, -8.2] (442).
- Rule table example `target_lufs: -8.8` (185).
- `generations.master_club_wav_uri TEXT (-8.5 LUFS)` (198).
- QA integrated band [-10.5, -7.5] (448).
- The QA band is wider than the normalization tolerance. A master at -9.4 LUFS passes QA but is outside the normalization tolerance. Which governs is not stated.

**C-05 (H). Single-bass law vs template with two live bass tracks.**
- Law (394): at most one un-muted bass track (<150 Hz) over any window > 2 bars.
- Template (415): `Sub_Bass` (<120 Hz) and `Mid_Bass` (saw grit, HPF 110 Hz) both on `BASS_BUS`, both un-muted by default; both sidechained (415).
- Workflow A bars 11-16 (430): "sidechained BASS_BUS" plays at full drop. Two bass tracks unless one is muted by a step not described.
- Also the crossover HPF at >= 180 Hz (394) differs from the 110 Hz template HPF (415) and the 120 Hz sub split (415, 420, 449).

**C-06 (H). Deconstruct ordering vs queue ordering.**
- 368: "drains all `deconstruct_track` jobs first (~15-25 s per song) before opening REAPER".
- 496: `ORDER BY priority ASC, created_at ASC`, with `deconstruct_track` default priority 100 (DDL 248) and no specified priority for `music_make`.
- If `music_make` was created before the deconstruct jobs, the SQL claims it first. Workflow A step 1 (425) needs the hydrated stems present during retrieval, so the make would retrieve an empty library.

**C-07 (H). Render persistence.**
- Renders written to `/studio/renders` (431) and pruned after 30 days (561, 650).
- R3 network volume contents exclude renders (581).
- Video prep on ttt-ci needs the WAV (456) and must run after the pod has produced it. No transfer is specified, and the pod may be terminated at 02:00 (517) or at idle.

**C-08 (H). Tailscale ACL vs "Grayson cannot hit vLLM".**
- Line 141: `group:wfdj-crew` to `tag:wfdj-studio` is "completely denied (cannot SSH into RunPod or hit vLLM :8000)".
- Lines 127-131: `tag:wfdj-control` (the `ttt-ci` host, where Grayson has a shell, 73, 472) may reach `tag:wfdj-studio` on tcp:8000. Grayson can SSH to `ttt-ci` (126-127: `group:wfdj-crew` to `tag:wfdj-control` tcp:22). Pivot from ttt-ci reaches vLLM.

**C-09 (M). Migration numbering: roles in `0013`, "0001-0012" elsewhere.**
- 150 and 566 and 649 say migrations `0001`-`0012`.
- 176: "Server-Side Database Roles (`0013` / Ops Runbook)".
- 649 says roles "`wfdj_app`, `wfdj_music`, and `wfdj_readonly` roles enforced" under M1 (migrations `0001`-`0012`).

**C-10 (M). Append-only tables.**
- 178 lists four: `feedback_events`, `decision_log`, `post_stat_snapshots`, `provenance_events`.
- 649 lists two: `feedback_events` and `decision_log`.
- 178 also refers to "except status columns explicitly whitelisted". None of the four has a status column in DDL 202, 200, 210, and provenance_events has none.

**C-11 (H). Phase model: Section 9 vs Section 10.**
- 547: `Phase -1 -> Phase 0.5 -> Phase 0 -> Phases 1-8`, with "never advance until exit".
- 613-617: Phases 0-4 are calendar phases (months 0-1, 1-4, 3-7, 6-10, 9-12).
- Two incompatible phase systems. Section 10 Phase 0 (0-1 month) cannot complete the Section 9 backlog (CP1-CP10, P1-P10, R1-R7, A1-A10 and M5-M7) under the Section 9 gate rule.

**C-12 (H). Release pipeline timing.**
- Section 10 Phase 2 (615): "3-6 released full originals" in months 3-7.
- Section 9.5 S6-S8 (600): `/release prep` distributor packager is post-MVP.
- Section 1 (20-22): Gear 2 released within 1-2 weeks as a flywheel step.

**C-13 (M). Genre coverage vs templates.**
- 19: country, pop, hip-hop, Latin, rock, EDM.
- 413: five templates, including `OpenFormat_Mashup`; no hip-hop, Latin or rock template.
- 186: genre slugs include `latin_tech`, `bro_country` with `template_rpp_name` for tech house only.

**C-14 (M). Tempo ratio set.**
- 392: r in {1.0, 2.0, 0.5, 1.5, 0.75}.
- 187: `genre_bridges.tempo_ratio` allowed values `'1:1'`, `'2:1'`, `'3:2'`, `'4:3'`. The value 4:3 (1.333) is not in the 392 set; 0.75 (3:4) is in 392 but not in 187.

**C-15 (M). Energy Boost rule duplicates or contradicts the base rule.**
- 388: fifth/fourth step `((N1-N2) mod 12) in {1, 11}` with same mode.
- 390: Energy Boost `(N2-N1) mod 12 in {1, 2}` with same-wording transposition.
- The +1 case in 390 is the same as the 388 rule with N1 and N2 swapped. Only the +2 step is new. The transpose condition (Δ <= ±2) does not match a fifth (7 or -5 semitones), so the +1 case has no defined transposition path.

**C-16 (M). Jev gate verb names differ.**
- 405: `track.delete`, `render.overwrite`, `lua.execute`, `project.clear`.
- 351: `delete_track`, `render_overwrite`, `execute_lua`. No `project.clear`.

**C-17 (M). Retrieval pre-filter vs SQL.**
- 312: pre-filter restricts `library_assets` to `is_active`, Camelot-compatible keys, and `commercial_track = 'commercial_clear'` when gear = 2.
- 316-339: SQL filters `embedding_registry` only by `entity_type`. No join and no commercial or Camelot filter.

**C-18 (M). Retrieval label: BM25 vs ts_rank_cd.**
- 313, 572 (P8), and 5.2 heading say BM25.
- 326 uses `ts_rank_cd`, which is cover-density ranking, not BM25.

**C-19 (M). Retrieval SQL bug.**
- 330: `fts` CTE has `LIMIT 40` without an `ORDER BY`. The `ROW_NUMBER` order does not constrain which rows survive `LIMIT`.

**C-20 (M). Solo window labels.**
- 25: solo window 3.0-5.0 s.
- 429: "Mandatory 3.7 s Solo Owned-Element Fingerprint Window" (2 bars at 130 BPM = 3.69 s).
- 450: QA requires >= 3.0 s.
- Consistent numerically; flagged because 429 calls a 3.69 s window "mandatory" while 25 defines a range.

**C-21 (L). Élastique version strings.**
- 391: "élastique 3.3 Pro".
- 417: "élastique 3.3.3 Pro - Preserve Formants (Most)".
- 428: "élastique 3 Pro Formant".

**C-22 (M). Stage B timeout interpretation.**
- 509: `RUNPOD_HEALTH_TIMEOUT_SEC=300`.
- 510: Stage A <= 180 s.
- 511: Stage B <= 300 s post-container-up.
- Total could be 480 s, while the constant is 300. Ambiguous whether the 300 s is total or per stage.

**C-23 (M). Slack acknowledgment budgets.**
- 478: "Slack's <3s slash-command ack" is the hard limit.
- 523: "< 1,500 ms" is the target.
- 567: "<3s ack".
- No contradiction, but two budgets with no statement of which is enforced or measured.

**C-24 (M). Service ID collisions.**
- `S1`: 508 ("Datacenter Stockout Retry (`S1`)"), 579 (R1 "3x stockout retry (`S1`)") vs 597 (roadmap S1: genre cards).
- `S2`: 480 ("Stale Reaper `S2`") and 503 and 639 ("B4/S2") vs 598 (roadmap S2: RMVPE, Essentia).
- The same ID means two things. Any tracker will conflate them.

**C-25 (M). `T11` referenced as a lock but not defined.**
- 515 and 639 and 517 use `T11` for the 4-hour cap and the 02:00 CT drain.
- 645 and 656 headings say "`T1-T11`". 656-666 list T1-T10 only.
- 515 and 654 describe T11 as a system rule, but the Bryson-only locks section is for human-supplied IDs.

**C-26 (L). `force_0200_cst` vs CT.**
- 517 and 284 use the label `force_0200_cst`. The timezone used is `America/Chicago` (CT), which is CDT for most of the year.

**C-27 (M). `music_make` queue placement.**
- 4.2 DDL (244-246): `job_type` `music_make` is a pod-or-control job.
- 6.5 (425): `wfdj-pod-worker` claims `music_make`, so it is a pod-queue job.
- 507 (B1): `/music make` inserts a `gpu_sessions` row and boots the GPU directly.
- Three different entry paths for one command.

**C-28 (M). Idle countdown: pause vs snooze.**
- 513: idle countdown paused while `lease_expires_at > now()` on pod jobs.
- 514: 15 min since `GREATEST(last_activity_at, idle_snooze_until)`.
- A stuck worker with a fresh heartbeat (503) pauses idle forever, which contradicts the purpose of 514. The PRD says "prevents a crashed worker from freezing the GPU idle timer" (503), but a crashed worker's lease persists up to 900 s and then requeues, while a hung-but-heartbeating worker never expires.

**C-29 (M). Pod-side render location vs "pod delivers video".**
- 431: render to `/studio/renders`.
- 456: `video_prep` on ttt-ci pulls `club_social.wav` with no transfer defined.
- Covered in C-07. Listed again because 6.7 step 1 treats the file as available on ttt-ci.

**C-30 (L). Ingest channel.**
- T4 (660) lists `#wfdj-ingest`. Sections 6-12 use `#wfdj-grades`, `#wfdj-gen`, `#wfdj-stats`, `#wfdj-ops`, `#wfdj-brain`. `#wfdj-ingest` is never used in 6-12.

**C-31 (M). Performance claim vs cost claim for batch upload.**
- 368: "uploading 10 WAVs ... costs $0.00". True for upload only; deconstruct boots the pod and runs GPU minutes when the next `/music` command boots it.

**C-32 (M). Sub-bass cut frequency.**
- 394: `<150 Hz` for bass energy.
- 415: Sub_Bass `<120 Hz`; Mid_Bass HPF 110 Hz.
- 420: Master `<120 Hz` to mono.
- 449: mono sub test at 120 Hz.
- 395: E2 82.4 Hz floor.
- Three thresholds (110, 120, 150) for "bass" with no single definition.

**C-33 (L). Mixing `songs` and `song_analysis` for beats.**
- 376 says allin1 stores `beats[]` and `downbeats[]` into `song_analysis`. DDL 192 uses `allin1_beats` and `allin1_downbeats`. Naming differs; not a functional conflict.

**C-34 (M). Safe zone and frame rate.**
- 457: safe zone y=280..1350 and 30/60 fps. The 1920 height gives a 570 px bottom margin. Not contradictory, but the frame rate is not chosen; both options are given.

**C-35 (M). Monthly hygiene schedule vs nightly rollup.**
- 533: Display API pulled by the 03:00 rollup.
- 462: nightly Display API cron, time not given.
- Two processes described as the same pull.

**C-36 (M). Matchering reference vs template reference.**
- 440: reference is `/studio/references/tech_house_ref.wav` (one file).
- 4.2 (186): genre cards hold `reference_wav_path` per genre.
- Not a contradiction, but the template reference is not per-song, and Workflow A uses `CountryEDM_130` with a tech-house reference (only `tech_house_ref.wav` is named).

---

## 6. Unverified claims about external systems

Status key: **Cited** (inline link given; claim not independently checked here); **Uncited** (no link); **Mis-cited** (link does not support the stated claim); **Internal** (PRD asserts without external source).

### 6.1 SoundCloud

- Claim: `/tracks` returns `download_url` only when `downloadable: true`; that setting applies to "<10% of commercial tracks" (363). Status: **Cited** for the API guide; **Uncited** for the "<10%" figure.
- Claim: unofficial stream ripping is rejected in `ADR.md` (363). Status: internal reference to a file not in this PRD.
- Claim: Artist Pro OAuth and playlist write-back via Pro token (P7, 571). Status: **Uncited**. Verify the playlist write endpoint and scope.

### 6.2 Google Drive and Shared Drives

- Claim: consumer Service Account has a 0 GB quota and Shared Drive with `supportsAllDrives=true` solves it (367, 638). Status: **Mis-cited** in part. The linked page is about Shared Drives, not the consumer-SA quota. The parameter name `supportsAllDrives` should be checked against current Drive API docs.

### 6.3 Audio models and libraries

- `python-audio-separator` (nomadkaraoke) MIT: **Cited** (repo link); license **Uncited** in the PRD.
- BS-RoFormer `model_bs_roformer_ep_317_sdr_12.9755.ckpt` is "MIT" (374). Status: **Uncited** for the checkpoint license. Checkpoint weight licenses often differ from code licenses. Verify.
- "Cleanest vocal extraction ... without hi-hat phase bleed" (374). Status: **Uncited** quality claim.
- HTDemucs v4 `htdemucs_ft` (MIT) (375). Status: **Cited** (repo); the MIT claim is **Uncited** in the PRD.
- KAIST `allin1` (MIT) (376). Status: **Cited** (repo); license **Uncited**.
- BTC (ISMIR19) (378). Status: **Cited**; license **Uncited**.
- Whisper large-v3-turbo (379). Status: **Cited** (Hugging Face). "Exact millisecond" word timestamps from WhisperX forced alignment (379). Status: **Uncited** accuracy claim.
- WhisperX (379). Status: **Cited**. The alignment model used for forced alignment is not named.
- `music21` key correlation (378). Status: **Cited**. The claim that it "locks" the key is an internal design choice.
- Matchering 2.0 (GPLv3, `matchering-cli`) (440). Status: **Cited** (repo). "Without phase warble" (440): **Uncited**. The CLI name is **Uncited**.
- Surge XT: GPLv3 engine, "100% commercial-clear audio output", "2,500+ factory patches" (408). Status: **Cited** (repo) for the engine; **Uncited** for output clearance and patch count. Factory content licensing is separate from engine licensing and needs its own check.
- sfizz BSD-2-Clause (409). Status: **Cited** (repo); license **Uncited**.
- ReaSamplOmatic5000, ReaEQ, ReaComp are stock REAPER plugins. Status: **Uncited**, but standard. Verify availability on REAPER Linux builds.
- élastique (Zplane) "3.3.3 Pro" with "Preserve Formants (Most)" as REAPER default (417). Status: **Uncited**. Verify bundling with REAPER Linux and any licensing needed.
- `ReaLimit` (441). Status: **Uncited**. Verify the plugin exists and its name.
- Essentia research_only (598). Status: **Cited** (models page). Verify license (Essentia is commonly distributed under AGPL; verify before any commercial service use).
- RMVPE (598). Status: **Cited**. License **Uncited**.
- "Apache-2.0 open-weights audio loop generation (`commercial_clear`)" (598). Status: **Uncited**. The model is not named.
- APA earworm research (597). Status: **Mis-cited** as support for a hook scorer. The 2016 press release does not establish a scoring method.

### 6.4 REAPER headless on Linux

- Xvfb plus Dummy Audio, 44100 Hz, 1024 block, offline render at "10x-30x real time" (400). Status: **Uncited** performance claim.
- `RENDER_SETTINGS` as a render entry point (400). Status: **Uncited**. Verify the render command and whether REAPER Linux offline render needs a display.
- Undo wrapping `reaper.Undo_BeginBlock` and `reaper.Undo_EndBlock(tool_name, -1)` (404). Status: **Uncited**, but these are ReaScript API names; verify signature.
- Lua bridge heartbeat (510). Status: internal, no spec.
- REAPER commercial license `T10` "seat" for a RunPod image (400, 666). Status: **Uncited**. Verify whether the REAPER license permits ephemeral cloud pod use.

### 6.5 FFmpeg and loudness standards

- ITU-R BS.1770-4 (441). Status: **Cited**.
- FFmpeg `loudnorm` two-pass to -8.8 LUFS with -1.0 dBTP (442). Status: **Cited** (filter docs). Feasibility: `loudnorm` normalizes; it does not limit. Reaching a fixed integrated target with -1.0 dBTP on a dense master requires true-peak limiting that `loudnorm` does not guarantee. Verify with a test render.
- FFmpeg `ebur128`, `silencedetect`, `aphasemeter` (445). Status: **Uncited** but real FFmpeg filters. The PRD names `aphasemeter` in the command but uses Pearson r in the spec; the filter is not used for the metric.
- Spotify -14 LUFS and -1.0 dBTP (443). Status: **Cited** (Spotify artist support). Spotify's normalization is playback-side and the page is the reference, not a delivery spec. Verify the current wording.
- "-8.8 LUFS club target is competitive density for TikTok, Reels, and Pioneer CDJs" (442). Status: **Uncited**. TikTok and Instagram loudness handling is not documented in the PRD.
- Mono sub-bass check with r < +0.20 "guarantees sub-bass hits hard on mono club stacks and iPhone speakers" (449). Status: **Internal**. The threshold has no source and the guarantee is overstated.
- True-peak limit -0.5 dBTP QA threshold (447) vs -1.0 dBTP target (442). Status: **Internal**.
- Club-master band [-10.5, -7.5] LUFS (448). Status: **Internal**.

### 6.6 Video and social platforms

- TikTok 1080x1920, 30/60 fps, safe zone y=280..1350 (457). Status: **Uncited**. Verify against TikTok upload guidance and current UI overlays.
- TikTok Official Sound acoustic fingerprint solo window of 3-5 s (25, 429, 449). Status: **Uncited**. This is the core Gear 2 mechanism; verify with TikTok documentation or distributor guidance.
- Fan-video credit starts only after the Official Sound exists; earlier views do not transfer (22). Status: **Cited** to FUGA. Verify.
- Indie distributors (TikTok SoundOn, DistroKid) "provide no public indie upload API" and require "2 to 7 business days" to ingest and index (22). Status: "no API" **Uncited**; "2 to 7 business days" **Cited** to FUGA, which is a distributor's TikTok pre-release page. Verify for SoundOn and DistroKid specifically.
- TikTok Display API v2 `video.object` "omits `saves` (`collect_count`) and sound-wide UGC video counts" (461). Status: **Cited** to TikTok docs. The field list is the claim to verify. The Display API also requires per-user OAuth and app review; the PRD does not mention either.
- Chartmetric "API" (464, 600). Status: **Mis-cited**. The link is a Chartmetric blog post, not API documentation. API availability, plan and cost are **Uncited**.
- Soundcharts API (464, 600). Status: **Uncited**.
- Instagram Reels Graph API content publishing (600). Status: **Cited**. Post-MVP.
- YouTube Shorts Data API v3 `videos.insert` (600). Status: **Cited**. Post-MVP. Note: uploads are quota-limited; not discussed.
- Mixcloud API (600). Status: **Cited**. Mixcloud hosting of full mixes "licensed" (634): **Uncited**.
- The Pudding TikTok base rates (541). Status: **Cited**. The claim "steep short-form base rates" should be checked against the article's actual figures.
- "Fish56Octagon went from hobby clips in 2023 to Glastonbury and Creamfields in 2024" (30). Status: **Uncited** factual claim about a named person. Verify before publication.
- "Most breakouts take 2 to 3 years" (30). Status: **Uncited**.
- "EDC 2027 is effectively out of reach given Insomniac booking lead times" (607). Status: **Uncited**.
- "Insomniac Discovery Project remains an active door" (607). Status: **Uncited**. Verify it exists and is open.
- Account strikes from Gear 1 mashups (634). Status: **Uncited** legal and platform-policy claims. Verify with counsel and TikTok policy.

### 6.7 RunPod

- RTX PRO 6000 at $2.69/h (299, DDL 285). Status: **Uncited**. Check current RunPod pricing.
- Network volumes pinned to a single availability zone (508). Status: **Cited** to RunPod network volume docs. The AZ-pinning claim is the key point; verify.
- Stockout error signals from RunPod GraphQL/REST (508). Status: **Uncited**. Verify the error codes.
- Pod tagging with `wfdj-studio` and tag-based listing (519). Status: **Uncited**. Verify that RunPod pods support tags or labels queryable by the API.
- Pod joining Tailscale as `wfdj-music` (510). Status: **Uncited**. Verify auth key injection method.
- RunPod "Container Env" and `studio` user (144). Status: **Uncited**.

### 6.8 Qwen, vLLM, and agent stack

- Qwen3.8-27B with FP8 and MTP (359, 580). Status: **Uncited**. Model existence, license and weights location need checking.
- vLLM flags `--max-model-len 262144`, `--reasoning-parser qwen3`, `--tool-call-parser qwen3_coder` (580). Status: **Uncited**. Verify each flag against the vLLM version pinned in the image.
- `dsh` / DeepSeek Harness (75, 359). Status: **Uncited**. The harness is not linked; the name implies a third-party project. Verify provenance.
- Jev 1.14 (76, 344-352). Status: **Uncited**. Vendor and model card unknown.
- ScaleDown CDM "Compress/Extract" preserving reasoning accuracy (353). Status: **Uncited**. Product claim.
- Neon AI Gateway (143, 344). Status: **Uncited**. Verify product existence, endpoint and key scoping.

### 6.9 Gemini and Google AI

- `gemini-embedding-2` with Matryoshka 1536 dims, L2-normalized, multimodal audio input (303). Status: **Cited** to Google embeddings docs. The model name and audio input are the claims to verify; DDL uses `gemini-embedding-2-1536` (223) while text uses `gemini-embedding-2` (380).
- Gemini multimodal structured-JSON OCR (463). Status: **Uncited** model choice.

### 6.10 Slack

- Slash commands ack within 3 s; `response_url` expires after 30 minutes or 5 uses (478, 523). Status: **Cited** to Slack docs. Verify limits.
- Socket Mode (73). Status: **Uncited**.

### 6.11 PostgreSQL and pgvector

- `FOR UPDATE SKIP LOCKED` (480-501). Status: **Cited** to PostgreSQL explicit locking doc. Behavior as described is standard.
- HNSW with `m = 16`, `ef_construction = 64` (232). Status: **Uncited** tuning. Standard pgvector defaults; verify for 1536 dims.
- pgvector HNSW on `VECTOR(1536)` (227). Status: **Uncited**. Verify index dimension limits for the Neon-hosted pgvector version.
- Partial unique index on `((1))` `WHERE status IN (...)` (290-291). Status: **Uncited**. Valid in PostgreSQL but unusual. Test the `23505` path.

### 6.12 Tailscale

- Grants syntax (121-137). Status: **Cited** to Tailscale grants docs. Verify the `ip` field form against current grants syntax.

### 6.13 Miscellaneous

- Ubuntu LTS, Node 20+, Hostinger `srv2077148`. Status: internal host facts.
- `ffmpeg` on ttt-ci CPU for 1080x1920 x264 at CRF 18 (457). Status: performance and time not stated. Verify encode time on 4 vCPU.
- `1Password CLI op` injection (473, 554). Status: **Uncited**; standard tool.
- Google "Workspace Shared Drive" requirement vs personal Google accounts (22, 638). Status: internal decision (T8, T9).

---

## 7. Unclear passages needing more depth

1. **Energy Boost rule (390).** Specify whether the +1 case is a key change, whether +1 is already covered by 388, and what transposition applies at +1 (7 or -5 semitones), which is outside the stated ±2.
2. **Camelot "target backing key" (386).** Who selects the target key, and whether it is locked by the brief, by the owned element, or by the library asset. The RAG pre-filter depends on it (312).
3. **Pitch shift vs hard rules (391).** Confirm that the 3-semitone clamp applies to the lead vocal only, and whether the owned-element hook is ever transposed.
4. **Bass classification (394).** Define "bass track" and "energy below 150 Hz". Is it measured on the rendered audio or on the stem metadata? Is the 24 dB/oct HPF at >= 180 Hz applied to the outgoing bass during any crossover, and by which step?
5. **Vocal classification (394).** Is `Vocal_Chop_Owned` (417) a "lead vocal stem" under the single-lead-vocal law? Is `vocal_chop` (206) an owned element type that can coexist with the borrowed vocal?
6. **MIDI validation scope (395).** Define "non-passing tones" and "project scale". Specify whether the scale is derived from `musical_key`, from the template, or from the owned element.
7. **Retry budget for `wfdj-theory-check` (395) and QA (451).** How many rounds does `dsh` get, and what is the fallback?
8. **Stem file format (372, 380, 5.1 line 306).** 44.1 kHz / 24-bit for stems and clips vs 16 kHz mono for embedding staging. Clarify which file is stored and which is only embedded.
9. **Highlight snap rule (380).** Does the snap overwrite the human `song_highlights` value or create a derived copy? Which downbeat is chosen on ties?
10. **Owned element vs official sound vs owned element version (206-207).** Clarify the lifecycle: an element is created, versioned, rendered to a 15-30 s official sound, submitted, and set live. Which row does each Gear 1 clip reference?
11. **Solo window mechanics (429).** Does the 3.69 s solo count the bar boundaries exactly? Is the muting done in REAPER (telemetry) or in the render? QA checks telemetry (450), not audio.
12. **Stats cadence (461-463, 533).** One nightly pull, or separate Display API and OCR cadences? Who runs the nightly rollup if the Display API cron fails?
13. **Saves data gap (461, 211).** How is `save_share_per_view` computed on days without a screenshot? Is it NULL, carried forward, or excluded?
14. **Pop detector thresholds (540).** Define "rolling median" window length. Define "accelerating fan-video velocity" with a number.
15. **Statistical test for `proven` (539).** Define "consistent positive lift", baseline, and test.
16. **Monthly decay (535).** Multiplicative 10% per month or additive? Applied to which confidence field?
17. **`last_activity_at` writer (514).** Which events update it? If job completion does not update it, the 15-min idle timer restarts from an old value.
18. **Extend semantics (514, 281).** After "Extend +20m", what is the new idle deadline? Is the 15-min idle window measured from snooze expiry?
19. **Pod lease when worker hangs (503).** Is there a per-job timeout independent of the heartbeat?
20. **DST behavior (517).** Specify the scheduled action time when 02:00 does not exist, and which of the two 01:45 occurrences starts the drain on fall-back day.
21. **`DRAINING` entry (517, 290).** Specify the transition that sets `DRAINING` at 01:45 and whether it applies to sessions started after 01:45 (they are rejected).
22. **Boot path for `music_make` (425, 507, 244-246).** Specify whether `/music make` (a) inserts a `gpu_sessions` row and waits, (b) queues a `music_make` job and boots, or both.
23. **`auto_boot_gpu` consumer (249).** Name the process that reads this flag.
24. **Pod restart semantics (527).** After `force_0200_cst` at 02:00 with a `running` job, what happens to the partial render on pod disk?
25. **Who writes `generations.status`.** Add a state machine or confirm there is none.
26. **`clip_elements` (207).** Define the table, or delete the reference and state the gate directly on `posts`.
27. **Transfer of render artifacts (431, 456).** Specify the transfer path from pod to ttt-ci or Drive, its trigger, and its failure path.
28. **`wfdj-theory-check` host (384-395).** Pod, ttt-ci, or both.
29. **`dsh` skill loading (426).** `SKILL.md`, `00-safety.md`, `09-wfdj-workflows.md`. Which chapters are loaded by which workflow, and how the 00-09 map is laid out.
30. **Lua bridge (510, 592).** Define the heartbeat file or endpoint, its update frequency, and the readiness condition.
31. **`WFDJ_Transition_Washout.jsfx` and JS Bass Manager (419-420).** Specify the parameter ranges, sample-accurate automation behavior, and who builds and tests the JSFX.
32. **Matchering reference choice (440).** One reference file (`tech_house_ref.wav`) is named. Specify the reference per genre and the per-song override, if any.
33. **Loudness two-pass method (442).** Name the `loudnorm` settings (`linear`, `measured_*`, `print_format`), the true-peak limiter used when `loudnorm` cannot reach target, and the expected failure.
34. **QA gate scope (445-451).** Which master, which step, and what the `qa_report` JSON contains. The owned-solo check result is not in the `qa_report` keys (199).
35. **Workflow B pop trigger (434).** Who triggers the Gear 2 sprint, and whether the 7-14 day clock starts at trigger or at first owned-element render.
36. **Golden Paths (593).** Define the scripted paths #1-#4 and their pass criteria.
37. **`hydration_status` terminal states (166, 367).** Which process writes `hydrated` and which writes `failed`, and whether a re-run resets the status.
38. **Video drop alignment (457).** How the drop bar timestamp is passed from the arrangement to `wfdj-video-prep`. The `generations` row has no drop field (199).
39. **Caption text source (456-457).** Who writes the hook caption (WhisperX on the pod, or a human) and where it is stored.
40. **`camera_broll` location (456).** `WorldFamousDJ/media/camera_broll/` is not a path on any host in the PRD. Specify the storage (Drive, R2, or ttt-ci).
41. **Gemini OCR schema (463).** The JSON schema for extraction, its fields, validation rules, and what happens on a low-confidence read.
42. **Lesson approval identity (534).** `actor_type` and `actor_id` for Approve/Reject. Which Slack user IDs are authorized.
43. **Weekly and monthly LLM jobs (534-535).** Which scheduler runs Claude/Codex, which `job_type` it uses (none exists in 244-246), and its cost and permission envelope.
44. **Human studio nights vs DAW pipeline (626).** Whether the pod runs during human nights and whether Workflow B exports are reviewed in REAPER on the pod or locally.
45. **MVP vs post-MVP boundary (9.5, 600).** Which S-items are needed for Phase 2 (releases) and Phase 1 (daily clips), and whether any S-item is required for MVP acceptance (section 12).
46. **Phase 0 critical path (613).** Which of CP, P, R, A, M items must be green before the first live Official Sound is submitted, and by what date.
47. **Section 10 Phase 2 release criteria (615).** Define "released full original": distributor, ISRC, cover art, and whether this needs S6.
48. **`T11` (515).** Define it or renumber references.
49. **Owner of T1-T10 (656-666).** Which of these are gates for MVP and which are production cutover.
50. **`#wfdj-ingest` (660).** Is it still in use, and what is its replacement for `/review add`?
51. **`dsh` identity (75).** Confirm the harness name and provenance; the expansion "DeepSeek Harness" is not explained.
52. **Gear 1 legal posture (424-431, 634).** Who decides which borrowed stems are acceptable for public posting, and what is the takedown response.
53. **Pod secrets list (144).** Confirm whether the pod receives a Tailscale auth key, a Gemini key (for audio embedding, 380), an HF token (for what purpose), and the RunPod SA or R2 credentials named.
54. **`ttt-ci` slice limits (477-478).** Add `MemoryMax` (or `MemoryHigh` plus OOM policy) to user slices, or narrow the claim "can never OOM-kill".
55. **Run-time limits for ffmpeg on ttt-ci (455-457).** Place `video_prep` in a slice with CPU limits so encodes do not starve the control plane.

---

*Audit complete. Scope: lines 357-666 read in full; lines 1-356 skimmed for cross-references. No other files were edited.*
