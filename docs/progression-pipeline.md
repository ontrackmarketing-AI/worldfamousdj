> [!NOTE]
> Superseded on conflicts by WFDJ-PRD.md v2.1 and docs/impl-plan.md.

# Progression pipeline — Capture → Score → Library → Create

**Goal (plain language):**  
You or Grayson put a song on the shared **WFDJ Review** list → Slack sends a rubric → you mark the drops/sounds/parts you care about and why → those pieces (and mix notes) are **saved into your library in Neon** → later, `/music make` uses that library. Scoring builds the library; making music is a separate step.

Companion: [`slack-ops.md`](slack-ops.md), [`music-brain-spec.md`](music-brain-spec.md), [`runpod-ops.md`](runpod-ops.md).

---

## 0. Two separate jobs (do not conflate)

| Job | What it is | What it is not |
| --- | --- | --- |
| **A. Library build** | Rubric → save drops, sounds, moments, mix setup + the source song into Neon so the agent has durable state | Not starting the GPU |
| **B. Create / make** | `/music make` reads the library and produces a candidate | Not automatic on every accept |

Every liked/review song keeps **bot state** (`progression_status` + library rows). The agent later **uses** what you marked—because you marked it in the rubric on purpose.

---

## 1. SoundCloud research + locked capture model

| Fact | Implication |
| --- | --- |
| API app needs **Artist Pro** | **One** Pro account for the project (DJ / release identity) |
| **No collaborative playlists** on SoundCloud | Only the Pro owner can edit a playlist in the SC app |
| No like/playlist **webhooks** | Poll playlist membership every few minutes |
| Grayson still needs to add songs | Slack `/review add <url>` (or paste) → **bot** adds track to the playlist via Pro OAuth + opens review |

**Locked capture (MVP):**

1. **One** SoundCloud **Artist Pro** account = DJ / release identity + API app + owns playlist **`WFDJ Review`**.  
2. **Primary ingest:** poll that playlist for new tracks → review queue.  
3. **Both add songs:**  
   - Bryson (on Pro): add to `WFDJ Review` in SoundCloud, **or** Slack.  
   - Grayson: Slack paste / `/review add` — bot uses Pro token to append to playlist + create review.  
4. **Not** “every heart on every account.” Hearts alone do not enter review.  
5. Paste/file in `#wfdj-ingest` remains emergency fallback.

---

## 2. End-to-end stages

```
 CAPTURE                INGEST              REVIEW               SCORE (library)
  add to WFDJ Review  →  song + media     →  Slack rubric      →  why + drops/sounds
  (SC or Slack bot)      try                 to both of you        + mix notes → DB
         │
         ▼
 INDEX / INTERNALIZE                         CREATE (separate)
  embeddings + library_assets                /music make reads library
  song state = in_library                    GPU only here
```

| Stage | Who feels it | System does |
| --- | --- | --- |
| **Capture** | Add to `WFDJ Review` or `/review add` | Dedupe track; `source_events` |
| **Ingest** | Quiet | `songs` row; try media → Drive |
| **Review** | Slack ping | Rubric card (no GPU) |
| **Score → library** | You fill rubric | `feedback_events`, `song_highlights`, **`library_assets`**, mix_setup |
| **Index** | Quiet | Embed song + assets → `embedding_registry`; status `in_library` |
| **Create** | `/music make …` | RAG over library; RunPod only then |

**Progression status:**  
`captured` → `ingested` → `awaiting_grades` → `scored` → `indexed` → **`in_library`** → `created_from` (optional, after a make cites it).

`ready_to_create` ≡ `in_library` (library is the product of scoring).

---

## 3. Data flow (library-first)

```
WFDJ Review playlist  (or /review add)
        │
        ▼
soundcloud_playlist_tracks  — dedupe playlist_id + track_id
        │
        ▼
source_events → songs (progression_status…)
        │
        ├── slack_ingest_items + rubric_responses
        ├── feedback_events     — scores + why_picked
        ├── song_highlights     — timestamped “this drop / this sound”
        ├── library_assets      — durable reusable pieces for the agent  ← CORE
        │         kind: drop | sound | vocal_chop | bass | drum | mix_move | other
        │         mix_setup jsonb — how to use it in a mix
        │         media/drive paths when clipped
        │
        ▼
jobs: index_song (+ index each new library_asset)
        │
        ▼
embeddings + embedding_registry
        │
        ▼   (later, separate command)
/music make → planning_sessions cite library_asset ids + song_id
        │
        ▼
generations → #wfdj-gen
```

