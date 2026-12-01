# PRD Audit 05 - Music brain, RAG, pipeline, gateway, learning docs

Scope: `docs/agent-daw-manual.md`, `docs/music-brain-spec.md`, `docs/progression-pipeline.md`, `docs/rag-embeddings.md`, `docs/neon-ai-gateway.md`, `docs/learning-and-ledger.md` (read in full), cross-checked against `C:\Users\Owner\Downloads\main_stage_prd.md` (666 lines, read in full) and the shipped `migrations/0001`-`0012` (grepped for the tables and enums under audit). Line references are `file:line`. External model and tool claims were spot-checked with web search where noted; everything else is flagged as unverified.

Note on precedence: the PRD (line 7) says ADR.md wins on locks. ADR.md, `canonical-names.md`, `gap-audit-final.md` and `impl-plan.md` were not read in this pass and should be checked by the senior auditor.

---

## 1. Per-file summary of what is specified

### 1.1 agent-daw-manual.md (Day-1 REAPER agent manual)

- **Locked stack** (L7-11): DeepSeek Harness (`dsh`) as agent loop on the music pod; model = local vLLM serving Qwen3.8-27B; DAW verbs via ReaScript bridge + `cli-anything-reaper --json` (or MCP) registered as dsh tools; Agent Manual as dsh skills plus Neon RAG/`playbooks`; guards = Theory `rules` + Jev tool-call gate.
- **dsh model wiring** (L23-31): built-in Custom OpenAI-compatible endpoint at `http://127.0.0.1:8000/v1`; named plugins `dsh-llm-qwen-local` (preferred), `dsh-llm-openai-compatible` (fallback), `dsh-llm-qwen` (DashScope cloud, rejected). Required vLLM flags: `--reasoning-parser qwen3`, `--enable-auto-tool-choice --tool-call-parser qwen3_coder`, `--max-model-len 262144`.
- **REAPER plugin candidate** (L40): `dsh-reaper-mcp` wrapping TwelveTake `reaper-mcp` (~187 tools) plus a DSH skill; "evaluate on Linux pod". Plugins are described as trusted code (L53).
- **Control paths** (L67-75): ReaScript bridge = primary; OSC rejected; GUI/screenshot control rejected.
- **CLI harness** (L59-65, L102-124): CLI-Anything SOP; `cli-anything-reaper --json` verbs `project status`, `track list/create`, `midi write`, `fx add`, `render --out`, `undo`. Requirements: stateful session, probe before mutate, named undo point per mutation, `--json` always. L65 explicitly says the REAPER harness "may need to be built/contributed".
- **D1 runtime** (L95-100): licensed REAPER on RunPod PRO 6000 image or persistent volume; paths `/studio/projects/...`; "renders -> Drive" (L98); Lua `mcp_bridge` always running; health check = bridge heartbeat + `project.info` JSON.
- **D3 Agent Manual layout** (L126-145): `docs/agent-manual/` with README, SKILL.md, `00-safety.md`, `01-session-bootstrap.md`, `02-inspect.md`, `03-tracks-and-routing.md`, `04-midi-and-harmony.md`, `05-audio-and-library.md`, `06-fx-and-mix.md`, `07-render-and-loudness.md`, `08-failure-recovery.md`, `09-wfdj-workflows.md`, `cheatsheet.json`. Manual chunks embedded with `gemini-embedding-2` into `playbooks` (L149-151).
- **Jev gate scope** (L160): render, delete track, execute arbitrary Lua, start record. Hard rules run before MIDI write (L161).
- **Golden paths** (L163-170): #1 open template -> 4 tracks -> FX -> 8-bar progression -> render WAV -> LUFS in range; #2 library drop import -> TikTok-length render; #3 bad FX call -> undo -> project intact; #4 bridge kill -> health fails closed -> Slack incident.
- **Build sequence and backlog** (L176-229): steps 1-8; backlog A1-A10 with "done when" criteria. Acceptance (L233-238) and non-goals (L242-247), including "unlimited execute_lua without Jev gate + audit log" as a non-goal.
- Tool stack named in this file: ReaScript, dsh, vLLM, `dsh-reaper-mcp`, `cli-anything-reaper`, music21 (L138), LUFS targets referenced but not numbered here (L141). No Surge XT, sfizz, Matchering, allin1, BS-RoFormer, HTDemucs, BTC, WhisperX or Xvfb appear anywhere in the six docs.

### 1.2 music-brain-spec.md (schema, RAG, learning loop)

- **Layers** (L7-27): Theory `rules`; Genre `genres`, `genre_cards`, `genre_bridges`; Song `songs` (+ `progression_status`), analysis children, `hook_candidates`, `song_highlights`; Library `library_assets`; Taste `feedback_events` (+ `why_picked`, `reference_use`, `mix_setup`), append-only with `actor_type` purity; Capture `source_events`, `soundcloud_accounts`, `soundcloud_playlist_tracks`; Performance `posts`, `post_stat_snapshots` (append-only), `post_scores`; Lessons `lessons`, `lesson_evidence`, `learning_events`, `lesson_applications`, `learning_contradictions`; Decisions `planning_sessions`, `decision_log`, `decision_outcomes` (append-only, outcomes must be written); Work `goals`, `initiatives`, `work_items`, `work_checkins`; Ops `playbooks`, `open_questions`, `ops_incidents`, `cost_daily`, `ship_calendar_entries`. Stubs: `judges`, trend/shopping.
- **RAG** (L31-41): Google `gemini-embedding-2` (text, image, audio clip, PDF, optional video) -> 1536-d; Neon `embeddings` (pgvector); each vector registered in `embedding_registry` with FK citation (`source_table`, `source_id`), "no orphan vectors" (L37, L112); hybrid BM25 (tsvector) + vector, Jev rerank with RRF fallback (L38); Jev probabilities to `decision_log` (L39).
- **embedding_registry design** (L43-51): fields model id, dim, modality enum `text|image|audio|document|video|multimodal`, source table/id, content hash, optional `superseded_by`; `qdrant_point_id` reserved; Qdrant deferred.
- **Learning loop** (L55-69): playlist or `/review add` -> ingest -> Slack grade -> library_assets + index_song -> `in_library` -> `/music make` (separate) -> `feedback_events` / `decision_log` / snapshots -> nightly `post_scores`, weekly lesson proposals to Slack. Proof gate: "posts per variant (default 8) and consistent result across two weeks" (L68). Training extracts filter by `actor_type` (L69).
- **Fine-tune exports** (L73-84): versioned Drive folders `WorldFamousDJ/datasets/v{semver}/`; manifests `preferences`, `accept_reject`, `audio_pairs`, `lesson_outcomes`; each row in `dataset_exports` with checksum, actor filter, repo revision.
- **Append-only policy** (L88-97): `feedback_events`, `decision_log`, `post_stat_snapshots`, `provenance_events`; soft delete (`deleted_at`) only for mutable entities.
- **KPI** (L101-108): saves/view and shares/view primary; owned-sound fan video counts once `official_sounds` exist; raw views contextual only.

### 1.3 progression-pipeline.md (capture -> score -> library -> create)

- **Two jobs** (L10-17): A library build (rubric -> drops/sounds/mix notes/source song into Neon, does not start GPU); B create (`/music make`, reads library, GPU only here).
- **SoundCloud facts and locked capture** (L23-38): one Artist Pro account = DJ identity + API app + owner of playlist `WFDJ Review`; no collaborative playlists; no like/playlist webhooks, so poll; Grayson adds via Slack `/review add` which writes to the playlist through Pro OAuth; hearts do not enter review; paste in `#wfdj-ingest` is fallback.
- **Stages and statuses** (L42-67): Capture -> Ingest -> Review -> Score -> Index -> Create. Status chain `captured -> ingested -> awaiting_grades -> scored -> indexed -> in_library -> created_from` (L65). `ready_to_create` is equivalent to `in_library` (L67).
- **Data flow** (L73-101): `soundcloud_playlist_tracks` dedupe -> `source_events` -> `songs`; Slack rubric + `rubric_responses`; `feedback_events`; `song_highlights`; `library_assets` (kind drop|sound|vocal_chop|bass|drum|mix_move|other, `mix_setup` jsonb, media/drive paths); jobs `index_song` + per-asset index -> `embeddings` + `embedding_registry`.
- **Rubric capture** (L103-111): rubric axes, `why_picked`, best moments as `m:ss-m:ss` + label, mix setup notes, accept/reject (reject = negative preference only).
- **UX** (L119-136): Accept -> create `library_assets` and Slack "Saved to library, 3 assets indexed"; "Does not start RunPod" (L131).
- **Connector** (L142-148): one Pro account (`soundcloud_accounts.is_dj_identity = true`), config `SOUNDCLOUD_REVIEW_PLAYLIST_ID`, poller "every ~3 min" (L146), `/review add` -> API add-to-playlist -> same ingest, secrets in 1Password.
- **Backlog P1-P10** (L165-178) and acceptance (L182-188). Locked decisions (L192-201).

### 1.4 rag-embeddings.md (Google multimodal RAG, Neon vs Qdrant)

- **Locked** (L3-5): `gemini-embedding-2`; Neon + pgvector with hybrid BM25/RRF in Postgres; Qdrant deferred.
- **Definition of true RAG** (L13-18): every chunk from a registered embedding, citing a real Neon row, filterable by `actor_type`, cross-modal in one vector space.
- **Model settings** (L20, L26-33): default dim 3072, MRL to 1536 (or 768). MVP 1536 via `output_dimensionality`; 3072 later via `halfvec`; task hints.
- **Modality table** (L36-42): Text (why_picked, mix notes, lessons, rubric, lyrics); Audio clips "<= ~180 s per call" (L39); Image; Document "<= 6 pages/call; prefer 1-page chunks" (L41); Video "<= ~80-120 s" optional Phase 1 (L42).
- **Honest limit** (L46): Google documents audio as stronger on speech than music; not a fingerprint tool; chunk long tracks into highlight/library_asset windows (L48).
- **Neon vs Qdrant** (L54-97): table of concerns; decision "Use Neon-only for multimodal RAG" (L89-90); revisit Qdrant only on ANN latency pain or a separate fingerprint matcher (L92-95).
- **Storage layout** (L101-112): entities in Neon tables; `embedding_registry` as citation index; `embeddings.embedding vector(1536)`; `retrieval_documents.search_tsv` for lexical; bytes in Drive or `/var/lib/wfdj/media`; `embedding_models` row for gemini-embedding-2 at 1536. "No orphan vectors... never insert a vector without a source row" (L112).
- **Index job** (L114-120): text blob -> multimodal embed per library_asset with audio/image path -> upsert registry + embeddings -> upsert `retrieval_documents` -> mark song `in_library`/`indexed`.
- **Query path** (L122-132): embed brief; vector top-k; BM25 top-k; union -> Jev rerank + answerability; optional Phase 1 CDM Compress; load cited rows; on Jev/Gateway outage use RRF fallback and log.
- **Backlog E1-E9** (L136-148), including E9 eval set of 20 queries.
- **Env** (L154-166): `GOOGLE_EMBEDDING_MODEL=gemini-embedding-2`, `GOOGLE_EMBEDDING_DIM=1536`, `GOOGLE_CLOUD_PROJECT` or `GEMINI_API_KEY`, `NEON_AI_GATEWAY_TOKEN`, `NEON_AI_GATEWAY_BASE_URL`, `JEV_MODEL=typesafeai-jev-1-14-0`, `JEV_MIN_RELEVANCE=0.35`, `JEV_ENABLED=true`.
- **Acceptance** (L171-177).

