# Studio to Main Stage: AI DJ System PRD

Nov 29, 2026 · Bryson Stevens · Partners: Bryson (curator) + Grayson (collaborator)

**Locked decisions** live in [`docs/ADR.md`](docs/ADR.md). Where this PRD and the ADR conflict, the ADR wins.

**Build blockers:** do not implement happy path until Phase −1 / 0.5 closes — [`docs/gap-audit-final.md`](docs/gap-audit-final.md). Locked names/IDs: [`docs/canonical-names.md`](docs/canonical-names.md).

Supporting detail: [`docs/agent-daw-manual.md`](docs/agent-daw-manual.md), [`docs/jev-decisions.md`](docs/jev-decisions.md), [`docs/learning-and-ledger.md`](docs/learning-and-ledger.md), [`docs/rag-embeddings.md`](docs/rag-embeddings.md), [`docs/progression-pipeline.md`](docs/progression-pipeline.md), [`docs/runpod-ops.md`](docs/runpod-ops.md), [`docs/ttt-ci-bootstrap.md`](docs/ttt-ci-bootstrap.md), [`docs/music-brain-spec.md`](docs/music-brain-spec.md), [`docs/slack-ops.md`](docs/slack-ops.md), [`docs/tailscale-acl.md`](docs/tailscale-acl.md), [`docs/neon-ai-gateway.md`](docs/neon-ai-gateway.md), [`docs/impl-plan.md`](docs/impl-plan.md).

---

## Goal and bottom line

**Goal: go from studio to a Texas festival stage or a sold-out DFW headline show by December 2027, with an EDC stage in 2028 as the stretch**, with an AI music brain that makes viral clips, mixes and original songs across every genre, and gets smarter with every post.

Everything in this system exists to serve that goal. The plan runs in two gears:

- **Gear 1, attention:** mashups, drop reveals and curated requests across country, pop, hip-hop, Latin, rock and EDM, posted 2 to 3 times a day with you on camera as master curator. These borrow other artists' songs, so they build followers but can't be released.
- **Gear 2, ownership:** every clip carries one element you own (a hook, vocal chop, bassline or signature sound). When a clip pops, that element becomes a full original track within 1 to 2 weeks, gets released, and becomes your own TikTok sound. Fans make videos with it, and the loop repeats.

**The key rule for Gear 2:** TikTok credits fan videos to your sound only from the moment your official sound exists. Earlier views don't transfer, per [FUGA's distributor docs](https://support.fuga.com/hc/en-us/articles/48758184000020-Managing-TikTok-Pre-Release-Campaigns-Official-Sounds-and-Manual-Matching). So each original element is released as a short official sound before its clips go out, and every clip gives your element a few seconds alone. Otherwise the clip gets credited to the borrowed song.

The brain sits underneath both gears. It starts on day one knowing music theory, sound theory and every genre's rules, then learns from your (and Grayson's) Slack grades and from what owned-sound fan videos and saves/shares actually show.

**Honest odds:** a main stage in under a year is possible but rare. Fish56Octagon went from hobby clips in 2023 to Glastonbury and Creamfields in 2024. Most breakouts take 2 to 3 years. The system's job is to run more high-quality shots per week than any human could, so you have more chances at the one breakout that changes the timeline.

---

## The flywheel

The whole system is one loop that never stops. Clips earn attention, winners become releases you own, and your released sounds come back as fan videos that start the next round. The brain watches every step and gets sharper each cycle.

```
  [WFDJ Review playlist / Slack /review add]
           ↓
  [ingest song] → [Slack rubric: score + drops/sounds + mix notes + why]
           ↓
  [save library_assets + index] ——→ later: [/music make uses library]
           ↓
  [grade candidates] → [pop / double-down] → [release] → [owned sound + fan videos]
           |                                                      |
           +---------- brain lessons / Neon <---------------------+
```

**Progression (day one):** Shared review playlist → Slack score → **library** (assets + mix setup in Neon) → separate `/music make`. Spec: [`docs/progression-pipeline.md`](docs/progression-pipeline.md).

Learning flows into Neon (source of truth). Results shape the next clips and the next original track. Exploration (~15–20% labeled experiments) keeps the loop honest.

