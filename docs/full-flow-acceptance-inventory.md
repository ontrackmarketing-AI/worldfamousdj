# Full-flow acceptance inventory — December 3

Baseline examined: `260cedf5679c4b60bf3983ea15fc75199436727e`. This is an operator inventory, not a production sign-off. Record for every run: release SHA and image digest, UTC time, operator, environment, command/action, expected and actual result, redacted evidence location, relevant object/job/session IDs, and cost. Status defaults to **awaiting production evidence** unless linked evidence proves otherwise. Do not put secrets or signed URLs in evidence. Do not mutate production, spend, post, rotate credentials or perform disruptive drills without the specific authorization applicable to that action.

## Existing evidence and first gate

The previous source-linked evidence is in `docs/remaining-work-sprints.md` Current evidence. The queued compatibility job `92df1cd6-a5a9-473c-9e35-8e2e7fe830a5` points at song `003505db-8c41-47c2-96fb-268da60fd646`, an approximately five-second master with no recorded source. Preserve it. It does not satisfy the full-track fixture gate. Obtain a full-length bass source master, ownership/licence and allowed processing record, reference material, and owned material with attestation from Bryson; retain hashes, duration, source, rights scope and custodian. Never infer clearance from possession. Independently judge actual indexed eligible asset IDs against 20 briefs (five each L1–L4), including a marked cross-modal subset, before collecting query embeddings. No real E9 or new provider spend is authorized by this inventory.

`tests/rag/eval-real.ts` accepts `E9_DATABASE_URL`, `E9_DATASET`, `E9_QUERY_VECTORS`; it rejects the checked-in synthetic datasets, validates actual eligible UUIDs, runs retrieval with and without audio, and prints recall. Run `npx tsx tests/rag/eval-real.ts` only with independently authored labels and real precomputed vectors. Capture per-lane and total recall >= 0.70, and separately compare cross-modal recall and overall recall with/without audio (A-05 requires no overall regression and improvement on the cross-modal subset). The runner's exit status alone does not prove that ablation condition or that either vector leg independently returned results; retain those separate queries/results. `tests/rag/D2-FIXTURE.md` documents synthetic fixture limitations.

Local component check on this baseline: `node --import tsx --test tests/packaging/packaging-and-stats.test.ts tests/learning/learning-and-backup.test.ts tests/rag/rag-and-plan.test.ts tests/learning/grade-outcome.test.ts` passed 66 tests on Windows after `npm ci`. It uses stubs and is not production evidence.

## Original wave inventory

Each row is owned by the named operator; execute exact full requirements in `docs/impl-plan.md` section 4, record the above evidence and use the indicated action as the minimum assertion.

| Wave | Command or operator action; expected assertion | Environment / owner |
| --- | --- | --- |
| 0 | `npm run typecheck`, `npm test`, pod `pytest` and CI; all pass, hygiene and banned-tool audit clean | Clean checkout / Control + Studio + Data |
| 0.5 | Run each spike below and record pass or explicitly activated fallback; five submissions | Provider/human / owners below |
| 1 | `npm run db:migrate` on isolated PG16, repeat checksum verification and role/RLS tests; 0013–0018 and prior migrations match; production read-only verification | Disposable DB then production read-only / Data |
| 2 | Control-plane CP1–CP8, CP10–CP11, reboot, AC2, TS1–TS8, authorization and rollback; expected denials and recovery | Isolated host then authorized ops / Control |
| 3 | Playlist → grade → library → hydration → text search; accept queues no GPU work | Production with approved source / Control |
| 4 | RP1–RP6/RP8–RP9 and all ten billing proofs below; session IDs and zero orphan billing | Stub first; authorized isolated live / Control |
| 5 | RP7, DAW1–DAW9, UID isolation, F-016, DAW7 and full-track deconstruction <=3 min | Qualified live GPU / Studio |
| 6 | E1–E9, independent vector legs and A-05; GP1–GP6 and workflows A/B/C with actual artifacts | Actual indexed corpus and live GPU / Data + Studio |
| 7 | Hold/release, real encode, post registration, API/OCR, 72h score and strike governor | Controlled fixtures, then authorized post / Control + Data |
| 8 | Learning, dataset, scoreboard, restore, rotation, alerts and all twelve rows below | Isolated fixtures then production evidence / Data + Control + Bryson |

