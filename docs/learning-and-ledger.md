# Recursive learning + work ledger (PRD gaps)

The music brain already has *pieces* of a learning loop (`lessons`, `decision_log`, `feedback_events`, experiments). It does **not** yet have a clear **work/goals ledger**, and several “gets better as we use it” loops are under-specified. This doc closes those gaps.

Companion: [`music-brain-spec.md`](music-brain-spec.md), [`progression-pipeline.md`](progression-pipeline.md), [`rag-embeddings.md`](rag-embeddings.md).

---

## 0. Two ledgers (do not conflate)

| Ledger | Question it answers | Tables |
| --- | --- | --- |
| **A. Learning ledger** | What did we believe, try, learn, prove, or retire? | lessons, evidence, decision_log/outcomes, experiments, contradictions, learning_events |
| **B. Work ledger** | What are we trying to achieve, what’s in flight, what’s blocked, what’s next? | goals, work_items, initiatives, check-ins |

Agents (Claude/Codex/Qwen) and humans must be able to read **both** from Slack (`/goals`, `/work`, `/learn status`).

---

## 1. Recursive learning — what exists vs what’s missing

### Already in PRD/schema (keep)

- Append-only `feedback_events`, `decision_log`, snapshots, provenance  
- `lessons` + `lesson_evidence` + approve in Slack  
- Proof gate (N + two weeks), exploration %, actor_type purity  
- Nightly metrics / weekly lesson proposals (described)  
- `learning_metrics_daily` stub  

### Gaps to close (were thin or missing)

| Gap | Why it matters | Fix |
| --- | --- | --- |
| **Close the loop** | Decisions recorded but outcomes often never linked back | Require `decision_outcomes` when a grade/post_score lands for that generation |
| **Lesson application log** | “Proven” lessons unused in makes = dead knowledge | `lesson_applications` — every cite in a plan + later outcome |
| **Contradiction / challenge log** | Monthly audit is prose-only | `learning_contradictions` — claim vs counter-evidence, resolution |
| **Confidence decay job** | Stale lessons stay “proven” forever | Scheduled decay + Slack “reconfirm?” |
| **Learning event stream** | Hard to see “what the brain learned this week” | Append-only `learning_events` (proposed / approved / proven / retired / decayed) |
| **Taste / model versions** | RAG grows but no versioned “taste snapshot” | Periodic `taste_snapshots` (export pointer + notes) for rollback/compare |
| **Failure memory** | Rejects and bad makes under-used | Explicit negative library / failed_generation reasons in RAG |
| **Playbooks / skills** | Agents reinvent ops each session | `playbooks` — named procedures the system (and humans) reuse and refine |

**Recursive loop (locked, operationalized):**

```
act (make / post / grade)
  → log decisions + feedback
  → score outcomes
  → update lesson applications / evidence
  → propose or challenge lessons
  → human approve
  → embed into RAG
  → next act retrieves proven lessons + library_assets
  → (monthly) decay / contradict / retire
```

If any arrow is missing in code, the system is **not** recursive yet—only logging.

---

## 2. Work ledger — goals, work, “where we are”

### Problem
Bryson is technical; Grayson is not. Without a ledger, “what are we working on?” lives in chat scrollback. Agents also need durable goals so `/music make` and ops work align with the December 2027 stage goal—not random output.

### Concepts

| Concept | Plain language | Example |
| --- | --- | --- |
| **Goal** | Outcome we want | “Main-stage Texas by Dec 2027” / “Ship 3 owned sounds in Q1” |
| **Initiative** | Multi-week bet under a goal | “Country–EDM double-down sprint” |
| **Work item** | Concrete todo | “Grade 5 WFDJ Review tracks” / “Connect SoundCloud Pro” / “Cut drop from Song X” |
| **Check-in** | Status pulse | Sunday: done / blocked / next |

### Status model (work items)

`backlog` → `ready` → `in_progress` → `blocked` → `done` | `cancelled`

### Slack UX (simple)

| Command | Effect |
| --- | --- |
| `/goals` | Active goals + progress one-liner |
| `/goals add …` | New goal (Bryson; Grayson can suggest) |
| `/work` | My open items / team board |
| `/work add …` | New work item (optional goal link) |
| `/work done` | Complete current / by id |
| `/blocked …` | Mark blocked + reason |
| `/checkin` | Prompt Sunday pulse → writes check-in rows |

Bot can also auto-create work items from pipeline events (e.g. “index failed on song Y”, “lesson awaiting approval”).

### Agent rules

- Before a big `/music make`, retrieve **active goals + ready work items** + proven lessons + library; **Jev** reranks/routes (see [`jev-decisions.md`](jev-decisions.md)).  
- After make/post, suggest work-item updates (“Grade this candidate”, “Release sprint?”).  
- Never invent goals silently—propose in Slack for human confirm.  
- Log Jev probabilities on plan decisions into `decision_log.payload`.