---

## Users and access (MVP)

| Role | Who | How they work |
| --- | --- | --- |
| Curator | Bryson | Slack grades, accept/reject, lesson approval, TikTok tap-to-publish, studio nights |
| Collaborator | Grayson | Adds songs via Slack `/review add`; grades + library notes; same rubric |
| Ops agents | Claude + Codex on **ttt-ci** | Ranking helpers, system/recursive ops, infra (remotes for Bryson + Grayson) |
| Music agent | **Qwen3.8-27B** in **DeepSeek Harness (`dsh`)** on RunPod PRO 6000 | dsh = skills/tools loop; vLLM = weights; REAPER = DAW tools |

**Access (MVP):** Tailscale **grants/ACL** ([`docs/tailscale-acl.md`](docs/tailscale-acl.md)) + Slack workspace membership. No Clerk, no public auth product. Grayson uses **Slack slash commands only** for the music GPU (`/music start|stop|status|make`) — no studio Tailscale SSH or `:8000`.

**Non-goals (MVP):** custom chat infra, mandatory curator native app, public crowd-judge page, Clerk auth, mixing curator and crowd labels in training extracts, always-on music GPU, requiring non-technical users to open RunPod UI.

---

## The music brain

Seven memory layers in **Neon Postgres**. Vectors via Google **`gemini-embedding-2`** (multimodal) into **pgvector** + BM25/RRF + `embedding_registry` citations. **No Qdrant by default.** Full design: [`docs/rag-embeddings.md`](docs/rag-embeddings.md), [`docs/music-brain-spec.md`](docs/music-brain-spec.md).

**What each layer stores**

| Layer | Key tables | Changes how |
| --- | --- | --- |
| Theory rules | `rules` with check functions, platform loudness targets | Hard rules never; soft starting points only through approved lessons |
| Genre map | `genres`, `genre_cards`, `genre_bridges`, drum patterns | Nightly from analyzed library |
| Song knowledge | `songs` (+ `progression_status`), analysis children, `song_highlights` (human best moments) | Playlist/`/review add` ingest; re-analyze when models improve |
| Taste memory | `feedback_events` (+ `why_picked`, highlights), accept/reject; taste model versions | Every Slack grade |
| Performance memory | `posts`, `post_stat_snapshots`, `post_scores`, experiments | Nightly, append-only snapshots |
| Lessons | `lessons`, `lesson_evidence` — statement, scope, confidence, status | Weekly; you approve |
| Decision log | `decision_log`, `decision_outcomes`, `planning_sessions` | Every plan, append-only |

`embedding_registry` stores vector metadata with **FK citations** into source rows (true RAG). `owned_elements` (+ versions), `official_sounds`, `clip_elements`, `releases`, and `signature`-ready fields support Gear 2 even before a signature sound is locked.

**The recursive loop** (logging alone ≠ learning — outcomes must link back)

1. **Every action:** grades, picks, plans → `feedback_events`, `decision_log`, `collab_events`.  
2. **Close the loop:** grades/post scores → `decision_outcomes` + `lesson_applications`.  
3. **Nightly:** stats → `post_scores`; confidence hygiene; cost/ops rollups.  
4. **Weekly:** ≤5 lesson proposals with evidence → Slack approve → `learning_events` + RAG embed.  
5. **Monthly:** contradictions, decay, retire stale, challenge proven lessons.  
6. **Next act retrieves** proven lessons + `library_assets` + **active goals/work** before making.

**Work ledger:** goals, initiatives, work items, blockers, Sunday `/checkin` — humans and agents always know what we’re working on. Full gap list: [`docs/learning-and-ledger.md`](docs/learning-and-ledger.md).

**Guards so it doesn't learn from luck**

- A lesson needs N posts per variant (default ≥8) and the same result in two separate weeks before proven.
- No lesson without evidence. Confidence decays unless reconfirmed.
- ~15–20% of output is labeled **exploration**; excluded from lesson proof until N is met.
- Source-song popularity, trends, post time and follower count are recorded so trend lift isn't credited to your transition.
- **Curator vs crowd never mixed** in training extracts (`actor_type`). Crowd signals are deferred; day-one publish gate is **Slack/curator (and collaborator) grades only**.

