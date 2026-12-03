# E9 independent judging starter

Bryson is the independent reviewer. This worksheet prepares the evaluation; it does not supply relevance judgments or establish rights. Current SoundCloud likes contain discovery metadata only: they are not audio files, verified processing rights, source masters, or playable retrieval assets. No extracted tracks were established for this evaluation at preparation time.

## Prepare an eligible listening pool

1. For each real candidate, retain its database asset UUID, human-readable title and source, duration, component type, SHA-256, processing rights and Gear 1/2 eligibility. Attach the rights evidence and, for owned elements, the producer's originality attestation. Include a full-length bass-music source with a clear drop, an independently sourced reference, and genuinely owned material. Identify the responsible owner and allowed use; do not infer rights from likes or a download.
2. After the normal workflow extracts and indexes real slices, verify audio-ready records, actual media download and digest, and the embedding model and content hashes. Record the index snapshot date and IDs. Check that each candidate is eligible for its brief's gear and that audio actually plays.
3. Use checked-in playbooks and manual genre/theory descriptions to prepare brief vocabulary and a lane-balanced pool. They provide context only, not audio ground truth or a substitute for judging audio. Avoid making labels by inspecting retrieval rankings.

## Blind judging

Write 20 distinct briefs: five each for lanes L1–L4. For every brief, record intent, gear, target BPM/Camelot, and whether it tests cross-modal audio similarity. Give Bryson a shuffled, de-identified eligible candidate pool and ask him to listen independently, selecting every usable asset and recording a concise reason. Capture reviewer identity, date, candidate pool version, exclusions and uncertainty. Resolve ambiguity before opening ranked retrieval results; freeze the dataset and checksum it. Do not invent asset UUIDs or generate labels from the retriever.

Use one JSON object per line in the dataset shape of `tests/rag/e9.jsonl`, replacing example identifiers with real eligible database UUIDs; retain reviewer notes separately. Build a JSON mapping brief ID to its real 1,536-dimensional query vector. Confirm provider costs and obtain authorization before creating new vectors. Set `E9_DATABASE_URL`, `E9_DATASET`, and `E9_QUERY_VECTORS`, then run `npx tsx tests/rag/eval-real.ts` against the frozen indexed snapshot. Record overall and each-lane recall@8, independent text/audio leg evidence, and full versus audio-disabled recall for the whole set and the marked cross-modal subset. A-05 requires no overall recall loss and a cross-modal improvement. The runner's overall pass alone does not establish A-05.

## Review sheet — duplicate for each brief

- Brief ID / lane / gear / target BPM / Camelot:
- Musical request and cross-modal test (yes/no):
- Pool version and rights filter:
- Relevant actual asset UUIDs and listening rationale:
- Excluded or uncertain candidates and rationale:
- Reviewer / UTC date / dataset checksum after freeze:
