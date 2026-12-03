# Restart prompt for Sol

Paste the following into a Sol session opened in `C:\worldfamousdj`.

```text
Sol, orchestrate three parallel gpt-6.1-terra agents. Implement and verify the complete WFDJ MVP, run the individual tests from the master plan, then run the full end-to-end test. Begin execution now. Work through every available path today and retain genuine production acceptance criteria for observations that mature later.

Read docs/remaining-work-sprints.md starting with “December 3 execution order”, docs/impl-plan.md and WFDJ-PRD.md §15.2. The prior audit is historical. The last integrated source is 48a4a34 on mvp/integration. The last verified production and draft PR #1 were a7f5dc9, five migrations behind that candidate. Check current branches, dirty files, worktrees, CI, release heartbeats and migration state. Include the revised plan and prompt in the shared baseline so workers can read them. Reuse prior fixes and preserve uncommitted work.

Dispatch immediately. Use isolated worktrees at the integrated baseline or its verified successor; the old Terra branches may be behind. Give each worker an owner, files, first failing assertion and evidence required for completion.

1. Studio Terra owns the Dockerfile, runtime dependencies, plugin installs, seed assets and image qualification. Fix the known gaps between pod/Dockerfile and pod/tools/check-image.sh. Run a real Linux build, offline preflight, REAPER scan and model-load probes. Capture the first failing layer. If BuildKit stalls, diagnose it, select another authorized capable builder if available, and continue the independent recipe work.

2. Control Terra owns real bridge recovery, GP4 and the worker/proxy paths. Implement the live first-restart/second-failure/incident proof in a dedicated test session. Qualify the DSH profile through the production entry point, verify crash-safe planning/resume, and exercise access, rollback and alert paths. Coordinate image-level edits through Studio.

3. Data Terra owns the test inventory, full-flow runbook or runner, E9 inputs and evidence, and database/measurement proofs. Assemble the cleared fixture and owned/reference inputs or surface exactly what is missing. Run independently labeled real retrieval, trace rights and media provenance, verify packaging and learning fixtures, and prepare the actual backup restore and timed observation checks. Record all twelve §15.2 categories plus original wave/spike tests.

Sol owns integration, release and the final run. While workers execute, reconcile the release branch with the integration tree, secure a reviewable full candidate and CI on its exact SHA, and resolve operator dependencies early. Preserve the prior request to use the VS Code browser for interactive work. Carry forward the recorded one-pod, 30-minute deconstruction approval and conditional 250 GB volume; verify preflight, balance, auto-pay and cost before use. The $10 top-up is Bryson's action. Check existing authorization before any additional spend, deployment, public post, credential rotation or disruptive operator drill. Continue all independent work while awaiting input.

After qualification, verify five stems and searchable slices using actual R2 downloads and production records. Then run the individual wave checks and the final integrated acceptance chain described in the plan, with stub mode disabled. Correlate Slack actions, database rows, GPU sessions, media digests and playable outputs through workflows A/B/C and GP1–6. Verify billing shutdown, rights/denial cases, packaging, learning, recovery and costs. Fix failures and rerun the affected tests. Attach evidence for each claim to the tested commit and image.

Use progress updates at milestones and when a decision needs my attention. Each time an agent finishes, assign its next runnable ticket. A builder timeout calls for diagnosis; a failed live test calls for repair; an external wait leaves the other lanes running. Keep the plan current so another session can resume exactly. Only return a final response when the full acceptance criteria pass, I explicitly stop you, or every remaining path requires an identified external input or elapsed observation window. In that last case, report the last verified E2E transition, each outstanding requirement, attempted recovery, owner, earliest retry and exact resume action. Keep controlled-clock 24h/72h/7d tests separate from genuine post observations. Do not declare beta complete until the twelve final-release rows pass.
```