Honest constraint: at 15–25 posts a week, the brain can prove only a handful of lessons a month. Still faster than gut alone.

---

## Architecture (locked stack)

```
Slack  (/music start|stop|make  + ingest/grades)
        │
        v
  ttt-ci (always-on, Tailscale) ── bot + Neon queue + idle_watchdog
        │                         └── Claude Code + Codex remotes (Bryson + Grayson)
        ├── Neon Postgres (+ pgvector, PITR)
        ├── Google Drive  WorldFamousDJ/media, datasets/v…
        └── RunPod PRO 6000 (on-demand) ── Qwen3.8-27B FP8 + MTP ≥256K
              + host RAM for studio/audio tools
```

| Concern | Decision |
| --- | --- |
| Database | Neon Postgres, PITR backups, personal ownership |
| AI Gateway | **Neon AI Gateway** — universal cloud LLM/decision entry (Jev + ops models) — [`neon-ai-gateway.md`](docs/neon-ai-gateway.md) |
| Neon MCP | Agents manage Neon DB/schema via `mcp.neon.tech` — **not** a substitute for AI Gateway |
| Media | Local disk + Google Drive (`WorldFamousDJ/media`, `datasets/v…`) |
| Embeddings | Google **`gemini-embedding-2`** multimodal @ **1536** (text, image, audio, PDF, video) |
| Decision model | **Jev 1.14** via Gateway — rerank, answerability, route, GPU/tool gate, explore/exploit; protects small Qwen — [`jev-decisions.md`](docs/jev-decisions.md) |
| CDMs (ScaleDown) | Phase 1 Compress/Extract for long Slack/PDF/tool blobs (Jev-like tasks, different vendor) |
| Vector store | Neon pgvector + hybrid + **Jev** (+ optional CDM compress) — [`rag-embeddings.md`](docs/rag-embeddings.md) |
| Qdrant | Deferred (scale pain or fingerprint matcher only) |
| Always-on | **ttt-ci** after TTT/CI removed — Slack, queue, watchdog, Claude/Codex remotes |
| Music GPU | RunPod **RTX PRO 6000** on-demand (~$2.69/hr Secure) |
| Music model | **Qwen3.8-27B official FP8 + MTP**, context **≥256K**, target **≥100 tok/s** |
| Grayson UX | Slack `/music …` only — no RunPod console |
| Idle billing | **20 min** idle auto-stop; 5 min warn; 4 h hard cap; no overnight GPU |
| Audio leaving machine | **Allowed** |
| Claude + Codex | Ranking + system/recursive ops on ttt-ci (not music make/mix) |
| Commercial music | Dual-track: research OK for learning; releases commercial-clear only |
| Fine-tune packages | Neon exports → versioned Drive manifests |
| Secrets | 1Password vault `WorldFamousDJ` → `/etc/wfdj/env` (mode 0640); GitHub for deploy |
| Cache (MVP) | **No Redis** — Neon + `/var/cache/wfdj` TTLs + RunPod network volume for weights |
| Process model | systemd: `wfdj-bot`, `wfdj-worker`, `wfdj-watchdog` as user `wfdj` |
| TikTok | Manual tap; agent prepares draft/caption in Slack |

**RunPod automation (must build):** see [`docs/runpod-ops.md`](docs/runpod-ops.md) — `runpod_client`, pod template, network volume, Neon `gpu_sessions`, idle watchdog, health gate, slash commands, acceptance criteria.

**Control-plane bootstrap (must build):** see [`docs/ttt-ci-bootstrap.md`](docs/ttt-ci-bootstrap.md) — host wipe, packages, users/paths, secrets map, systemd, caching TTLs, Drive SA, deploy runbook, ops alerts (**CP1–CP10**).

**Progression pipeline (must build):** see [`docs/progression-pipeline.md`](docs/progression-pipeline.md) — `WFDJ Review` / `/review add` → rubric → **library_assets** → separate `/music make` (**P1–P10**).

**True RAG (must build):** see [`docs/rag-embeddings.md`](docs/rag-embeddings.md) — Google **`gemini-embedding-2`** → Neon → **Jev rerank** (**E1–E9**); Qdrant not default.