### 1.5 neon-ai-gateway.md (gateway vs MCP)

- **Locked** (L3): Neon AI Gateway is the universal model gateway (one credential, one base URL, many models incl. Jev).
- **Two surfaces** (L13-18): AI Gateway (OpenAI-compatible `/v1/chat/completions`, `/v1/embeddings`, `/typesafe/v1/systemone` for Jev) is production; Neon MCP is for dev/DB ops only.
- **Routing** (L24-35): ttt-ci / dsh / workers -> gateway -> chat (Claude/GPT/Gemini/Qwen-cloud for ops helpers), embeddings (gateway catalog, optional), Jev (MVP required) -> Neon Postgres.
- **What goes where** (L39-47): Jev via gateway (yes); ops chat prefer gateway; multimodal gemini-embedding-2 **direct to Google/Vertex**, because the gateway embed catalog is text ~1024-d and a different model (L45); music make/mix Qwen 27B = pod vLLM, not gateway (L37, L46); DB from coding agents = Neon MCP.
- **Neon MCP** (L51-63): `https://mcp.neon.tech/mcp`; SQL, schema, branches, `get_ai_gateway`; `?readonly=true` option.
- **Env** (L67-81): `DATABASE_URL`, `NEON_AI_GATEWAY_TOKEN=nt_live_...`, `NEON_AI_GATEWAY_BASE_URL`, chat `/v1`, Jev `/typesafe/v1/systemone`, `QWEN_BASE_URL=http://127.0.0.1:8000/v1`. Prepaid AI Gateway credits ($5 minimum) (L83).
- **Acceptance** (L87-92).

### 1.6 learning-and-ledger.md (recursive learning + work ledger)

- **Two ledgers** (L9-16): Learning ledger (lessons, evidence, decision_log/outcomes, experiments, contradictions, learning_events); Work ledger (goals, work_items, initiatives, check-ins).
- **Already present** (L22-28): append-only feedback/decision/snapshots/provenance; lessons + evidence + Slack approval; proof gate; exploration %; nightly metrics and weekly lesson proposals; `learning_metrics_daily` stub.
- **Gap table** (L30-41): close the loop via `decision_outcomes` on each grade/post_score; `lesson_applications` for every plan cite; `learning_contradictions` (claim vs counter-evidence, resolution); confidence decay job with Slack "reconfirm?"; append-only `learning_events` (proposed/approved/proven/retired/decayed); periodic `taste_snapshots`; failure memory (negative library, failed_generation reasons); `playbooks` as reusable procedures.
- **Recursive loop** (L43-57): act -> log -> score -> update applications/evidence -> propose or challenge -> human approve -> embed -> next act retrieves proven lessons -> monthly decay/contradict/retire. "If any arrow is missing in code, the system is not recursive yet."
- **Work ledger** (L61-98): concepts goal/initiative/work item/check-in (L66-73); item status model `backlog -> ready -> in_progress -> blocked -> done | cancelled` (L77); Slack commands `/goals`, `/goals add`, `/work`, `/work add`, `/work done`, `/blocked`, `/checkin` (L81-89); agent rules (L93-98) incl. "never invent goals silently".
- **Other ledgers** (L106-120): ship calendar, cost ledger, open questions register, partner commitments, brain changelog, playbook registry, agent session log stub, incident log, hypothesis board, deferred CRM and rights log.
- **Schema 0012** (L124-146): `goals` (horizon north_star|phase|quarter|week, progress jsonb), `initiatives`, `work_items` (source manual|bot|lesson|pipeline), `work_checkins`, `learning_events`, `lesson_applications`, `learning_contradictions` (status open|resolved|retired_lesson), `playbooks`, `taste_snapshots`, `open_questions`, `ship_calendar_entries`, `ops_incidents`, cost views / `cost_daily`.
- **Cadence** (L150-158): daily auto items from failures; Sunday approvals and changelog; monthly contradiction pass and decay. Suggested `#wfdj-brain`.
- **Backlog L1-L10** (L162-175); acceptance (L179-185).

---

## 2. Doc vs PRD

### 2.1 Faithfully absorbed

- Two-job split (library vs make), "Accept never starts GPU" (PRD L41-42, L568, L651 vs progression L15, L131).
- Playlist-only ingest and `/review add` writing to the playlist via Pro token (PRD L365, L571 vs progression L30-38, L146-147).
- gemini-embedding-2 at 1536 with unit-length normalization, pgvector HNSW, hybrid retrieve, Jev rerank with RRF fallback (PRD L227, L232, L301-340, L348 vs rag L30, L38, L122-130).
- Neon-only vector store, Qdrant not used (rag L89-90 vs migrations 0011 comment). PRD silently drops the Qdrant decision text (zero mentions).
- Append-only tables list (PRD L178 vs music-brain L88-97).
- Proof gate N=8 and two weeks (PRD L539 vs music-brain L68, learning L24-27).
- Raw views not a trigger; save/share per view as KPI (PRD L211, L540 vs music-brain L101-108).
- Exploration ~15-20% (PRD L349, L535 vs learning L29).
- `actor_type` purity and training filter (PRD L82-96 vs music-brain L69).
- Playbooks seeded from manual, `reaper.*` codes (PRD L236 vs agent-daw-manual L149).
- Jev outage behaviour for rerank (fail-open to RRF) (PRD L348 vs rag L130).
- Neon MCP for DB ops only (PRD L149, L180 vs neon-ai-gateway L47, L51-61).

### 2.2 Dropped detail

