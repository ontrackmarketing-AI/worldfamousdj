# Private E9 listening worksheet — draft briefs

Reviewer: Bryson. These prompts are a draft for blind relevance judging, not a labeled dataset. There are no approved candidates, UUIDs, or judgments in this worksheet. Five briefs per lane; twelve Gear 1 and eight Gear 2; eight cross-modal prompts (two per lane). For cross-modal prompts, relevance depends materially on the heard musical character, not a copied filename or keyword. Freeze the cross-modal flag alongside each brief and provide it as a boolean in the real evaluator dataset.

For each row, independently listen to a shuffled eligible pool without seeing retrieval rankings. Fill **relevant actual UUIDs and rationale**, **uncertain/excluded and rationale**, reviewer/date, and pool snapshot separately; do not infer relevance from examples or rankings. Gear 2 requires eligible commercial-clear material and owned-element attestation where applicable. Before judging, verify source, processing rights, playable bytes and index eligibility; SoundCloud API metadata is not audio clearance. If a brief has no eligible relevant asset, record the gap and build the pool; do not invent a UUID or silently drop the brief.

| ID | Lane | Gear | BPM | Camelot | Cross-modal | Brief | Relevant UUIDs / rationale | Uncertain or excluded / rationale |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| B01 | L1 | 1 | 126 | 5A | yes | Find a bass-house drop whose bass pulses in short, gritty vowel-like bursts with space between phrases for an assertive rap hook. |  |  |
| B02 | L1 | 1 | 124 | 4A | no | Find a four-on-the-floor bass-house drum and sub groove for a clipped 93 BPM rap verse using a 4:3 tempo bridge. |  |  |
| B03 | L1 | 1 | 128 | 7A | no | Find a bass-house transition with an eight-bar snare build, short riser and clean space for a grime-style vocal pickup. |  |  |
| B04 | L1 | 2 | 126 | 6A | yes | Find an original, cleared bass sound that starts with a rounded low note then opens into a rough, wobbling midrange without masking a rap phrase. |  |  |
| B05 | L1 | 2 | 126 | 8A | no | Find a cleared bass-house top loop and an owned rhythmic hook that leave a two-bar gap for a bilingual rap response. |  |  |
| B06 | L2 | 1 | 140 | 4A | yes | Find a half-time drop with heavy, evenly spaced metallic bass strikes and a long sub tail that could answer a sparse rap line. |  |  |
| B07 | L2 | 1 | 150 | 5A | no | Find a tearout fakeout and forceful half-time kick/snare pattern for a 75 BPM rap hook mapped at double time. |  |  |
| B08 | L2 | 1 | 140 | 6A | no | Find a dark dubstep transition with a short unpitched effect and a dry rap-vocal gap before the downbeat. |  |  |
| B09 | L2 | 2 | 140 | 4A | yes | Find a cleared original bass phrase that alternates a sustained buzzing note and a sharply gated response over half-time drums. |  |  |
| B10 | L2 | 2 | 145 | 9A | no | Find an owned chant and cleared riddim drum loop with a triplet fill suitable for a double-drop edit. |  |  |
| B11 | L3 | 1 | 144 | 7A | yes | Find a melodic dubstep passage that rises from an airy chord swell into a bright wide chord and a rough low response, leaving room for a pop chorus. |  |  |
| B12 | L3 | 1 | 140 | 8A | no | Find a half-time snare and one-bar pause transition to frame a pop anthem chorus before a heavy bass drop. |  |  |
| B13 | L3 | 1 | 150 | 5A | no | Find a melodic festival-dubstep bass glide and chord stack compatible with a 75 BPM pop hook at double time. |  |  |
| B14 | L3 | 2 | 140 | 6A | yes | Find a cleared original synth phrase whose bright, glassy upper notes alternate with a distorted lower answer without covering a sung melody. |  |  |
| B15 | L3 | 2 | 142 | 9A | no | Find an owned pop-style vocal hook and cleared half-time drums for a tension build into a dubstep drop. |  |  |
| B16 | L4 | 1 | 126 | 8A | yes | Find a rolling tech-house groove with a warm rounded bass and lightly shuffled high percussion that leaves room for a country singalong. |  |  |
| B17 | L4 | 1 | 124 | 9A | no | Find a punchy tech-house transition and acoustic guitar phrase for a country chorus, with a two-bar opening for a hook. |  |  |
| B18 | L4 | 1 | 128 | 10A | no | Find a tech-house drum groove with a crisp backbeat clap and a rolling bass line for an outlaw-country vocal edit. |  |  |
| B19 | L4 | 2 | 126 | 7A | yes | Find a cleared original low groove that bounces in short notes under dry, shuffling percussion and supports a twangy owned hook. |  |  |
| B20 | L4 | 2 | 126 | 6A | no | Find a cleared tech-house percussion loop and an owned country-style hook with an offbeat hi-hat and short reverb washout. |  |  |