**Neon AI Gateway + MCP:** see [`docs/neon-ai-gateway.md`](docs/neon-ai-gateway.md) — Gateway = universal cloud-model API; Neon MCP = DB agent tools. Music Qwen stays on-pod vLLM.

**Access + CLI wiring + impl plan:** see [`docs/access-and-cli-profiles.md`](docs/access-and-cli-profiles.md) (OS users, agent identities, CLI-Anything rewrite), [`docs/tailscale-acl.md`](docs/tailscale-acl.md) (network ACL via Tailscale grants), and [`docs/impl-plan.md`](docs/impl-plan.md) (Phases 0–10).

**Jev + CDMs:** see [`docs/jev-decisions.md`](docs/jev-decisions.md) — deep placement map (RAG, GPU gates, library, music-loop recipes, learning/work). **Jev MVP**; ScaleDown CDM Compress/Extract Phase 1. Generation stays Qwen/Claude; humans own final grades.

**Agent DAW (day 1):** see [`docs/agent-daw-manual.md`](docs/agent-daw-manual.md) — **DeepSeek Harness** runs the music agent (skills/tools/scripts); Qwen served by vLLM; REAPER via CLI/MCP plugins + Agent Manual skills. We author DAW content; we don’t reinvent the agent loop. GUI-click agents rejected.

**Learning + work ledger (must build):** see [`docs/learning-and-ledger.md`](docs/learning-and-ledger.md) — close recursive loop + goals/work/blockers + related registers (**L1–L10**).

Details and rationale: [`docs/ADR.md`](docs/ADR.md).

---

## Progression pipeline (product PRD addendum)

### Problem
Capture and create got tangled. Correct split: **(A) rubric builds the library** (drops, sounds, mix setup, per-song state in Neon); **(B) `/music make` later uses that library.** Also: **one** Artist Pro + playlist **`WFDJ Review`** (SoundCloud has no collab playlists—Grayson adds via Slack, bot writes to the playlist).

### Required behaviors

1. **Capture** — New track on **`WFDJ Review`** *or* Slack `/review add` / paste.  
2. **Review** — Rubric card to both (no GPU).  
3. **Score → library** — Why + moments (drops/sounds) + **mix setup notes** → `library_assets` + song state.  
4. **Index** — Embed song + assets; status `in_library`.  
5. **Create (separate)** — Only `/music make` starts RunPod and reads the library.  
6. **One Pro** — DJ/release account owns playlist + API app.

### Components (P1–P10)

| ID | Component | Done when |
| --- | --- | --- |
| P1 | Schema: playlist tracks, highlights, library_assets | Migration `0010` |
| P2 | `/review add` + paste → rubric modal | Grayson adds without Pro login |
| P3 | Accept → library_assets + mix_setup + index | Library queryable |
| P4 | `/review status` | Counts match Neon |
| P5–P6 | One Pro OAuth + poll `WFDJ Review` | Playlist track → Slack |
| P7 | Bot add-to-playlist on `/review add` | Track lands on SC playlist |
| P8 | `/music make` RAG over library_assets | Makes cite asset ids |
| P9 | Clip moment audio when allowed | Asset has media path |
| P10 | Reject hygiene | Negatives logged; no promote |

---

## Control-plane bootstrap (technical PRD addendum)

### Problem
Standing up ttt-ci is not “install Node.” Gaps that would block a same-day cutover: where keys live, what software is allowed on the box, how temp files and model weights are cached, how services survive reboot, and how we avoid filling a small VPS disk.

### Locked micro-decisions

1. **Secrets:** 1Password `WorldFamousDJ` is SoR → inject to `/etc/wfdj/env` + Drive SA at `/etc/wfdj/gdrive-sa.json`. Never commit.  
2. **No Redis / no Docker on ttt-ci (MVP)** — Neon queue + filesystem cache; GPU Docker stays on RunPod.  
3. **Cache:** Slack files + export scratch under `/var/cache/wfdj` with TTL cron; Qwen weights only on RunPod network volume.  
4. **Services:** systemd trio under user `wfdj`; humans `bryson`/`grayson` for Claude/Codex remotes.  
5. **Inbound:** Socket Mode (outbound); Tailscale SSH only.  
6. **Alerts:** `#wfdj-ops` for crash loops, idle kills, disk pressure, secret rotation.

