> [!NOTE]
> Superseded on conflicts by WFDJ-PRD.md v2.1 and docs/impl-plan.md.

# Slack ops — ingest, rubric, grades

Human UI for MVP is Slack. Access = workspace membership + Tailscale for infra. See [`ADR.md`](ADR.md).

---

## 1. Channels (suggested)

| Channel | Purpose |
| --- | --- |
| `#wfdj-ingest` | Drop files, links, or “analyze this” requests |
| `#wfdj-grades` | Bot posts rubric cards; Bryson/Grayson reply |
| `#wfdj-gen` | Generate loop status, candidates, failures |
| `#wfdj-stats` | Nightly/manual scoreboard (saves/share, fan videos) |
| `#wfdj-ops` | Queue health, Drive sync, RunPod jobs |
| `#wfdj-brain` | Lessons, lesson approve, Jev degraded notices |

Exact channel names are env-configurable (`SLACK_CHANNEL_*`). Canonical list: [`canonical-names.md`](canonical-names.md).

---

## 2. Progression ingest (like or paste)

Full pipeline: [`progression-pipeline.md`](progression-pipeline.md).

**Path A — playlist (auto):** poller sees new track on **`WFDJ Review`** → ingest → Slack review card.  
**Path B — Slack add (both of you):** `/review add <url>` or paste in `#wfdj-ingest` → bot adds to playlist (Pro token) → same review card.

1. Capture → `soundcloud_playlist_tracks` + `source_events` + `songs`.  
2. Rubric modal: scores + **why** + **moments (drops/sounds)** + **mix setup notes**.  
3. On accept → `feedback_events` + `song_highlights` + **`library_assets`** (library build).  
4. `index_song` → status **`in_library`**.  
5. **Does not** start GPU. Create later via `/music make` (reads library).

```
WFDJ Review or /review add
  → songs + source_events
  → rubric → feedback + highlights + library_assets
  → index → in_library
  → (/music make later)
```

`/review next` · `/review status` · `/review add`

---

## 2b. Goals / work ledger (Slack)

| Command | Effect |
| --- | --- |
| `/goals` | Active goals + progress |
| `/work` | Open work items (team or mine) |
| `/work add …` | New todo (optional goal link) |
| `/blocked …` | Mark blocked + reason |
| `/checkin` | Sunday done / blocked / next |

Full design: [`learning-and-ledger.md`](learning-and-ledger.md). Pipeline failures can auto-open work items.

---

## 3. Rubric (day one)

| Field | Type |
| --- | --- |
| Hook strength | 1–5 |
| Dancefloor energy | 1–5 |
| Brand / signature fit | 1–5 |
| Release-ready? | boolean |
| Overall | 1–5 |
| Why we picked this | text (`why_picked`) |
| Best moments | drops/sounds as `m:ss–m:ss` + label → `song_highlights` → **`library_assets`** |
| Mix setup notes | how to use in a mix → `mix_setup` |
| Reference use | `learn` \| `cover_inspire` \| `mix_fuel` \| `skip_create` |
| Decision | `accept` \| `reject` (accept = save library, not make) |

Store raw payload on `rubric_responses` / `feedback_events.payload` (jsonb).

---

## 4. Music GPU slash commands (Grayson-simple)

| Command | Effect |
| --- | --- |
| `/music start` | Boot RunPod PRO 6000 + Qwen FP8/MTP; Slack “Studio is ON ✅” |
| `/music stop` | Stop GPU billing; “Studio is OFF ✅” |
| `/music status` | ON/OFF, uptime, idle countdown |
| `/music make [brief]` | Auto-start if needed → generate/mix job → candidate in Slack |
| `/music extend` | Snooze idle timer |

Full lifecycle, idle **20 min** auto-stop, hard cap **4 h**: [`runpod-ops.md`](runpod-ops.md).

---

## 5. Generate loop (MVP)

**Accept ≠ make:** rubric **accept** only writes library (`library_assets`, highlights, index). It does **not** enqueue generate and never starts the GPU.

1. **Only** `/music make [brief]` enqueues a Neon `jobs` row (GPU path).  
2. ttt-ci worker ensures `gpu_sessions` ON (RunPod PRO 6000) — single-active lock; see [`gap-audit-final.md`](gap-audit-final.md).  
3. Qwen on pod does make/mix; Claude/Codex stay on ttt-ci for ops/ranking text only.  
4. Result posted to `#wfdj-gen` (+ re-grade thread if needed).  
5. Activity timestamp refreshed; idle watchdog may later auto-stop (idle pauses while jobs running).  
6. TikTok: caption/draft in Slack; **human taps publish**.

---

## 6. Stats back to Slack

- Pull platform stats into `post_stat_snapshots` (append-only).  
- Compute `post_scores` emphasizing saves/share efficiency + owned-sound fan videos.  
- Summarize into `#wfdj-stats`.  
- Pop sprint suggestion when efficiency / fan-video acceleration clears baseline (not raw views alone).

---

## 7. Actors and training purity

| Slack user | `actor_type` |
| --- | --- |
| Bryson | `curator` |
| Grayson | `collaborator` |
| Bot / system | `system` |
| Qwen / Claude / Codex / Jev | `agent` (+ `actor_id`) |
| Future public judges | `crowd` (deferred; never mix into curator extracts) |

Canonical enum + process map: [`canonical-names.md`](canonical-names.md). Map Slack user ids via env (see `.env.example`).

---

## 7. Security notes

- Slack tokens and Neon URLs live in 1Password vault `WorldFamousDJ` → `/etc/wfdj/env` on ttt-ci — never committed. Full secrets/cache map: [`ttt-ci-bootstrap.md`](ttt-ci-bootstrap.md).  
- Bot should only join listed channels.  
- Media URLs in Slack may be temporary; always persist to disk/Drive before relying on them.