## Freeze, collect vectors, resume

1. Assemble a rights-checked, playable and indexed pool; Bryson judges independently, without rankings. Record reviewer/time, index snapshot, source/rights and every relevant actual asset UUID. The current production pool has no audio-ready asset; this worksheet cannot yet be scored. Freeze these exact 20 briefs and flags, judgments and pool snapshot; hash and retain them privately. Every row needs at least one independently judged relevant eligible ID for the current E9 schema.
2. Export JSONL with each row's `id`, `lane`, `brief`, `gear`, `target_bpm`, `target_camelot`, `cross_modal` (explicit true or false), and `relevant_asset_ids`; leave the evaluation unrun until all blanks are resolved. Keep human notes separately. The real runner requires a nonempty marked subset and reports its lane coverage, rejects the checked-in synthetic datasets and checks real indexed eligibility. This worksheet's two per lane are a voluntary design, not an acceptance threshold. Avoid sending SoundCloud API User Content to embedding or other AI services.
3. After confirming rights and receiving explicit authorization for any new provider spend, collect one real 1,536-dimensional text query vector per frozen brief using the same model/config as the indexed corpus: `HttpGeminiClient.embedText(brief, GEMINI_QUERY_TASK_PREFIX)` with `gemini-embedding-2`, dimension 1536; the prefix is `task: search result | query: `. Do not use stub vectors. Save a private JSON object `{ "B01": [/* 1536 finite numbers */], ... }`, one nonzero vector for each exact brief ID; record provider/model, input hashes, index snapshot, collection UTC and cost without storing the API key. A dedicated approved one-off collector is still required; no collector was run or provider called while preparing this worksheet.
4. Set `E9_DATABASE_URL` to the approved corpus database, `E9_DATASET` to the frozen independent JSONL, and `E9_QUERY_VECTORS` to that mapping. From the tested release run `npx tsx tests/rag/eval-real.ts`. Save output and dataset/vector hashes with release SHA. The runner reports overall, per-lane and marked-subset recalls with audio enabled and disabled, plus per-brief text/audio vector-leg hit counts. It fails unless overall and each lane reach 0.70, both vector legs return at least one hit across the set, overall recall does not fall with audio, and the marked subset strictly improves. If any condition fails, record the result and apply only an explicitly accepted fallback.

## Exact vector-leg qualification and source preflight

On the reviewed candidate checkout, record `git rev-parse HEAD` and `git status --short`; use a clean commit or separately capture and identify every local diff. Verify the same SHA is present in the release evidence and record the model code, corpus snapshot, frozen dataset/vector hashes and access role. Do not combine results from different source commits or index snapshots. Once Bryson's labels, compatible precomputed vectors, rights and any needed spend authorization exist, run from that checkout:

```sh
E9_DATABASE_URL='<approved-read-connection>' E9_DATASET='<absolute-frozen-judged-jsonl>' E9_QUERY_VECTORS='<absolute-frozen-vector-json>' npx tsx tests/rag/eval-real.ts > '<private-evidence-output.json>'
```

The runner calls `retrieveAssets` with independent SQL text/audio vector subqueries; `independentLegs.perBrief` counts returned fused-candidate hits carrying each subquery's `textRank` and `audioRank`, and `textBriefs`/`audioBriefs` summarize briefs with at least one of each. Both counts must be nonzero for its exit gate. This establishes per-leg returned-hit presence, not independent-leg recall, absence of filtered-out candidates, or a human judgment. Save the output, exact SHA and input hashes; if deeper leg-only recall is required, execute separately scoped text-only/audio-only queries against the same frozen index and report their results independently. No provider request is made by this runner; it consumes precomputed query vectors. Real evaluation has not been run.