- **Progression lifecycle**: doc chain `captured -> ingested -> awaiting_grades -> scored -> indexed -> in_library -> created_from` (progression L65) and `ready_to_create` alias are reduced in PRD to a different enum (PRD L162-164). See contradictions.
- **Rubric-to-library steps**: Slack "Saved to library, N assets indexed" message, `rubric_responses`, `slack_ingest_items`, `source_events` table semantics (progression L73-101) absent from PRD.
- **Manual chapter names and cheatsheet**: PRD L591 lists nine chapter names; doc has 00-09 including `00-safety.md` and `cheatsheet.json` (agent-daw-manual L133-144). PRD omits safety chapter.
- **Eval set E9** (20 queries, cross-modal + Jev order) (rag L148): not in PRD (`eval set` 0 hits).
- **E1 `embedding_models` table and E8 chunking rules** (rag L140, L146): PRD keeps only a string default `model_code`; chunking limits not stated.
- **Fine-tune export package** (music-brain L73-84): four manifest types, Drive folder layout, dataset_exports checksum/actor/repo-revision fields: PRD keeps only the table name `dataset_exports` (L293).
- **Learning ledger detail**: `learning_events` (PRD 0 hits), `taste_snapshots` (PRD 0 hits), `lesson_applications` schema (PRD names only, L235), `learning_contradictions` status enum (PRD names only), failure memory, brain changelog, cadence table (learning L150-158).
- **Work ledger**: horizon enum, initiatives, check-in schema, `/goals add`, `/work done`, `/checkin` cadence, `/questions`. PRD has command names only (L523) and table names only (L293).
- **Open questions / ship calendar / ops incidents**: names only (PRD L293).
- **Agent manual specifics**: Jev gate scope "start record" (agent-daw-manual L160) dropped; D2 CLI MVP verbs and `--json` contract reduced to a single example invocation (PRD L457-462 region is only partially covered); `cli-hub` optional path dropped.
- **Gateway specifics**: prepaid credits and AWS region (neon L83), `/v1/embeddings` catalog option (neon L30), `?readonly=true` MCP option (neon L59) all dropped.
- **Qwen not via gateway** is carried, but the doc's dsh plugin ranking (`dsh-llm-qwen-local` preferred; community plugins to vet and pin, agent-daw-manual L36-53) is dropped; PRD says "dsh" only.
- **Golden paths**: doc defines #1-#4 in agent-daw-manual L163-170; PRD cites "scripted Golden Paths #1-#4" (L593, L652) but never defines them.
- **Render destination**: doc says renders go to Drive (agent-daw-manual L98, L211); PRD has no explicit render-to-Drive/R2 upload step (see data-flow issues).
- **Jev tool gate verbs**: doc = render, delete track, execute arbitrary Lua, start record (L160). PRD = `track.delete`, `render.overwrite`, `lua.execute`, `project.clear` (L405). "start record" missing.
- **Video embeddings**: doc supports video (rag L42, music-brain L46); PRD modality enum has no `video` (L222).
- **Document embeddings**: doc has `document` modality with 6-page limit (rag L41); PRD uses `pdf` with no limit.

### 2.3 Contradictions

| # | Item | Doc says | PRD says | Notes |
|---|---|---|---|---|
| C1 | SoundCloud poll cadence | "Every ~3 min" (progression L146) | "every 5 minutes" (PRD L365), "every 5m" (L570) | Pick one. |
| C2 | Jev relevance threshold | `JEV_MIN_RELEVANCE=0.35` (rag L165, jev doc L217) | keep top 8 with `relevance >= 0.55` (PRD L348); 0.35 reused as answerability threshold | Names and meanings conflict. |
| C3 | Audio clip length for embedding | "<= ~180 s per call" (rag L39) | "<= 30 s 16 kHz mono" (PRD L306) | PRD stricter; no reason given. |
| C4 | Embedding modality enum | text, image, audio, document, video, multimodal (music-brain L46; migration 0011 adds image, document, video) | text, audio, image, pdf, multimodal (PRD L222) | PRD drops document/video, renames pdf. |
| C5 | Status enum for songs | captured, ingested, awaiting_grades, scored, indexed, in_library, ready_to_create, created_from, rejected (migration 0010 L5-14; progression L65) | discovered, in_review, pending_curator, in_library, rejected, archived (PRD L162-164) | Largest contradiction; PRD claims migrations 0001-0012 are the source of truth (PRD L150). |
| C6 | Work item status | backlog, ready, in_progress, blocked, done, cancelled (learning L77; migration 0012 L16) | todo, in_progress, blocked, done (PRD L293) | PRD enum wrong. |
| C7 | embedding_registry shape | Registry has model_id FK, source_table, source_id, content_hash, superseded_by; vectors live in separate `embeddings` (migration 0006 L52-82; rag L107) | Registry holds entity_type/entity_id, modality, model_code string, inline `embedding VECTOR(1536)`, `search_tsv` (PRD L216-233) | PRD merges tables and drops content_hash and supersede logic. |
| C8 | Lexical index | Separate `retrieval_documents` table (rag L108, L119) | inline `search_tsv` on registry (PRD L226) | Architecture change not logged. |
| C9 | Embedding model registry | `embedding_models` table seeded by migration 0011 (L25-35) | none; `model_code DEFAULT 'gemini-embedding-2-1536'` (PRD L223) | Drift. |
| C10 | Secret names | `GEMINI_API_KEY` or Vertex project (rag L157-159); `NEON_AI_GATEWAY_TOKEN` (neon L73, rag L162) | `GOOGLE_GENAI_API_KEY` (PRD L143); `NEON_AI_GATEWAY_KEY` (PRD L143, L144) | Env names differ across docs; `/etc/wfdj/env` will be wrong. |
| C11 | Jev gate verbs | render, delete track, execute arbitrary Lua, start record (agent manual L160) | track.delete, render.overwrite, lua.execute, project.clear (PRD L405) | Different set. |
| C12 | Manual chapter set | 00-safety ... 09-wfdj-workflows (manual L133-144) | nine names without safety (PRD L591) | Inconsistent. |
| C13 | Renders | To Drive (manual L98, L211) | Written to pod `/studio/renders` with 30-day prune (PRD L431, CP10 L561) | Not reconciled; see data-flow D4. |
| C14 | Lesson decay | Scheduled decay, no rate (learning L37) | 10% monthly on unconfirmed lessons (PRD L535) | PRD adds a number; no doc source. |
| C15 | Ledger status set and Slack commands | `/goals`, `/work`, `/blocked`, `/checkin` (learning L81-89) | same names (PRD L523) | Consistent names, but schema differs (C6). |
| C16 | Grader precedence | Doc says Accept promotes to library; no multi-grader rule (progression L111, L128-131) | Grayson accept alone sets in_library; Bryson reject later undefined (PRD L103-105) | PRD-only rule with no doc source. |
| C17 | Accept vs lossless hydration | Accept -> library assets; audio assets come later (progression L131, L136) | Accept sets in_library before any audio exists (PRD L103, L568) | Causes data-flow D1. |
| C18 | Index timing | Index after accept, per asset with audio/image path (rag L114-120) | Audio embeddings produced on the pod after deconstruction (PRD L373-380, L573) | Two different triggers; see D1-D2. |
| C19 | Qdrant | Deferred, reserved `qdrant_point_id` (rag L51, music-brain L47, migration 0006 L61) | Not mentioned | Decision dropped. |
| C20 | Golden paths | Four defined paths (manual L163-170) | "Golden Paths #1-#4" cited, undefined (PRD L593) | Dangling reference. |