## M0 spikes

| Spike / owner | Action and pass assertion; evidence / environment |
| --- | --- |
| SP-TIKTOK / Bryson | Submit five 62–90s edits, capture submit→live lag, test three sound-volume levels and Display API; verify sound-page association, unmuted clips and counts. Authorized account/post; retain timestamps and IDs. |
| SP-R2 / Control | Presigned 300 MB PUT/GET from host and pod under 15s, private bucket denied and no standing pod keys; retain hashes and timings. |
| SP-RUNPOD / Control | Verify scoped create/tag/list/terminate/404, self-termination and Tailscale; record payload and no orphan billing in approved isolated session. |
| SP-JEV / Data | Gateway score/noul/choice schema valid <2s or record approved RRF + curator fallback; authorized provider test. |
| SP-QWEN / Studio | Approved GPU benchmark >=128-token decode >=100 tokens/s, 50 calls no parser errors, cold boot <=300s, concurrent deconstruct fit; record fallback or accepted deviation. |
| SP-REAPER / Studio + Bryson | Licence review, 50 dialog-free renders, banned-tool stripping, actual plugin/preset loading and three-premaster ear sign-off; retain version, results and human sign-off. |
| SP-OPS / Control + Bryson | SoundCloud playlist access, Gemini data terms, pgvector iterative scan + 1,000-job concurrency, headless 1Password rendering; capture each result or fallback. |

## Twelve production checks

Use §15.2 for the complete assertions. The actions below identify the route and minimum evidence; a local pass does not close a production row.

| Category / owner | Action and expected evidence |
| --- | --- |
| Schema & CI / Data | Read checksum ledger and seven-day restore setting; link green CI including F-016 and DAW7. |
| Roles / Data | Run AC7, AC11–AC14 in isolated migrated DB and verify production grants/policies read-only; record each denial. |
| Access / Control + Studio | AC2/TS2/TS8 and crew restrictions; test identities and paths, show denied access. |
| Authorization / Control | Third user and collaborator attempt every restricted command/button; record denials. |
| Progression / Control + Studio | Source→card→grade→library→search→hydration→five downloaded stems, grid, sections/drop, confident key and audio-ready slices. Correlate IDs and digests; acceptance requires the cleared full track. |
| Plan / Data | Empty brief causes no GPU spend; Jev outage/curator resume; independent text/audio results and E9 >=0.70. |
| Create / Studio | GP1–6 and workflows A/B/C; both masters, critic, QA, clip provenance, rights and throughput evidence. |
| Package / Control + Data | Hold has no file; live release gives playable preview and signed links; captions/alignment, actual post, API/OCR snapshots and 72h score. |
| Billing safety / Control | Ten named demonstrations in §15.2 with session IDs and alerts; live disruptive tests require specific authority. |
| Learning / Data | Same generation grade and 72h outcomes, six independent Proof Law failures, confidence watermark, decay, checksummed private export and Sunday scoreboard. |
| Operations / Control | Authorized rollback, encrypted backup restore, rotation/re-encryption, low-disk stop and each alert. |
| Legal controls / Data + Control | Two simulated removals pause delivery, denylist blocks planning, Gear 1 cannot attach to sound. |

## Restore and observation procedure

The 6,264,536-byte production backup matched its registered digest, decrypted with the authorized age identity over stdin and restored into an isolated PostgreSQL 18.7 database in a single transaction. All six append-only table counts and checksums matched the source bounded at the backup job claim. The archive held the 18 checked migrations applied when it was made. A rehearsal then applied the remaining 11 candidate migrations to that isolated restore target. The separately specified Neon-branch drill and genuine 35 daily/12 monthly retention remain open. The available live inventory was two daily backups and zero monthly backups.

For a qualifying authorized post, record post ID, generation ID, Official Sound ID and actual posted UTC time T. Schedule and collect genuine snapshots no earlier than T+24h, T+72h, T+7d; correlate source, event time and score to that same post. Run controlled-clock fixture checks separately; they validate scheduling logic and cannot replace elapsed observations. Record any missed window and actual collection time, not a fabricated timestamp. Verify prior posts only if their provenance matches the qualifying workflow.