### What the rubric must capture (library input)

| Field | Why it matters |
| --- | --- |
| Rubric axes | Taste ranking |
| `why_picked` | Intent in plain language |
| **Best moments** | Exact drops/sounds (`m:ss–m:ss` + label) → `song_highlights` → **`library_assets`** |
| **Mix setup notes** | How you’d use it in a mix (energy, transition, layering) → `library_assets.mix_setup` / feedback payload |
| Accept / reject | Accept promotes highlights into library; reject stores negative preference only |

**Bot state per song:** always know where it is in progression and which library assets came from it. That is the “state on every song” requirement.

---

## 4. Human UX

### Add a song (both of you)

| Who | How |
| --- | --- |
| Bryson on DJ Pro | Add track to playlist **WFDJ Review** in SoundCloud |
| Either person in Slack | Paste URL in `#wfdj-ingest` or `/review add <url>` → bot adds to playlist + opens rubric |

### Score → library

1. Slack modal: scores + why + moments + mix notes.  
2. On accept: create/update **`library_assets`** from each moment; keep audio/path when available.  
3. Bot: **“Saved to library ✅ — 3 assets indexed.”**  
4. Does **not** start RunPod.

### Create (separate)

- `/music make …` or `/music make from library` / `from last`  
- Agent retrieves library assets + mix_setup; GPU path per [`runpod-ops.md`](runpod-ops.md).

---

## 5. Connector (single Pro account)

| Piece | Detail |
| --- | --- |
| Accounts | **One** Artist Pro → `soundcloud_accounts.is_dj_identity = true` |
| Playlist | Config `SOUNDCLOUD_REVIEW_PLAYLIST_ID` = `WFDJ Review` |
| Poller | Every ~3 min: list playlist tracks; new ones → ingest |
| `/review add` | Resolve URL → API add-to-playlist (Pro token) → same ingest path |
| Secrets | `SOUNDCLOUD_CLIENT_*` + Pro user tokens in 1Password → `/etc/wfdj/env` |

---

## 6. Gaps closed by this revision

| Gap | Fix |
| --- | --- |
| Two Artist Pros | **One** Pro (DJ identity) |
| “Both likes” noise | **Playlist-only** ingest |
| SC has no collab playlist | Slack `/review add` writes via Pro API |
| Confusing accept with make | Accept → **library**; make is `/music make` |
| “Things we want the agent to use” | First-class **`library_assets`** + `mix_setup` |
| Bot state per song | `progression_status` + asset FKs |

---

## 7. Build backlog (P1–P10)

| ID | Component | Done when |
| --- | --- | --- |
| P1 | Schema: playlist tracks, highlights, **library_assets**, progression | `0010` (+ library) applied |
| P2 | Slack paste / `/review add` → rubric modal | Grayson can add without Pro login |
| P3 | Accept → library_assets + mix_setup + index | Assets queryable in Neon |
| P4 | `/review status` | Shows awaiting / in_library counts |
| P5 | Single Pro OAuth + API app | Credentials in 1Password |
| P6 | Poll `WFDJ Review` playlist | New playlist track → Slack in minutes |
| P7 | Bot add-to-playlist on `/review add` | Track appears on SC playlist too |
| P8 | `/music make` RAG over library_assets | Makes cite asset ids |
| P9 | Clip/export moment audio when rights allow | Asset has media path |
| P10 | Reject hygiene | Negatives logged; no library promote |

---

## 8. Acceptance

- One Pro account; playlist `WFDJ Review` is the SoundCloud inbox.  
- Grayson adds via Slack without logging into Pro.  
- Scoring saves drops/sounds/mix notes into **library** with per-song state.  
- `/music make` is optional and separate; idle GPU rules unchanged.  
- Typed timestamps (`0:48–1:05 drop`) OK for MVP moments.

---

## 9. Locked product choices

| Decision | Choice |
| --- | --- |
| Artist Pro | **One** account (DJ / release + API + playlist owner) |
| What enters review | Tracks on **`WFDJ Review`** (not every heart) |
| How both contribute | SC add (Pro) **or** Slack `/review add` / paste |
| Rubric purpose | Build **library** (assets + mix setup + song state) |
| Create | Separate `/music make` — does not auto-fire on accept |
| Best moments MVP | Typed `m:ss–m:ss` + label in Slack |