Migration numbering: PRD L176 says roles go in `0013`; `canonical-names.md` L7 and `gap-audit-final.md` L39 treat `0012` as the ceiling. PRD L150 also says migrations `0001`-`0012` are the single source of truth; its own DDL in section 4 disagrees with the migration files (C5-C9).

---

## 3. Data-flow logic errors

**D1. `in_library` is set before any audio exists.** Accept sets `progression_status = 'in_library'` (PRD L103, L568; progression L131) and `ready_to_create` is an alias of `in_library` (progression L67). But audio library assets, stems and beatgrids appear only after lossless hydration plus a pod boot (PRD L367-368, L380; hydration is optional for songs not marked `cover_inspire` or `mix_fuel`, PRD L366). A song can therefore be `in_library` with zero audio assets, and `/music make` can cite it. Fix: separate `library_status` from `audio_status`, or gate `in_library` on at least one embedded asset.

**D2. Audio embeddings run on the pod, but the pod cannot make them.** PRD L380 and L573 embed stems with `gemini-embedding-2` during pod deconstruction. The pod secret list (PRD L144) has `DATABASE_URL_MUSIC`, `NEON_AI_GATEWAY_KEY`, `HF_TOKEN` and Shared Drive/R2 credentials only. The Google key appears only on ttt-ci (PRD L143). Either the pod gets a Google credential (which violates the "zero keys beyond X" principle in PRD L144) or audio embedding moves back to ttt-ci.

**D3. Pod DB role cannot perform the writes the pipeline needs.** Per PRD L179, `wfdj_music` has SELECT only on `songs` and `owned_elements`, no INSERT on `library_assets`, no INSERT on `planning_sessions`, and no UPDATE on `songs`. Yet deconstruct sets `hydration_status` (PRD L367-368), writes `library_assets` ready marks (L380), and retrieval records `planning_sessions` with retrieved ids (L198). Each of these fails at runtime under the stated grants.

**D4. Renders and projects live on ephemeral pod disk.** Network volume `wfdj-qwen-weights` persists only weights and `/studio/{templates,samples,references,manuals}` (PRD R3, L581). `/studio/projects` and `/studio/renders` (PRD L403, L431) are not on the volume. Pod teardown happens at 20-minute idle, 4h cap, or 02:00 CT (PRD L512-517). The "15 minutes to save to `/studio/projects`" rule (L517) has no upload step defined, and the 30-day `/studio/renders` prune (CP10 L561) is meaningless on a pod that is deleted. Also: "renders -> Drive" (manual L98) is not in the PRD flow.

**D5. The primary learning signal is not reliably collected.** Saves come from Vision OCR of screenshots (PRD L463) or Chartmetric at scale (L464); the TikTok Display API omits saves (L461). `post_scores.save_share_per_view` (L211) is therefore null unless Bryson drops a screenshot for each post. The 15-post cold-start floor (L538), the 2.5x pop trigger with views >= 1,000 (L540) and the 5.0x kill rule (L541) all depend on that. Nothing in the spec creates a `posts` row from a manual TikTok tap, captures `platform_post_id`, or links a screenshot to a specific `posts.id`. Fix: define the post-registration step and a mandatory screenshot-to-post linkage, or accept that scoring is manual-only and say so.

**D6. The proof gate excludes the arm that tests experiments.** The proof law counts "non-exploration posts" (PRD L539), but exploration is 15-20% of posts by design (L535, L349) and A/B variants live in the exploration arm (PRD L203; music-brain experiments). Experimental evidence cannot reach N>=8 per variant under the rule as written. Fix: say whether variant evidence counts toward proof and how assignment is randomized.

**D7. Retrieval order contradicts pod boot.** PRD L348 says Jev answerability < 0.35 should "warn Slack before booting GPU". But PRD L425 places retrieve + Jev rerank inside `wfdj-pod-worker`, which runs only after the pod boots and claims a `music_make` job. Retrieval must run on ttt-ci before boot, or the warning cannot happen before GPU spend.

**D8. Embeddings are not tied to a source row in the database.** `embedding_registry.entity_id` is a bare UUID with a CHECK on `entity_type` (PRD L216-221, no FK). The shipped migration 0006 has the same gap (`source_table`/`source_id` at lines 56-57, no FK). The docs claim "FK citation" and "no orphan vectors" (rag L112; music-brain L37). Orphan rows are possible. Also the unique key on `(entity_type, entity_id, modality, chunk_index, model_code)` (PRD L230) has no supersede path, so re-embedding a changed song creates duplicate or stale vectors (migration 0006 has `superseded_by` and `content_hash`; the PRD dropped both).

**D9. Pre-filters from PRD 5.2 step 1 are absent from the SQL.** PRD L312 says restrict to `is_active`, Camelot compatibility, and `commercial_track = 'commercial_clear'` for gear 2. The query at PRD L316-340 filters only on `entity_type`. `embedding_registry` has no such columns (PRD L216-233); the filters would need a join to `library_assets` or fields in `metadata`, which are unspecified.

**D10. The BM25 branch is wrong as written.** The `fts` CTE (PRD L324-330) has a window ordering but no ORDER BY before `LIMIT 40`, so the 40 rows returned are arbitrary, not the top 40 by rank. The `vec` CTE puts a `ROW_NUMBER() OVER (ORDER BY embedding <=> ...)` over the full table, which forces a full scan and defeats the HNSW index (PRD L316-322). `ts_rank_cd` is cover-density ranking, not BM25, but the spec calls it BM25 (L158, L312 heading).

**D11. Camelot energy-boost rule conflicts with the standard rule.** PRD L389-390 allows `(N2 - N1) mod 12 in {1, 2}` with no letter constraint, which permits a +1 step that changes letter. That conflicts with the fifth-step rule (L388, letter must match) and with standard Camelot compatibility. Clarify.

**D12. Single-bass and sub thresholds drift.** `< 150 Hz` (PRD L394), `< 120 Hz` mono-sub (L449, `hard.mono_sub_120hz` in L185), `ReaEQ HPF @ 110 Hz` (L416), `24 dB/oct HPF >= 180 Hz` crossover (L394), vocal HPF 100 Hz (L417). Pick one set and define each.

**D13. Fingerprint solo window has no producer.** `generations.owned_solo_start_sec/end_sec` (PRD L199) are written by an unnamed process. The QA check reads "`.rpp` telemetry" (L450) with no defined export. Gear 2 and the solo window depend on it.

**D14. Official-sound gate is manual.** `official_sounds.status` moves to `live_on_tiktok` by unspecified means (PRD L207; no API for SoundOn or DistroKid per L22). The "hard DB publish check" (L635) is only as good as the person typing the status. `clip_elements` is cited (L207) but undefined. `posts.official_sound_id` (L209) is a second linkage with no rule for which one governs.

**D15. Grader conflict has no resolution for later reversals.** PRD L103-105 covers the first grade only. If Grayson accepts (in_library), then Bryson rejects later, the spec does not say whether the song is demoted, whether library assets are deactivated, or what `pending_curator` means after Bryson's override.

**D16. Weekly lesson synthesis has no defined read path.** PRD L534 has Claude/Codex analyze `decision_outcomes`. `wfdj_readonly` is only mounted in Grayson's Neon MCP (PRD L180). The spec does not say which identity Bryson's Claude uses or whether it can read `decision_outcomes`.

**D17. Idle billing can extend past the lease.** The idle countdown pauses while a claimed job lease is valid (PRD L513). `WORKER_LEASE_TTL_SEC=900` (L503) means a crashed worker holds the countdown for up to 15 minutes, then the idle timer runs again. Bounded by the 4h cap, but the claim is that idle stop is 20 minutes; the real worst case is about 35 minutes. Document it.

---

## 4. Technical feasibility flags

Verified by web search where stated; otherwise marked unverified.

**F1. gemini-embedding-2 (verified in part).** Google launched "Gemini Embedding 2" as a natively multimodal model covering text, image, video, audio and PDF with MRL, output dimensions 128-3072 (768, 1536, 3072 recommended). The Gemini API ID is `gemini-embedding-2-preview`; Vertex docs show a later GA id `gemini-embedding-2` (April 2026) while other doc versions still show preview. The PRD's internal `model_code` string is fine, but the API id used at call time must be checked. Unverified: audio clip duration limit (doc says 180 s, PRD says 30 s), audio input format (PRD says 16 kHz mono AAC/WAV), and the PRD's claim that the model handles music well. Migration 0011 itself notes "Music/ambient may trail speech quality". The 1536 truncation has no recall evaluation in either doc. E9 eval set is the only mitigation and the PRD dropped it.

**F2. Qwen3.8-27B (verified in part).** A Qwen3.8-27B model card exists on Hugging Face under the Qwen org. Reported specs: 27B parameters, hidden size 5120, 64 layers, native context 262,144 (extensible to 1M), vision-language, thinking mode on by default. Unverified: the PRD's "FP8+MTP" variant (PRD L580), the `qwen3` reasoning parser and `qwen3_coder` tool parser flags for this model, and benchmark-based claims. Mixed-up model naming from community re-uploads should be ignored.

**F3. VRAM budget on RTX PRO 6000 (96 GB) is not computed.** Weights at FP8 are roughly 27 GB. KV cache at 262,144 tokens with 64 layers, hidden 5120 and an unknown KV-head count can be tens of GB at bf16. Compute from the real config (KV heads, head dim, KV dtype). vLLM's `gpu_memory_utilization` then leaves little headroom for the deconstruct models (BS-RoFormer, HTDemucs, allin1 with NATTEN, Whisper large-v3-turbo, WhisperX wav2vec2 alignment, BTC) that run on the same pod after vLLM is up (PRD L368, L580). The spec must set a VRAM plan or run deconstruct before vLLM loads.

**F4. allin1 segment labels (verified in part).** The allin1 package's label vocabulary is `start, end, intro, outro, break, bridge, inst, solo, verse, chorus`. There is no `drop`. PRD L376 lists `drop` as an output label, PRD L192 uses `"label": "drop"` in the example, and PRD L380 slices on drop boundaries. Either a custom label mapping (drop = break/inst heuristics) or a fine-tune is needed. Also verify the package's dependencies on madmom and NATTEN for the target CUDA image; installs have been brittle historically (unverified here).

**F5. Demucs maintenance.** The `facebookresearch/demucs` repository status should be checked before pinning `htdemucs_ft` in the image (PRD L375). Unverified.

**F6. BTC on the "other" stem.** PRD L378 runs BTC on `other_htdemucs.wav`, which excludes bass and vocals. Chord-root recognition usually benefits from the bass line and full mix. Expect lower accuracy; benchmark against the full mix. Unverified.

**F7. WhisperX on sung vocals.** Forced alignment uses a per-language wav2vec2 model. Singing with heavy effects or a mashup mix has poor lyric accuracy. The PRD's "exact millisecond start/end for every lyric word" (L379) overclaims. Unverified accuracy; benchmark on a handful of tracks.

**F8. Matchering "no phase warble" (unverified).** PRD L440 claims Matchering aligns FIR tonal balance, RMS and M/S "without phase warble". Matchering is a reference-matching tool with its own limiter. The claim needs a listening or spectral test. Unverified.

**F9. Loudness targets versus loudnorm.** PRD L442 asks for two-pass `loudnorm` to -8.8 LUFS integrated with -1.0 dBTP true peak. A linear gain cannot raise an arrangement to -8.8 LUFS under a -1.0 dBTP ceiling without a limiter; FFmpeg loudnorm's dynamic mode limits the result rather than hitting target reliably. Expect misses against the [-9.5, -8.2] tolerance window. Also `ReaLimit` (L441) is referenced as an alternative without a stated plugin path; verify it exists in the target REAPER build. The QA window [-10.5, -7.5] (L448) and tolerance [-9.5, -8.2] (L442) are different and should be reconciled.

**F10. Sub-bass mono check.** PRD L449 says L/R correlation of lowpassed channels `r < +0.20` "guarantees" mono-club behaviour. A correlation threshold on the lowpassed signal does not guarantee cancellation-free mono summing; use a mono-fold level check. Unverified as a guarantee.

**F11. REAPER on headless Linux.** REAPER x86_64 for Linux exists, and ReaScript Lua/Python bridges are feasible under Xvfb with a null audio device. Unverified: "10-30x real-time" offline render with plugin-heavy projects (PRD L400); Python ReaScript on Linux requires a matching Python shared library, which the spec does not mention; `-batch`/`-nosplash` headless startup flags are not specified; the commercial license must cover the pod (T10, L666).

**F12. élastique version strings.** PRD uses `élastique 3.3 Pro` (L391), `élastique 3.3.3 Pro — Preserve Formants (Most)` (L417) and `élastique 3 Pro Formant` (L428). Use the exact label REAPER shows in its menu; unverified.

**F13. Custom JSFX and plugin names.** `WFDJ_Transition_Washout.jsfx` (L419) and `JS: Bass Manager / Mono Maker` (L420) are custom or unverified stock names. Confirm the JSFX exists in the repo or the REAPER build before the template is referenced.

**F14. Tool name mapping for the proxy.** PRD gates `track.delete`, `render.overwrite`, `lua.execute`, `project.clear` (L405). These are spec names; TwelveTake's ~187 tools (agent manual L40) use their own names. The proxy must map real names and must cover all mutators, not just these four. Unverified mapping.

**F15. cli-anything-reaper and dsh-reaper-mcp.** The manual says the REAPER harness may need to be built (L65) and that `dsh-reaper-mcp` should be vetted on a Linux pod (L40, L53). The PRD treats both as existing and gates them through a proxy (L401-405). The build-or-adopt decision is missing.

**F16. Jev 1.14 and the Neon gateway endpoint.** Jev and `typesafeai-jev-1-14-0` (rag L165, neon L31, PRD L342-352) are not publicly documented here; the four call-site JSON schemas (PRD L348-351) are design only. Verify the endpoint, auth header, schema and latency against the live gateway before depending on fail-closed behaviour.

**F17. ScaleDown CDM.** Unverified external product. The rag doc makes CDM an optional Phase 1 item (rag L128); the PRD makes it a 12,000-token trigger in the MVP flow (PRD L353). Treat as Phase 1.

**F18. Gemini audio embedding for stems (pod vs ttt-ci).** Also see D2. Embedding a 30 s slice every few seconds on the pod is fine; the credential gap is the real blocker.

**F19. SoundCloud API.** Doc says the API app needs Artist Pro (progression L25); PRD L63-64 and L365 assume it works. Verify current SoundCloud developer access and whether a bot can add tracks to a playlist via the API. PRD L184 says `downloadable` is "<10%" of commercial tracks; unverified. Also SoundCloud's API terms should be checked for playlist automation.

**F20. TikTok Display API and Official Sounds.** Claims unverified here: Display API omits saves (PRD L461), SoundOn and DistroKid have no indie upload API and take 2-7 business days (L22), and the "hard publish gate" can be checked by DB. Display API for unaudited apps is restricted to private-visibility data; the app audit status must be confirmed before the nightly cron (PRD L462) can run.

**F21. Cost numbers.** $2.69/hr for RTX PRO 6000 (PRD L285) and "~15-25 s per song deconstruction" (L368) are unverified. The deconstruct chain (two separators, allin1, BTC, Whisper plus alignment, Gemini embeds) is unlikely to be 15-25 s per song on a single pod without benchmarks.