## Procedural test fixture

`python scripts/fixtures/generate-bass.py <empty-output-directory>` creates an original procedural 64-second mono 44.1 kHz PCM mix at 126 BPM with isolated drums, bass and lead, a designed bass entry at 32 seconds, and a SHA-256 manifest. It refuses to overwrite component files. Media stays outside Git. The generated mix SHA-256 was `3d9a56da7ada30bc51a9033d7f39d529c2b5eeb16da24be08ec52948cae0d1e5`. The production hydration validator accepted the result and FFmpeg decoded it. Bryson approved this source for the single deconstruction trial. Owned and reference inputs, real E9 judgments and an observed drop from the integrated pipeline are still required for their respective proofs.

## Private decision update

Bryson approved the original procedural fixture for one production deconstruction trial within the already authorized trial scope. This approval does not establish independent E9 judgments or replace owned/reference provenance. TikTok is deferred until the first song. Bryson approved an actual isolated backup restore using the existing break-glass identity; the orchestrator owns execution, and the identity must not be printed or exported into the record. These decisions do not authorize additional provider spend or public posting.

## December 3 additional evidence and next trial

- Hosted diagnostic run [47208995561](https://github.com/ontrackmarketing-AI/worldfamousdj/actions/runs/47208995561) passed D2 retrieval/corpus/rehydration and D5 fixtures at candidate `3cc3ad6`. This used an isolated PostgreSQL service and synthetic vectors, synthetic labels and stub embeddings; it is not real E9, production retrieval, or a deployed-release assertion. Local pgvector 0.6 failed the required HNSW setting; the hosted service supplied a compatible version.
- On isolated PostgreSQL 16 with baseline `260cedf`, the role/rights/b-roll suite passed 20 tests including AC7, AC11–AC14 and 1,000 concurrent SKIP LOCKED claims without duplicate claims. The real b-roll fixture checked an actual MP4 and immutable copy; a separate rights fixture checked clear, attested sound provenance. The D1 local transfer fixture retrieved and verified five fixture stems and one slice after expired/partial failures. D4 linked 72h to the correct plan and tested grade rollback. D5 passed decay idempotency and concurrent retry, all six proof-law negative predicates, atomic promotion and rollback. These are isolated test records, not production acceptance.
- The local stub suites tested strike pause after two simulated removals, artist/label denylist before provider/GPU calls, and backup plan construction including 35 daily / 12 monthly policy. They do not prove production strike behavior or actual retention. No production retention deletion drill was performed.
- The restored production archive listed 530 entries. Its actual data restore and six table checksums matched as recorded above. A separate timed fixture exercised the retention handler, reduced 38 daily/14 monthly in-memory objects to 35/12, and deleted zero on retry.
- The actual `export_dataset` handler ran against isolated PostgreSQL and an in-memory media store. It produced parseable checksummed JSONL with one preference, two accept/reject entries, two audio pairs and one lesson outcome. It included curator and collaborator records and excluded crowd records. Live R2 export and the Sunday scoreboard remain open.

After the authorized 64-second procedural source has been registered, hydrated, processed on the qualified image, and embeddings are ready, run on the tested release with appropriate app-role read access, R2 read credentials, FFmpeg, and stub mode disabled:

```sh
WFDJ_STUB=0 npx tsx scripts/verify-deconstruction.ts '<job-uuid>' '<distinctive-search-phrase>' '<40-character-deployed-release-sha>' 'sha256:<64-character-image-digest>' '3d9a56da7ada30bc51a9033d7f39d529c2b5eeb16da24be08ec52948cae0d1e5' own_recording
```

Obtain the job ID from that trial and a search phrase actually present in its indexed slice metadata. Capture the release heartbeat, job/song/session/pod identifiers, outputs and digest records. Independently verify the image digest against the actual provider session: the script only echoes the operator-supplied digest and does not compare it to provider evidence. The script checks five decoded, hash-matched R2 stems, slices and indexed audio self-query, beat grid, key, drop, lexical match, and three matching release heartbeats. The elapsed-time value is printed; compare it separately with the wave's <=3-minute goal. Await queued embeddings rather than claiming retrieval before they exist. Preserve the old five-second queued object.

A curated SoundCloud playlist is a later genuine-library input once Bryson creates and authorizes it. It is distinct from this procedural fixture; likes or playlist metadata alone do not provide cleared master audio. TikTok and any held public post remain deferred until the first song and explicit posting authorization.

## Legal and packaging component recheck

At data-branch baseline `6fa7f35`, `npm run build` followed by `node --import tsx --test tests/packaging/packaging-and-stats.test.ts tests/rag/rag-and-plan.test.ts tests/integration/cross-wave-coherence.test.ts` passed 51 tests. The first run encountered a missing build output and passed after building. These component tests use stubs and include strike pause and planner denylist checks. Earlier isolated PostgreSQL `sound-provenance-pg.test.ts` passed held/released eligibility, typed override actor/job/reason binding and spoof rejection.

The `cdc193b` legal-handler fixture subsequently passed on fresh isolated PostgreSQL 16 database `wfdj_legal_fixture` after all 29 candidate migrations. It invoked the real delivery handler with memory media and mock Slack: held delivery returned no links or file upload, two simulated strikes blocked even an override, and database-backed artist and label denylist checks matched. This is isolated evidence; no live delivery or external writes occurred. Existing separate database provenance fixture covered valid release and typed override identity, job and reason binding.

## Controlled-clock stats and genuine post windows

At `08405c9`, isolated PostgreSQL 16 plus a fake TikTok client exercised the actual `stats_pull` and `score_posts` handlers at T+24h, T+72h and T+168h. Three post-bound API-shaped snapshots and matching outcomes were recorded; the 72h outcome linked a lesson application. Two actual nightly-rollup calls applied its confidence watermark only once. The existing registration-clock component test covers scheduled job offsets. This is simulated data and is not a provider observation or public post.

Genuine collection is pending TikTok setup, the first qualifying song, specific authority to post, and actual post registration. Once an authorized post occurs, record its actual published instant T in UTC and its generation and Official Sound association. Earliest observations are T+24 elapsed hours, T+72 elapsed hours, and T+168 elapsed hours (seven days), respectively; if collection is delayed record the actual collection time and applicable horizon, never backdate it. T is not yet known, so no calendar dates can be asserted. Reconcile the API/OCR source snapshots, the post and 72h learning outcome to the same qualifying generation. Controlled-clock outputs cannot close those genuine windows.

## Production RAG read-only inventory

Read-only transaction on December 3 via deployed worker database connection: one library asset (`5b3f0484-da61-45b6-a467-2490614c1709`), an active research-only drop with `audio_ready=false`, belongs to song `003505db-8c41-47c2-96fb-268da60fd646`; that song is scored and awaiting deconstruction, with no master source recorded. One deconstruction job is pending; zero stems, zero owned versions and zero active audio-ready assets exist. No actual independent four-lane judgments or eligible real-asset E9 dataset were found in the repository or prior recorded evidence; database audio eligibility is presently zero. This is not a claim that all possible external judgments were searched.

The ready registry contains 631 playbook text chunks, one song text chunk and one library-asset text chunk; 633 ready stored vectors use `gemini-embedding-2-1536`, all text. Indexed lane knowledge exists: vocal-over-drop KB16 has seven stored chunks, bass-house KB23 seven, tech-house KB24 ten, dubstep KB25 ten and riddim KB26 nine. These relate respectively to L1 (rap/bass house), L2 (rap/dubstep or riddim), L3 (pop/dubstep), and L4 (country/tech house); the vocal crossover document mentions rap, pop and country. This is corpus presence, not demonstrated semantic retrieval or recall. Bass house, dubstep/riddim, tech house and open-format have one genre card each; rap, pop and country have none. The pending five-second compatibility sample remains unchanged.

E9 still needs real eligible audio/slices for the desired lanes, rights/provenance, Bryson's blind judgments for 20 distinct briefs (five/lane), and 1,536-dimensional query embeddings with separate spend authorization when needed. The approved procedural trial is useful technical input but does not itself supply all lanes, owned/reference material, or independent judgments. No provider request or embedding call was made in this inventory.
