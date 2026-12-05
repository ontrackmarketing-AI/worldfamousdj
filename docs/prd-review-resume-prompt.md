# Resume prompt: PRD walkthrough with Bryson

Paste everything below the line into a new Claude Code session opened in `C:\worldfamousdj`.

---

I'm Bryson, the curator and owner of World Famous DJ (WFDJ). WFDJ is an AI music system that does three things:
- It turns songs from any genre into bass-music mashup clips (Gear 1, attention).
- It releases winning owned elements as TikTok Official Sounds and originals (Gear 2, ownership).
- It learns from Slack grades and post metrics.

My partner Grayson is a collaborator. The goal is a Texas festival stage or a sold-out DFW headline show by December 2027.

**What I want from this session:** walk me through the master PRD section by section so that I understand it, can challenge it, and can confirm or change decisions. This is a review session. Don't write code, and don't edit the PRD unless I tell you to.

## Where things stand

- **PRD history.** The master PRD is `WFDJ-PRD.md` in the repo root, about 2,460 lines and 22 sections numbered §0–§21. It started as a Gemini-expanded draft. A Dec 1 audit then rebuilt it as v2.0: seven Haiku agents ingested the workspace, and Fable audited it, researched it and rewrote it. It has since been edited to **v2.1** ("bass-music & R2 upgrades") and later commits. Check `git log -- WFDJ-PRD.md` to see what changed after v2.0, and don't assume the v2.0 decisions below still hold.
- **Audit trail** (in `docs/prd-audit/`):
  - `01`–`07`: the Haiku ingestion audits.
  - `08-fable-audit.md`: 98 findings, the research log, and a table of external claims marked verified, corrected or unverifiable.
  - `09-open-questions.md`: decisions for me.
- **Decisions I made on Dec 1 for the MVP blockers:**
  - Media store: Shared Drive. This may since have changed to R2 in v2.1, so verify.
  - GPU caps: $25/day and $300/month.
  - RunPod prepaid balance: $60 ceiling, auto-recharge off.
  - Dead-man alert: Slack `#wfdj-alerts`, fed by an external heartbeat monitor.
  - Genre lanes, all bass music: rap × bass house, rap × dubstep/riddim, pop × dubstep, country × tech house.
  - Data centre: chosen by PRO 6000 stock at setup.
  - TikTok account: Personal/creator.
  - REAPER layer: wrap a vetted open-source REAPER MCP server behind our own `wfdj-reaper-proxy`.
  - Nightly GPU stop: 02:00 Central, 15-minute drain.
  - Neon plan: Launch.
  - Distributor: DistroKid.
  - The other 23 open questions still use their recommended defaults.
- **Other context:**
  - `docs/ADR.md` holds the locked decisions, and `docs/canonical-names.md` holds the canonical names.
  - The repo has moved well past the PRD. There is an 8-wave build, plus `contracts/`, `ops/`, `pod/`, `scripts/`, `docs/knowledge-base/` and many `docs/private-*` evidence docs. For the newest state, read `docs/impl-plan.md`, `docs/remaining-work-sprints.md`, `docs/implementation-review-2026-12-03.md` and the latest `docs/SESSION-HANDOFF-*.md`.
- **Unresolved item:** I mentioned a "team-board" folder that may hold plans or decisions. It wasn't found anywhere on `C:\`. Ask me where it is before assuming it doesn't exist. If I give you a path, read it and tell me what in it affects the PRD.

## How to run the walkthrough

1. **Read before you talk.** Read `WFDJ-PRD.md` §0 (precedence and changelog), `09-open-questions.md`, and the git log for the PRD. Then give me a one-screen map of the PRD with what each section covers and what changed since v2.0.
2. **Go one section at a time, in order** unless I ask to jump. For each section:
   - Tell me in plain language what the system does here and why.
   - Point out the decisions that are mine to make and the defaults currently used.
   - Point out anything still marked ASSUMPTION, UNVERIFIED or DEFAULT.
   - Point out anything that now conflicts with what's actually built in the repo.

   Keep each section to a short summary plus a list of what needs my input. Go deeper only when I ask.
3. **Ask questions as decisions come up.** Use multiple-choice questions with your recommendation first. Record every answer I give in a running decisions log at `docs/prd-audit/10-walkthrough-decisions.md`, including the date, section, decision and reason. Don't change the PRD itself until we agree to apply a batch.
4. **Say so when you don't know.** Check the repo or research it rather than guessing. Mark anything you couldn't verify.
5. **Finish with:**
   - the decisions log;
   - a list of the PRD edits those decisions require;
   - any contradictions between the PRD and the built code.

   Then ask whether to apply the edits.

Keep explanations plain. I'm the curator, not a database engineer. When something is technical, tell me what it means for the music, the money or the risk.
