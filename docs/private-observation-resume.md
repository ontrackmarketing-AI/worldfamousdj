# Private observation and E9 resume checklist

Read-only preparation; no provider request, post, queue mutation or requeue. At 2026-12-03 22:14 UTC the deployed app symlink was `a7f5dc9301be`. Its watchdog code schedules `stats_pull` at the Chicago nightly boundary B + 30 elapsed minutes (normally 02:30 local; DST boundary applies) and chains `score_posts` then `nightly_rollup`. The deployed score handler keys rollup by its UTC execution date. Read-only production evidence found no succeeded jobs of these three types; December 2 and 3 scheduled stats occurrences had 184 and 222 historical failures, respectively, with last Dec 3 failure finishing 19:35:32 UTC. This is not evidence of a completed prior-day rollup. Recheck current deployed SHA and the actual next occurrence after the corrected release is deployed; do not interpret disabled-provider OCR-only behavior as actual TikTok measurement.

## Prior-day chain

Use a read-only database role/session on the tested release; substitute an ISO instant at least 48h before the occurrence. Query parent links and idempotency keys, compare `payload.scheduled_for` to the intended Chicago local occurrence, and record each job's actual state and finish. Inspect redacted `result` and error separately if failed; no secrets. Empty rows or a failed/missing child mean open evidence. Do not infer a chain merely from nearby timestamps.

```sql
BEGIN READ ONLY;
SELECT id, job_type, status, idempotency_key, parent_job_id,
       payload->>'scheduled_for' AS scheduled_for, created_at, finished_at, fail_reason, result
FROM jobs
WHERE job_type IN ('stats_pull','score_posts','nightly_rollup')
  AND created_at >= :'start_utc'::timestamptz
ORDER BY created_at, id;
ROLLBACK;
```

For a specific succeeded stats parent, follow `score_posts.parent_job_id = stats.id`, then `nightly_rollup.parent_job_id = score.id`; verify scheduled occurrence, release heartbeat and terminal success for each. A provider-disabled path may still chain without snapshots. Record actual output counts and all three IDs. If absent, wait for the next scheduled run on the fixed release; do not manually manufacture a prior observation.

## Qualifying post windows

After TikTok setup, first qualifying song and specific post authorization, record post ID and actual `published_at` T. Earliest genuine times are T+24h, T+72h and T+168h (elapsed UTC hours), not midnight boundaries. Run after each earliest instant, retain actual capture time and source. Replace `:post_id` with a psql variable holding the qualifying UUID; queries are read-only and must be run against the final production release. Controlled-clock fixture data is not a qualifying post.

```sql
BEGIN READ ONLY;
SELECT id, generation_id, official_sound_id, published_at,
       published_at + interval '24 hours' AS earliest_24h,
       published_at + interval '72 hours' AS earliest_72h,
       published_at + interval '168 hours' AS earliest_7d
FROM posts WHERE id = :'post_id'::uuid;
SELECT s.id, s.capture_method, s.scope, s.captured_at, s.hours_since_post,
       extract(epoch FROM (s.captured_at - p.published_at))/3600 AS elapsed_hours,
       s.views, s.likes, s.comments, s.shares, s.saves
FROM post_stat_snapshots s JOIN posts p ON p.id=s.post_id
WHERE p.id=:'post_id'::uuid ORDER BY s.captured_at, s.id;
SELECT id, horizon, formula_version, scored_at, api_snapshot_id, ocr_snapshot_id
FROM post_scores WHERE post_id=:'post_id'::uuid ORDER BY scored_at, id;
SELECT d.id AS decision_id, d.generation_id, o.id AS outcome_id, o.post_id,
       o.outcome_type, o.score, o.created_at
FROM posts p JOIN decision_log d ON d.generation_id=p.generation_id AND d.decision_type='plan'
JOIN decision_outcomes o ON o.decision_log_id=d.id
WHERE p.id=:'post_id'::uuid AND (o.post_id=p.id OR o.outcome_type='slack_grade')
ORDER BY o.created_at, o.id;
SELECT a.id, a.generation_id, a.outcome_linked_at, a.confidence_applied_at, a.outcome_success
FROM posts p JOIN lesson_applications a ON a.generation_id=p.generation_id
WHERE p.id=:'post_id'::uuid ORDER BY a.applied_at, a.id;
ROLLBACK;
```

Confirm the score's API and OCR snapshot IDs point to this post and appropriate window; a 72h association must point to the same generation/plan decision and real score. Retain provenance for the Official Sound and grade. A late capture is labeled with actual time, never backdated. A null sound or lesson link may be legitimate for a particular workflow but cannot prove a requirement needing that association.

## Independent E9 handoff

Give Bryson `docs/private-e9-brief-worksheet.md` and a rights-checked, playable, frozen pool with IDs hidden until blind judgments are frozen. Capture his review date, pool hash, actual eligible UUID mapping, missing relevant candidates, 20 briefs, cross-modal sidecar and rights. Do not use retrieval rankings to select labels. After explicit provider-spend authorization, collect real compatible query vectors as specified in the worksheet, hash JSONL/vector/sidecar and run `tests/rag/eval-real.ts` with `E9_DATABASE_URL`, `E9_DATASET` and `E9_QUERY_VECTORS`. Run independent per-leg and cross-modal subset comparisons separately; current runner's aggregate result does not prove A-05. Do not send prohibited SoundCloud API User Content to AI.

## Local audio vector feasibility

Checked-in `createGeminiClient` selects the deterministic hash-based stub when `WFDJ_STUB=true`, otherwise remote Gemini API or remote Vertex. `embedAudio` sends WAV bytes to those services; neither implements local learned audio inference. The local stub is not a semantic embedding and cannot demonstrate audio-vector quality or E9. A cached image-only CLIP model and speech-transcription models do not establish an installed compatible music-audio model. The approved procedural WAV may exercise local decoding and fixture wiring, but a genuinely learned compatible local audio vector requires separately provisioned model/code and an isolated index, or authorized provider inference; do not mix vectors from an unrelated model into the production Gemini vector space. No provider request or paid call was made in this check.