### Components (CP1–CP10)

| ID | Component | Done when |
| --- | --- | --- |
| CP1 | Host wipe + package baseline | TTT gone; Node 20 + git/psql/tmux/CLIs |
| CP2 | Users + disk layout | `/opt/wfdj`, `/etc/wfdj`, `/var/{lib,cache}/wfdj` |
| CP3 | 1Password → env inject | Bot starts without repo `.env` |
| CP4 | systemd bot/worker/watchdog | Survive reboot |
| CP5 | Cache TTL cron | Week of Slack files cannot fill root |
| CP6 | Drive SA upload path | Media on Drive; path in Neon |
| CP7 | Deploy runbook | pull → build → restart |
| CP8 | Ops alerts | Failures visible in Slack |
| CP9 | Secret rotation runbook | Practiced once |
| CP10 | Journal/disk hygiene | logrotate + cache caps |

Full paths, package list, credential table: [`docs/ttt-ci-bootstrap.md`](docs/ttt-ci-bootstrap.md).

---

## Music studio automation (technical PRD addendum)

### Problem
Bryson is technical; Grayson is not. Music GPU is expensive (PRO 6000). The system must be **one slash command to start**, **fully callable from ttt-ci**, and **impossible to leave billing overnight by accident**.

### Required behaviors

1. **`/music start`** — ttt-ci calls RunPod API → boots PRO 6000 template → waits until vLLM health OK → Slack “Studio is ON ✅ (GPU billing)”.  
2. **`/music make [brief]`** — if OFF, start first; run Qwen agent job; post candidate to Slack; refresh activity timestamp.  
3. **`/music stop`** — stop compute immediately; Slack “Studio is OFF ✅”.  
4. **`/music status`** — ON/OFF, uptime, minutes until idle stop.  
5. **Idle watchdog** — no jobs / no `/music extend` for **20 minutes** → auto-stop + notify.  
6. **Hard cap** — **4 hours** max continuous GPU session.  
7. **Idempotent start** — already ON → friendly “Already on”.  
8. **Stock failure** — clear Slack error + retry guidance; never silent.

### Components to implement (build backlog)

| ID | Component | Done when |
| --- | --- | --- |
| R1 | RunPod API client on ttt-ci | start/stop/status against real account |
| R2 | Pod template (vLLM FP8+MTP, 256K) | `/v1/chat/completions` works after boot |
| R3 | Network volume for weights | second start skips full re-download |
| R4 | Neon `gpu_sessions` + job linkage | every start/stop/idle reason stored |
| R5 | Slack `/music` command group | Grayson can run start→make→stop alone |
| R6 | Idle + hard-cap watchdog | overnight idle cannot keep GPU on |
| R7 | Music→pod client (logical proxy) | Worker reaches pod `:8000` only when session ON; not a 4th systemd unit |

### Acceptance (product)

- Grayson, with only Slack, can start studio, request a make, receive a candidate, and stop — without Bryson on RunPod.  
- Leaving Slack idle >20 minutes with an empty queue turns GPU off and announces it.  
- Neon shows session history for cost review.

---

## Open inputs and trend radar

The brain listens to three inputs over time: your ear (Slack), the crowd's ear (deferred), and what is happening in music right now.

**1. Slack critique pipeline (day one)**

- Post a song / file / URL in Slack → ingest → bot returns rubric → Bryson/Grayson grade → rows in Neon as `feedback_events` with `actor_type`.
- Rubric day one: hook strength, dancefloor energy, brand/signature fit, release-ready?, 1–5 overall, free-text note, accept/reject.
- Ops doc: [`docs/slack-ops.md`](docs/slack-ops.md).

**2. Public crowd judge — deferred**

- Public “judge the drop” page, judge reputation, and 50/50 crowd gate are **not** MVP. Schema may stub `judges` / related tables; no product work until enough curator-graded data exists.
- When reintroduced: separate models, never mix `actor_type` in training extracts; early crowd confidence starts low.