**F22. pgvector and Postgres DDL.** `vector(1536)` with HNSW m=16, ef_construction=64 (PRD L227, L232) is valid. The `gpu_sessions` singleton partial unique index on `((1))` (PRD L289-291) is a common idiom but verify against migration 0009. The `ROW_NUMBER` full-scan issue is in D10.

**F23. Grayson's Neon MCP and `wfdj_readonly`.** PRD L180 mounts `wfdj_readonly` into Grayson's Neon MCP. Confirm Neon MCP's readonly flag (neon L59) is set, not only the DB role.

---

## 5. Underspecified areas needing more technical depth

1. **Embedding pipeline contract**: exact `embed_multimodal()` input formats per modality, the audio staging format (16 kHz mono vs stereo 44.1), chunk sizes and overlap (E8), handling of PDFs over 6 pages, task type hints, and retry/rate limits.
2. **Credential and process placement**: which process calls Gemini (ttt-ci or pod), which env var names are used (C10), and the pod secret list.
3. **Pod VRAM and scheduling**: how deconstruct jobs share the GPU with vLLM; batch sizes; order of model loads; fallback when OOM.
4. **Storage and render lifecycle**: upload step for renders and masters to Shared Drive or R2, the URI write-back, and what happens to `/studio/projects` on teardown.
5. **Post registration and scoring**: how a manually posted TikTok becomes a `posts` row with `platform_post_id`; how screenshots are linked; what happens when no saves are captured (null score handling in pop triggers and the 15-post floor).
6. **Experiment assignment**: randomization, arm definitions, how exploration posts count toward the proof law (D6).
7. **Lesson lifecycle formulas**: confidence decay formula and floor, challenge-test selection, contradiction resolution rules, and how `learning_events` are emitted. PRD does not define `learning_events` at all.
8. **Taste and dataset exports**: `taste_snapshots` and `dataset_exports` schemas; manifest row formats; Drive folder rules; checksum method. Doc detail is dropped.
9. **Genre card empirical update**: how the >= 50 analyzed-song threshold is computed and how sample counts and confidence are re-derived (PRD L533).
10. **Work ledger schemas**: columns for goals, initiatives, work_items (with correct status enum), work_checkins; Slack command grammar; `/questions` behaviour.
11. **Rubric and highlight parsing**: Slack modal fields and validation; parsing of `m:ss-m:ss label` into `song_highlights`; snapping rules to `allin1` downbeats (PRD L380) when downbeats are missing.
12. **Theory validator spec**: exact rules for Camelot (D11), tempo ratio (PRD L392), phrase boundary (L393), single-bass and single-vocal windows (L394), MIDI range checks (L395), and error JSON format returned to dsh.
13. **Proxy spec**: real tool-name mapping (F14), path-jail rules for realpath symlinks, undo-block wrapping for every mutator, and the Jev gate verbs list (C11).
14. **Golden paths #1-#4**: define them (manual L163-170 is the only source) with pass/fail criteria.
15. **Mono-sub and loudness QA**: exact measurement method and reconciliation of the loudness windows (F9, F10).
16. **Matchering reference selection**: how the genre reference WAV is chosen, its licensing, and how the reference is kept out of the output.
17. **Pod role grants**: complete grant matrix for `wfdj_music` against every write the pod performs (D3).
18. **Grader precedence reversals**: state machine for later accept/reject changes (D15).
19. **Jev call contract**: request/response schemas, timeouts, retry, and how outages change each call site beyond the summary table (PRD L348-351).
20. **Lesson-application and outcome linkage**: how `lesson_applications` are written when a plan cites a lesson (learning L35, PRD L532) and how the outcome is attached.

---

## Summary

1. PRD absorbs the core architecture from these six docs (gemini-embedding-2 at 1536, Neon pgvector, Jev rerank with RRF fallback, library-first progression, Neon AI Gateway for Jev) but drops much learning-ledger, work-ledger, dataset-export and eval-set detail, and never defines the golden paths it cites.
2. Hard contradictions include the song status enum (PRD L162-164 vs migration 0010 and progression L65), work-item status (PRD L293 vs migration 0012), embedding modality and registry shape (PRD L216-233 vs migrations 0001, 0006, 0011), Jev threshold (0.35 vs 0.55), audio clip length (180 s vs 30 s), and poll cadence (3 vs 5 min). Env var names (GEMINI_API_KEY, NEON_AI_GATEWAY_TOKEN) also differ.
3. Data-flow errors that block the pipeline: songs reach `in_library` before any audio exists (D1); audio embeddings are made on the pod without a Google credential (D2); the pod role cannot write the tables it needs (D3); renders and projects sit on ephemeral pod disk (D4); saves, the primary learning signal, are not reliably captured (D5); the proof gate excludes the experiment arm (D6); and the BM25 CTE and full-table window defeat correct retrieval and the HNSW index (D10).
4. Feasibility flags to verify first: Qwen3.8-27B VRAM at 262k context on 96 GB alongside deconstruct models (F3); allin1 has no `drop` label (F4); loudnorm cannot reliably hit -8.8 LUFS under -1.0 dBTP without a limiter (F9); REAPER headless Python/offline render speed (F11); Jev endpoint and ScaleDown are undocumented externals (F16, F17); gemini-embedding-2 API id is preview versus GA and audio limits are unverified (F1).
5. Underspecified and needing technical depth: embedding contracts and chunking, pod VRAM scheduling, render storage lifecycle, post registration and scoring inputs, lesson decay and experiment assignment formulas, work-ledger and taste/export schemas, the Camelot and tempo validator spec, the proxy tool-name map, and the golden-path definitions.
