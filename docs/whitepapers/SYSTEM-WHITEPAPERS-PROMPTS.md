# World Famous DJ (WFDJ) — System, Software & Service Technical Whitepapers (Agent Perspective)

**Purpose:** Give the WFDJ AI agents complete, ground-truth operational whitepapers for **every software tool, audio plugin, ML model, and cloud service** in the WFDJ stack — written from the **agent's perspective** (exact interfaces, parameters, invariants, failure modes, and recovery procedures).
**Vector Store Target:** Save each completed whitepaper as `docs/whitepapers/WP-XX-<slug>.md` and run `npm run sync:playbooks` on `ttt-ci` to embed into Neon `pgvector`.

---

## Global Whitepaper Template (Prepend to Every Deep Research Run)

```text
Write this technical whitepaper from the perspective of an autonomous AI agent operating inside World Famous DJ (WFDJ v2.1):
- Use `##` H2 sections (600–1,400 words each) for clean ≤ 1,800-token RAG chunking.
- Include: (1) Role in WFDJ Architecture & Security Boundaries, (2) Exact API / CLI / File-Format Contracts & Pinned Version Behavior, (3) Critical Parameters, Defaults & Tuning Knobs, (4) Known Bugs, Linux/Headless Gotchas & Limits, (5) Failure Modes, Error Signatures & Deterministic Recovery Playbook.
- Cite official upstream documentation, release notes, and verified engineering sources.
```

---

## Audio DAW, Plugins & DSP Stack (RunPod Studio Pod)

### `WP-01` — REAPER 7.35 (Headless Linux, `.RPP` Format, ReaScript/Lua, JSFX & `wfdj-reaper-proxy`)
**Target file:** `docs/whitepapers/WP-01-reaper-headless-and-proxy.md`
**Deep Research Prompt:**
> Write a complete agent-perspective technical whitepaper on running **REAPER 7.35** headlessly on Ubuntu 24.04 Linux under `Xvfb` + `Dummy Audio` (`reaperd` UID). Cover: (1) `.RPP` project file structure (tracks, items, takes, envelopes, sends, FX chains, `RENDER_CFG`, `RENDER_TAILFLAG=0` to prevent reverb-tail duration bloat); (2) headless rendering (`reaper -renderproject` vs live ReaScript bridge), eliminating modal dialogs, license file (`reaper-license.rk` `0440`); (3) FX state chunks and `.RPL` preset loading for VST3 plugins; (4) JSFX scripting language (`@init`, `@slider`, `@sample`, `@block`) for custom DSP (`WFDJ_Mono_Sub`, `WFDJ_Transition_Washout`); (5) operating safely through a restricted Unix-socket MCP proxy with path-jail (`O_NOFOLLOW`) and zero arbitrary Lua execution (`F-016`).

### `WP-02` — Surge XT 1.3.4 VST3 (Headless Linux Bass & Synth Engine)
**Target file:** `docs/whitepapers/WP-02-surge-xt-vst3.md`
**Deep Research Prompt:**
> Write an agent-perspective technical whitepaper on **Surge XT 1.3.4 VST3** running headlessly in Linux REAPER. Cover: (1) oscillator algorithms (Classic, Modern, Wavetable, Window, Sine, FM2, FM3, String, Twist, Alias), dual-scene architecture, filters (Vintage Ladder, OB-Xd, K35, Comb, Sample & Hold), and 12 LFOs/MSEGs; (2) `.fxp` patch format, factory & user patch directory layout on Linux, indexing presets with metadata, and loading patches programmatically in REAPER without GUI interaction; (3) key automation parameters (filter cutoff, resonance, wavetable morph, FM depth, macro 1–8) and CPU/polyphony limits; (4) headless Linux gotchas (OpenGL/font dependencies, patch path resolution).

### `WP-03` — Vital 1.5.5 VST3 (Headless Linux Wavetable & Bass Synth)
**Target file:** `docs/whitepapers/WP-03-vital-vst3.md`
**Deep Research Prompt:**
> Write an agent-perspective technical whitepaper on **Vital 1.5.5 VST3** running headlessly in Linux REAPER. Cover: (1) 3 wavetable oscillators + sample oscillator, spectral warp modes (Bend, Sync, Formant, Quantize, Harmonic Stretch, Phase Disperse), dual filters, 8 LFOs/3 Envelopes, 4 Macros, and built-in FX rack (Distortion, Multiband Compressor/OTT, Chorus, Phaser, Flanger); (2) `.vital` JSON preset file format (how presets are structured as readable JSON and can be inspected/generated/loaded); (3) headless Linux VST3 caveats (GPU/OpenGL requirements under Xvfb, login/preset directory behavior, fallback to Surge XT if Vital fails headless init).

### `WP-04` — `sfizz` VST3 & SFZ Instrument Format
**Target file:** `docs/whitepapers/WP-04-sfizz-and-sfz.md`
**Deep Research Prompt:**
> Write an agent-perspective technical whitepaper on **`sfizz` VST3** and the **SFZ v2** open sample-instrument format in headless Linux REAPER. Cover: (1) SFZ opcode architecture (`<global>`, `<group>`, `<region>`, `sample=`, `lokey`/`hikey`/`pitch_keycenter`, `lovel`/`hivel`, `group`/`off_by` choke groups for hi-hats, `ampeg_attack/release`, `loop_mode`); (2) building custom drum kits, one-shot banks, and vocal-chop instruments programmatically as `.sfz` text files; (3) loading `.sfz` files into `sfizz` VST3 via REAPER state chunks/presets and common path-resolution failure modes.

### `WP-05` — LSP Plugins 1.2.21 & Airwindows (Linux Mixing & Mastering DSP)
**Target file:** `docs/whitepapers/WP-05-lsp-plugins-and-airwindows.md`
**Deep Research Prompt:**
> Write an agent-perspective technical whitepaper on **LSP Plugins 1.2.21** (Linux Studio Plugins VST3/LV2) and **Airwindows** open-source plugins in headless Linux REAPER. Cover: (1) key LSP processors for bass music: Parametric Equalizer (stereo & M/S), Sidechain Compressor, Multiband Compressor, Limiter (True Peak / lookahead / ALR), and Loudness/Spectrum analyzers — exact parameter names and ranges; (2) key Airwindows plugins for bass mastering and saturation (ClipOnly2, ADClip7/8, PurestDrive, Console, ToTape, BassKit) and why Airwindows clippers excel before a limiter; (3) headless preset/parameter recall in REAPER and avoiding oversampling latency bugs.

### `WP-06` — Matchering 2.0.6 (Automated Reference Mastering)
**Target file:** `docs/whitepapers/WP-06-matchering.md`
**Deep Research Prompt:**
> Write an agent-perspective technical whitepaper on **Matchering 2.0.6** (Python library). Cover: (1) internal DSP pipeline (RMS matching, FFT spectral/EQ matching, stereo width matching, optional brickwall limiting); (2) why WFDJ runs Matchering with `use_limiter=False` (or premaster-stage matching) and hands off to `Master_Finalize.rpp` for per-lane club LUFS (`-6.5` to `-8.8`) and streaming (`-14 LUFS`) limiting; (3) input requirements (sample rate, bit depth, reference track selection from R2 `media/references/`), memory/CPU usage, and failure modes (reference-target mismatch causing harsh highs or boomy sub).

---

## Audio ML, Separation, Analysis & Video Stack

### `WP-07` — BS-RoFormer & Demucs (`htdemucs_ft`) Audio Source Separation
**Target file:** `docs/whitepapers/WP-07-bs-roformer-and-demucs.md`
**Deep Research Prompt:**
> Write an agent-perspective technical whitepaper on **BS-RoFormer** (Band-Split RoFormer) and **Demucs (`htdemucs_ft`)** running in CUDA subprocesses on an RTX PRO 6000 alongside vLLM. Cover: (1) model architectures, SDR benchmarks, and why WFDJ pairs BS-RoFormer (state-of-the-art vocal/instrumental separation) with `htdemucs_ft` (4-stem drums/bass/other/vocals); (2) VRAM footprint (fitting safely inside remaining ~19 GB VRAM while vLLM holds 80%), chunking/overlap parameters, and mandatory subprocess isolation so PyTorch releases GPU memory cleanly; (3) stem artifacts, combining `bass+other` for distorted mid-bass `inst_storage_uri`, and failure/OOM recovery.

### `WP-08` — Music Analysis Stack (`allin1`, `librosa`, BTC Chords, WhisperX)
**Target file:** `docs/whitepapers/WP-08-music-analysis-stack.md`
**Deep Research Prompt:**
> Write an agent-perspective technical whitepaper on WFDJ's deconstruction analysis stack: **`allin1`** (beat/downbeat/BPM/section segmentation), **`librosa`** (`estimate_tuning` + CQT key detection), **BTC** (Bidirectional Transformer for Chord Recognition), and **WhisperX** (forced word-level lyric alignment). Cover: (1) exact outputs, confidence scores, and JSON schemas; (2) bass-music edge cases: half-time vs double-time BPM ambiguity (`70` vs `140 BPM`), sub-bass drop detection heuristics (`<120 Hz` energy jump + kick onset density), unpitched drum/FX Camelot exemptions, and `2–5 ms` pre-transient beat-snapped FLAC slicing; (3) WhisperX `.ass` kinetic caption generation for short-form video.

### `WP-09` — FFmpeg 6/7, `ffprobe`, `libass` & `sox`
**Target file:** `docs/whitepapers/WP-09-ffmpeg-ffprobe-libass.md`
**Deep Research Prompt:**
> Write an agent-perspective technical whitepaper on **FFmpeg 6/7**, **`ffprobe`**, **`libass`**, and **`sox`** across both `ttt-ci` and RunPod. Cover: (1) `ffprobe` JSON lossless validation (WAV/AIFF/FLAC, `>= 44.1 kHz`, `>= 16-bit` or `pcm_f32le`, mono/stereo, duration checks); (2) audio metering via `ebur128` (`loudnorm` 2-pass, integrated/short-term LUFS, true peak), `astats`, `silencedetect`, and `sox` resampling/fades; (3) vertical `1080x1920` (R2) and compact `720x1280` (Slack preview) `video_prep` filtergraphs: drop-aligned `action_ms` b-roll cuts, safe `drawtext=textfile=...:expansion=none`, WhisperX `ass=` kinetic captions, and safe-zone box (`90,300,840,1000`); (4) common shell/escaping pitfalls and `-nostdin` safety.

---

## AI Inference, RAG & Decision Stack

### `WP-10` — vLLM 0.17.1, Qwen3.8-27B-FP8 & `@deepseek-ai/dsh`
**Target file:** `docs/whitepapers/WP-10-vllm-qwen-and-dsh.md`
**Deep Research Prompt:**
> Write an agent-perspective technical whitepaper on **vLLM 0.17.1** serving **`Qwen/Qwen3.8-27B-FP8`** on an RTX PRO 6000 Blackwell (96 GB VRAM) with **`@deepseek-ai/dsh`** as the agent harness. Cover: (1) exact vLLM launch flags (`--max-model-len 262144`, `--gpu-memory-utilization 0.80`, `--tool-call-parser qwen3_coder`, MTP=3 speculative decoding, `127.0.0.1:8000` loopback-only binding, per-session `VLLM_API_KEY`); (2) persistent `/workspace/hf`, `/workspace/cache/vllm`, and `/workspace/cache/inductor` caches to keep cold boot `<= 300 s`, plus 128-token warmup decode tok/s verification; (3) `@deepseek-ai/dsh` locked profile disabling all native bash/fs tools so the agent can ONLY call `wfdj-reaper-proxy` MCP; (4) failure recovery (non-MTP fallback, KV-cache OOM, tool-parser errors).

### `WP-11` — Neon Postgres 18 & `pgvector 0.8.7`
**Target file:** `docs/whitepapers/WP-11-neon-postgres-and-pgvector.md`
**Deep Research Prompt:**
> Write an agent-perspective technical whitepaper on **Neon Postgres 18** + **`pgvector 0.8.7`** as WFDJ's single source of truth and vector database. Cover: (1) pooled (`-pooler` PgBouncer transaction mode) vs direct endpoints (migrations, `pg_dump --enable-row-security`); (2) `pgvector 0.8.7` HNSW indexing (`m=16`, `ef_construction=64`, `hnsw.iterative_scan=relaxed_order`, `ef_search=100`), 1536-dim cosine similarity, and hybrid RRF fusion with `tsvector` GIN (`search_tsv_simple`); (3) `FOR UPDATE SKIP LOCKED` durable job queues, lease TTLs, and never holding transactions open across external HTTP calls; (4) 3-role least-privilege security (`wfdj_app`, `wfdj_music`, `wfdj_readonly`), RLS policies, append-only triggers, branching, and PITR.

### `WP-16` — Google Gemini API (`gemini-embedding-2` & `gemini-3-flash-preview` Vision OCR)
**Target file:** `docs/whitepapers/WP-16-google-gemini-api.md`
**Deep Research Prompt:**
> Write an agent-perspective technical whitepaper on **Google Gemini API** (`generativelanguage.googleapis.com/v1beta` with scoped GCP API key) as used by `wfdj-worker`. Cover: (1) `gemini-embedding-2` multimodal text + audio (`audio/wav` inline base64) embeddings with `outputDimensionality: 1536` and L2 normalization; (2) `gemini-3-flash-preview` structured JSON Vision OCR for TikTok/Instagram post & Official Sound stat screenshots (`K`/`M` rounding, validation); (3) rate limits, retry/backoff, split-transaction (`TX1 pending → HTTP → TX2 ready`) pattern, and paid-tier data-privacy guarantees.

### `WP-17` — Neon AI Gateway & Jev 1.14 Decision Model
**Target file:** `docs/whitepapers/WP-17-neon-ai-gateway-and-jev.md`
**Deep Research Prompt:**
> Write an agent-perspective technical whitepaper on **Neon AI Gateway** and the **Jev 1.14** decision model (`typesafeai-jev-1-14-0`). Cover: (1) `score`, `noul`, and `choice` structured question schemas, `<24K` token state cap, `4 s` timeout + 1 retry; (2) WFDJ's 4 decision sites: sequential `J1` RAG rerank → top 8 → `J2` answerability gate, `J4` experiment fit, and `J8` independent 1-second tool-gate loop; (3) fail-closed security on `J8` vs graceful degradation (`JEV_ENABLED=false`, curator override buttons, RRF fallback) on outages; (4) `decision_log` and `decision_outcomes` reward tracking.

---

## Cloud, Networking, Control Plane & Security Stack

### `WP-12` — Cloudflare R2 & S3 Presigned URLs
**Target file:** `docs/whitepapers/WP-12-cloudflare-r2.md`
**Deep Research Prompt:**
> Write an agent-perspective technical whitepaper on **Cloudflare R2** as WFDJ's primary `MediaStore`. Cover: (1) dual-bucket isolation (`wfdj-media` for masters/stems/clips/references vs `wfdj-private` for `age`-encrypted DB backups and training datasets); (2) SigV4 S3-compatible presigned `PUT`/`GET` URLs (15-min hydration links, short-lived pod transfer URLs) enabling zero standing media credentials on RunPod or `wfdj-bot`; (3) zero egress fees, multipart upload limits, SHA-256 content-addressable naming, lifecycle/cache pruning, and error/retry behavior.

### `WP-13` — RunPod REST v2, RTX PRO 6000 Blackwell & 5-Layer Billing Guards
**Target file:** `docs/whitepapers/WP-13-runpod-v2-and-billing-guards.md`
**Deep Research Prompt:**
> Write an agent-perspective technical whitepaper on **RunPod REST v2** + **RTX PRO 6000 Blackwell** (Secure Cloud) + **`runpodctl`**. Cover: (1) REST v2 pod lifecycle (`POST /pods`, `GET /pods`, tags, `action: terminate`, 404 termination verification, adopt-by-name `wfdj-studio-{id[:8]}`), empty `ports` (Tailscale-only), and Network Volume attachment; (2) GPU stock-out retries (`30/60/120 s` backoff + Workstation fallback with per-GPU hourly rate lookup) and `RUNPOD_PROVISION_TIMEOUT_SEC=420`; (3) WFDJ's 5-layer billing defense (Watchdog idle/hard-cap/nightly DST-safe drain, 60 s orphan reconciler, `$25/day` & `$300/mo` live-accrued budget caps, root `wfdj-pod-guard.sh` calling `runpodctl remove pod`, `$60` prepaid ceiling with auto-reload OFF).

### `WP-14` — Tailscale ACLs, Grants, SSH Check Mode & Ephemeral OAuth Nodes
**Target file:** `docs/whitepapers/WP-14-tailscale-zero-trust.md`
**Deep Research Prompt:**
> Write an agent-perspective technical whitepaper on **Tailscale** zero-trust networking in WFDJ (`heliumsolutions.io`). Cover: (1) HuJSON policy structure (`groups`, `tagOwners`, `grants`, `ssh` with `check` mode); (2) WFDJ's security invariants (`tag:wfdj-control` is NOT a `tagOwner` of `tag:wfdj-studio`, zero `:8000` grant, Grayson restricted to Linux user `grayson` on `ttt-ci` only); (3) OAuth client minting single-use ephemeral tagged auth keys (`tag:wfdj-studio`) for RunPod pods running `tailscaled --tun=userspace-networking` + `tailscale up --ssh`; (4) failure modes (expired check sessions, stale nodes, OAuth scope errors).

### `WP-15` — Slack Bolt (Socket Mode), Block Kit, Modals & Webhooks
**Target file:** `docs/whitepapers/WP-15-slack-bolt-socket-mode.md`
**Deep Research Prompt:**
> Write an agent-perspective technical whitepaper on **Slack Bolt (`@slack/bolt` v4)** in **Socket Mode** for WFDJ. Cover: (1) why Socket Mode (`xapp-` `connections:write` + `xoxb-`) eliminates inbound HTTP ports on `ttt-ci`; (2) strict 3-second ack budget (ack first, enqueue Neon job, coalesce `chat.update` every 3 s), `SLACK_TEAM_ID` & user-ID AuthZ enforcement (`curator` vs `collaborator`); (3) Block Kit interactive cards, 10-field modal `views.open` / `views.submit` validation, ephemeral vs thread replies, and Slack Free 5 GB file-cap protection (presigned R2 links + compact 720p previews); (4) Incoming Webhook fallback (`#wfdj-alerts`) when Neon or Socket Mode is down.

### `WP-18` — 1Password CLI (`op`), `systemd`, `ufw`, `age` & Healthchecks.io
**Target file:** `docs/whitepapers/WP-18-control-plane-security-and-ops.md`
**Deep Research Prompt:**
> Write an agent-perspective technical whitepaper on the `ttt-ci` Linux control-plane ops stack. Cover: (1) 1Password CLI (`op`) headless read-only Service Account (`/root/.config/op/token` `0600`) + static `/usr/local/sbin/wfdj-render-env` partitioning secrets into 4 least-privilege `0600 root:root` env files (`bot.env`, `worker.env`, `watchdog.env`, `alert.env`); (2) 3-UID `systemd` isolation (`wfdj-bot`, `wfdj-worker`, `wfdj-watchdog`), `wfdj.slice` memory cgroups, `SIGTERM` 50 s graceful drain, `OnFailure=wfdj-alert@%n.service`; (3) `ufw` Tailscale-only lockdown; (4) `age` asymmetric encryption (`BACKUP_AGE_PUBLIC_KEY` only on server, secret key in 1Password only) for nightly `pg_dump` backups; (5) Healthchecks.io dead-man switch (`2 min` period / `5 min` grace → Email + `#wfdj-alerts`).