**3. Trend radar (scale)**

- Charts and trends across genres; fit scoring; shopping list you approve; audio analyzed for owned/licensed material. Can stub early; not required for MVP loop.

**Day-one publish gate:** Slack/curator (+ collaborator) grades only until enough data. Soften dual-gate language: no mandatory 50/50 crowd clearance on day one.

---

## Day-one knowledge: theory, sound and every genre

On day one expertise comes from code and data, not from an AI's guesses. Theory code is right every time on keys, chords, tempo and loudness. Specialist tools hear the music; the theory engine checks decisions; Claude/Codex reason over verified facts (no requirement that audio stay on-box).

**Music and sound theory engine**

| Component | Pick | License | Impact | Effort |
| --- | --- | --- | --- | --- |
| Keys, scales, chords, Roman numerals, voice leading | [music21](https://music21.readthedocs.io/en/latest/about/about.html) | BSD or LGPL | H | L |
| Harmonic mixing (Camelot wheel) | Custom module on music21 | Own | H | L |
| Loudness targets per platform | pyloudnorm or ffmpeg (ITU BS.1770); [Spotify: -14 LUFS, -1 dBTP](https://support.spotify.com/artists/article/loudness-normalization/) | MIT / LGPL | H | L |
| Frequency clash checker | Custom: per-band overlap between stems | Own | H | M |
| Hook scorer | Custom: melodic contour, interval surprise, repetition, tempo | Own | H | M |
| Rules registry and validator | Every rule as a row plus a check function; runs on every plan before render | Own | H | M |

**Hard rules the feedback loop can never change:** key and chord math, compatible key moves, transitions on 4, 8, 16 or 32 bar boundaries, one bassline and one lead vocal at a time, platform loudness targets, mono low end, and the tempo bridges (1:1, 2:1, 3:2, 4:3).

**Soft starting points the loop can tune:** how far to stretch tempo and pitch, the mix frequency map per genre, tension and release moves, and hook traits from [earworm research](https://www.apa.org/news/press/releases/2016/11/earworms).

**Hearing every genre**

| Task | Pick | License | Impact | Effort |
| --- | --- | --- | --- | --- |
| Chords | [BTC](https://github.com/jayg996/BTC-ISMIR19) on the harmonic stems | MIT | H | L |
| Vocal melody | [RMVPE](https://github.com/Dream-High/RMVPE) | Apache 2.0 | H | L |
| Lyrics with word timing | [Whisper large-v3-turbo](https://huggingface.co/openai/whisper-large-v3-turbo) + [WhisperX](https://github.com/m-bain/whisperX) | MIT / BSD-2 | H | L |
| Genre/style (prototype) | [Essentia models](https://essentia.upf.edu/models.html) | Non-commercial | H | L |
| Commercial-safe tags | [LAION CLAP music](https://huggingface.co/laion/larger_clap_music) + own probes | Apache 2.0 | M | M |

Every fact stores a confidence score. Expect weaker results on Latin, hip-hop and country until your library is measured.

**Genre knowledge:** one card per genre/style (Discogs-keyed): tempo, meter, structure, chords, drums, instruments, vocals, mix targets, hook placement. Day-one drafts at low confidence; your library overrides after ~50 songs. Cross-genre bridges store win rates.

**License rule:** research models OK for learning; releases only from commercial-clear tools (or licensed Essentia). Provenance on every generated asset.

---

## What gets built

### MVP (ship first)

Slack ingest → rubric grade → Neon store → one generate loop → stats back to Slack. **ttt-ci** hosts bot + queue + watchdog; secrets via 1Password→`/etc/wfdj/env`; media staging + Drive. Curator grades only for publish.

| # | Component | What it does |
| --- | --- | --- |
| M0 | ttt-ci bootstrap | CP1–CP10: secrets, systemd, cache, Drive SA ([bootstrap](docs/ttt-ci-bootstrap.md)) |
| M1 | Neon music brain | Schema through `0012` (learning + work ledger) |
| M2 | Progression + library | Playlist/`/review add` → score → `library_assets` ([pipeline](docs/progression-pipeline.md)) |
| M3 | Job queue + workers | Neon queue on ttt-ci; `/music` → RunPod PRO 6000 session |
| M4 | One generate loop | `/music make` + REAPER harness + Agent Manual RAG → candidate; idle auto-stop |
| M4b | Agent DAW surface | Bridge + `cli-anything-reaper` + `docs/agent-manual/` golden paths ([daw](docs/agent-daw-manual.md)) |
| M5 | Stats → Slack | Nightly/manual pull; saves/share + fan-video scoreboard |
| M6 | Drive media + export stub | Paths under `WorldFamousDJ/`; dataset export job skeleton |
| M7 | Work + learning ledger | `/goals` `/work` `/checkin`; close decision→outcome loop ([ledger](docs/learning-and-ledger.md)) |

### Scale (after MVP)

| # | Component | What it does |
| --- | --- | --- |
| S1 | Theory + genre engine | Hard/soft rules, genre cards, bridges |
| S2 | Full ingest/analysis | Stems, beats, key, chords, sections, mood |
| S3 | Hook machine | Best 15–30s moments + owned/signature element |
| S4 | Winner / pop detector | Saves/share efficiency + owned-sound fan videos; pop sprint trigger |
| S5 | Double-down studio | Winning element → full original (Reaper/MIDI/layers) |
| S6 | Release + posting pipelines | SoundOn / DistroKid; Reels/Shorts auto; TikTok draft + manual tap |
| S7 | Lessons engine | Weekly Claude proposals; Slack approval |
| S8 | Mix engine | Full DJ mixes for Mixcloud / live prep |
| S9 | Optional fingerprint ANN | Only if near-exact audio match needed beyond Gemini semantics |
| S10 | Crowd judge page | Deferred until curator data volume justifies it |
| S11 | Trend radar + shopping | Charts, fit scores, licensed ingest |

**Deferred further:** AI music-video gen, learning moves from pro DJ mixes, advanced move selection, full audience modeling, Clerk, custom chat, always-on local GPU, fixed inference-server/weights choice.

---

## 12-month plan

Realistic target: Texas festival slot or sold-out 300–500 capacity DFW headline by December 2027. EDC 2027 is effectively out of reach given Insomniac timing; Discovery Project remains a door. EDC stage in 2028 is the stretch.

**The gap the plan must close: you have to play live.** Agents book ticket sales, not views. A live set you can perform on camera starts in month one.

| Phase | Months | Goal | Proof it's working |
| --- | --- | --- | --- |
| 0 Foundation | 0 to 1 | Neon + Slack MVP loop, artist name, distributor accounts, first original elements path, 30-min live set | MVP grades flowing; 30+ clips posted; live set on video |
| 1 Attention | 1 to 4 | Daily clips, new original element cadence, first pop | Saves/share efficiency rising; one sound with 1K+ fan videos; followers as context |
| 2 Proof | 3 to 7 | 3–6 released originals; DFW shows toward 200–500 cap | 10K+ fan videos on one sound; streams + paid tickets filmed |
| 3 Leverage | 6 to 10 | Discovery Project, Texas bookers, multi-market tickets | Inbound offers; tickets in 2+ markets |
| 4 Stage | 9 to 12 | Festival undercard / Insomniac side / club night | Confirmed slot |

Thresholds are planning estimates — tune with real numbers.

---

## Weekly operating rhythm (buffered ops)

The AI does volume overnight / on queue. You and Grayson spend curator time in Slack; studio nights stay human. Keep a **sound buffer**: several owned elements prepped so a pop doesn't stall on empty inventory.

**Every day (about 45 minutes, Slack-first)**

| When | You / Grayson | The system |
| --- | --- | --- |
| Morning | Grade overnight candidates in Slack (rubric) | Produced candidates from queue / generate loop |
| Midday | Curator video / react when needed | Drafts captions; queues non-TikTok where allowed |
| Evening | **Tap publish on TikTok**; reply as needed | Stats pull; flags winners on saves/share + fan-video signals |

**Every week:** 2 studio nights for double-downs; Sunday scoreboard + lesson approvals in Slack; Mixcloud mix cadence as capacity allows; release owned sound every 2–4 weeks when buffer allows.

**Live from month one:** Saturday play-out (livestream or real gig from month 3), filmed for clips.

---

## Scoreboard

Fan videos on **your** sounds and paid tickets are what get you booked. Views are funnel top only. Streams per TikTok post have fallen ([Chartmetric](https://hmc.chartmetric.com/why-tiktok-songs-go-viral-faster/)).

| Metric | Why it matters | Checked |
| --- | --- | --- |
| Paid tickets per show | What bookers buy | Every show |
| Fan videos using your sounds | Real viral signal once official sound exists | Daily |
| Saves and shares per view | Phase 1 KPI — stronger than views/likes | Daily |
| Breakout rate vs your median (efficiency-based) | Hook machine improving | Weekly |
| Spotify monthly listeners on originals | Owned fans | Weekly |
| Curator/collaborator rating of AI output | Taste learning | Weekly |
| Followers | Context only | Monthly |

**Pop trigger (unified):** start a 7–14 day release sprint when, within ~72 hours, a clip shows **above-baseline saves/share efficiency** and/or **owned-sound fan-video acceleration** (and/or comments demanding the song). Raw view counts alone do not trigger a sprint.

**Kill or pivot:** after 60 posts, if nothing beats ~5× your median *efficiency* baseline, change format mix or genre lane — not posting volume.

**Honest base rates:** lasting lift is rare; plan many cheap shots ([The Pudding](https://pudding.cool/2022/07/tiktok-story/)).

---

## Risks that could stall the run

| Risk | Impact | Mitigation |
| --- | --- | --- |
| Account strikes from mashups | H | Short transformative clips; personal account; full mashups private; mixes on Mixcloud |
| Viral clip can't release (borrowed song) | H | Every clip carries an owned element; double-down stays legal |
| Brain learns from luck | H | N-post / two-week proof; exploration excluded until N; human lesson approval |
| Burnout | H | Cap curator time; Slack-first; AI does volume |
| No breakout in 90 days | M | 60-post format/lane pivot |
| AI music platform rules tighten | M | Dual-track commercial path; provenance; truthful labels |
| Build slower than plan | M | Post with manual tools early; automate behind content |
| GPU / queue contention | M | ttt-ci orchestrates; RunPod PRO 6000 on-demand; idle auto-stop |

---

## MVP acceptance criteria

- [ ] Neon project live with PITR; migrations through **`0012`** (learning + work ledger) applied
- [ ] One Artist Pro; `WFDJ Review` playlist polled; `/review add` works for Grayson
- [ ] Rubric saves **why + moments + mix notes** → `library_assets`; song state `in_library`
- [ ] Accept does **not** auto-start GPU; `/music make` reads library separately
- [ ] Grades keep `actor_type`; never mixed with crowd
- [ ] Media + Drive paths; secrets via 1Password → `/etc/wfdj/env`; bootstrap CP1–CP10
- [ ] `/music status` + idle auto-stop after reboot
- [ ] No public crowd page; no Clerk; TikTok manual tap with Slack draft

---

## Decisions still open (not blockers for MVP scaffold)

1. **Artist name and handle** — lock on TikTok, IG, YT, Mixcloud, SoundCloud.
2. **Personal project vs Helium Solutions** — license path for commercial releases.
3. **Signature element** — lock later; schema already supports `owned_elements` / brand-fit rubric.
4. **Live set** — 30-minute set on camera by month one + controller + practice.
5. **Starting genre lanes** — pick 2–3 to test first while the brain covers everything.
6. **Exact music gen weights / inference server** — locked path: Qwen3.8-27B FP8+MTP on RunPod PRO 6000 via vLLM; agentic DAW tools still Phase 1.

### Progression — locked

7. **Artist Pro** — **One** account (DJ/release + API + owns `WFDJ Review`).  
8. **What enters review** — Tracks on **`WFDJ Review` only** (not every heart).  
9. **Both contribute** — Pro adds on SoundCloud; either person uses Slack `/review add` (bot writes to playlist).  
10. **Rubric job** — Build **library** (`library_assets` + mix setup + per-song state).  
11. **Create** — Separate `/music make`; never auto on accept.  
12. **Best moments MVP** — Typed times in Slack (`0:48–1:05 drop`).