---

## 3. Other similar systems the PRD was missing

These are the same *kind* of thing as a ledger: durable memory of **direction, obligation, and change**.

| System | Purpose | MVP? |
| --- | --- | --- |
| **Work ledger** (§2) | Goals / initiatives / todos / blockers | **Yes** |
| **Learning ledger** (§1) | Lessons lifecycle + contradictions + applications | **Yes** (extend existing) |
| **Ship / content calendar** | Planned posts vs shipped; cadence debt | Yes (lightweight) |
| **Cost ledger** | GPU $ / day, session reasons, budget alerts | Yes (ties to `gpu_sessions`) |
| **Open questions register** | Undecided product calls (artist name, etc.) with owner + due | Yes |
| **Partner commitments** | “Grayson grades by Fri”; “Bryson buys Artist Pro” | Yes (work items + assignee) |
| **Brain changelog** | What changed in rules/lessons/prompts this week | Yes (from `learning_events`) |
| **Playbook registry** | How we do Slack review, release, idle GPU, deploy | Yes (seed from docs) |
| **Run / agent session log** | What Claude/Codex/Qwen did in a session | Stub → Scale |
| **Incident / ops log** | Bot down, embed fail, SC poll fail | Yes (`#wfdj-ops` → table) |
| **Hypothesis / bets board** | Explicit bets beyond schema `experiments` | Can map onto `experiments` + work items |
| **Audience / booking CRM** | Promoters, venues, outreach | **Deferred** (post-MVP) |
| **Rights / sample clearance log** | What we can release | Stub with commercial_track; expand later |

---

## 4. Schema (migration `0012`)

### Work ledger

- `goals` — title, description, horizon (`north_star` \| `phase` \| `quarter` \| `week`), status, target_date, success_metric, progress jsonb  
- `initiatives` — goal_id, title, status, dates  
- `work_items` — initiative/goal FK, title, status, assignee_slack, priority, blocked_reason, source (`manual` \| `bot` \| `lesson` \| `pipeline`), due_at  
- `work_checkins` — week_start, author, done_summary, blocked_summary, next_summary  

### Learning ledger extensions

- `learning_events` — append-only lifecycle stream  
- `lesson_applications` — lesson_id + planning_session/generation + outcome_ref  
- `learning_contradictions` — lesson_id, counter_ref, status (`open` \| `resolved` \| `retired_lesson`)  
- `playbooks` — code, title, body, version, active  
- `taste_snapshots` — created_at, notes, dataset_export_id / drive_path  

### Lightweight companions

- `open_questions` — question, owner, status, due_at  
- `ship_calendar_entries` — planned_at, platform, status, post_id nullable  
- `ops_incidents` — severity, source, message, resolved_at  
- Cost: views over `gpu_sessions` + optional `cost_daily` rollup (can be job-written)

---

## 5. Slack channels / cadence

| When | Learning | Work |
| --- | --- | --- |
| Daily | Auto: failed jobs → work items / ops incidents | `/work` glance |
| Sunday | Lesson approvals + brain changelog post | `/checkin` + scoreboard |
| Monthly | Contradiction pass + confidence decay | Goal progress review |

Suggested channel: `#wfdj-brain` (or reuse `#wfdj-ops` + `#wfdj-stats`) for changelog + lesson cards.

---

## 6. Build backlog (L1–L10)

| ID | Component | Done when |
| --- | --- | --- |
| L1 | Migration `0012` work + learning extensions | Tables live |
| L2 | `/goals` `/work` `/blocked` `/checkin` | Grayson can use without Neon UI |
| L3 | Auto work items from pipeline failures + “awaiting grade” | Board stays current |
| L4 | `decision_outcomes` writer on grade/post_score | Loop closes |
| L5 | `lesson_applications` on every plan cite | Usage measurable |
| L6 | Weekly lesson propose + `learning_events` | Changelog postable |
| L7 | Confidence decay + contradiction stubs | Monthly audit has data |
| L8 | `playbooks` seeded from runbooks | Agents retrieve how-tos |
| L9 | `open_questions` + `/questions` | PRD open calls tracked in DB |
| L10 | Cost rollup from `gpu_sessions` → Slack weekly | Spend visible |

---

## 7. Acceptance

- Ask Slack “what are we working on?” → bot answers from **work ledger**, not vibes.  
- Ask “what has the brain learned?” → recent `learning_events` + proven lessons.  
- A make that cites a lesson later gets an outcome linked (grade or post score).  
- Blockers are visible to both partners.  
- North-star goal row exists and weekly work items can point at it.
