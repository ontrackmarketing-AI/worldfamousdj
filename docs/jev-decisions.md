> [!NOTE]
> Superseded on conflicts by WFDJ-PRD.md v2.1 and docs/impl-plan.md.

# Jev + CDMs — decision layer for World Famous DJ

**Locked (MVP):** TypeSafe **Jev 1.14** via **Neon AI Gateway** (`typesafeai-jev-1-14-0`) — Gateway is the project’s **universal cloud-model entry** ([`neon-ai-gateway.md`](neon-ai-gateway.md)).  
**Related (Phase 1 bake-in):** ScaleDown **CDMs** (Classify / Extract / Compress / Summarize) — same *instinct* as Jev, different product  
**Role:** Structured decisions around the **small music model (Qwen)** and ops LLMs — not a replacement for either  
**Not:** Neon MCP Server — that manages Postgres/schema for coding agents; it does not proxy Jev/chat.

Companion: [`neon-ai-gateway.md`](neon-ai-gateway.md), [`rag-embeddings.md`](rag-embeddings.md), [`learning-and-ledger.md`](learning-and-ledger.md), [`runpod-ops.md`](runpod-ops.md).

---

## 0. Plain-language map

| Thing | What it does | Writes free text? |
| --- | --- | --- |
| **Qwen (music)** | Makes / mixes / tools | Yes (plans, tool calls) |
| **Claude / Codex** | Ops prose, lesson drafts, infra | Yes |
| **Jev (System One)** | Answers typed questions with **probabilities** | **No** |
| **CDM (ScaleDown)** | Classify / extract spans / compress / summarize long context | Only Summarize |

**Rule:** Generation models should spend tokens on *creating*. Decision models should spend tokens on *branching*. Especially with a 27B music model + expensive RunPod time, bad context and bad tool calls are costly — Jev/CDM sit in front as cheap gates.

---

## 1. Research: Jev vs CDM (two meanings)

### Jev (TypeSafe / Neon)

- **System One** decision model: `state` + questions → `choice` | `score` | `noul` (yes/no prob) | `box` (image region).  
- Calibrated probabilities meant for software thresholds.  
- Multi-question in one call; questions don’t see each other’s answers (share state only).  
- Context ~65K on Jev 1.14 via Neon Gateway.  
- **Does not** explain itself.  
- Recipes that work well in the wild: `rerank`, `answerability`, `route`, `model-route`, `tool-call-gate`, `verify`, `clarify`, plus **music** recipes (`next-note`, `phrase-complete`, `listener-request-kind`).

### CDM — don’t confuse the acronym

| Meaning | Who | What |
| --- | --- | --- |
| **Constrained Decoding Models** | **ScaleDown** (product) | Task models: **Classify**, **Extract**, **Compress**, **Summarize** — up to ~1M tokens; Extract returns spans + confidence; Classify can add a one-line reason; Compress shrinks tool/RAG context before an LLM sees it |
| **Causal decision model** | Community nickname for Jev’s inferred architecture | Not a separate product TypeSafe sells |

When we say **CDM** in this repo, we mean **ScaleDown’s task models**, unless noted.

### When to use which

| Job | Prefer | Why |
| --- | --- | --- |
| Many typed questions on one short state; calibrated gate | **Jev** | Native multi-question; Neon already in stack |
| Rerank 20–40 short passages | **Jev** (`rerank` recipe) | Proven pattern; independent yes/no per item |
| “Is evidence enough?” before generate | **Jev** (`answerability`) | Stops Qwen from guessing |
| Route Slack/command → handler | **Jev** or CDM Classify | Both fine; Jev if already on Gateway |
| Pull fields from a **long** Slack thread / PDF / agent history | **CDM Extract** | 1M context; offsets + confidence |
| Shrink huge tool/RAG blob before Qwen/Claude | **CDM Compress** | Saves small-model context window |
| One-label taxonomy + optional short reason | **CDM Classify** | Familiar to Jev; reason is optional extra |
| Write music / captions / lessons | **Qwen / Claude** | Decision models must not generate creatively |

**MVP lock:** Jev on Neon Gateway for all critical gates.  
**Phase 1:** add ScaleDown CDM Compress + Extract where long context hurts the 27B / Claude.  
Classify is optional if Jev already covers routing.

---

## 2. Why this matters with a *smaller* music model

Qwen3.8-27B is capable but:

- Context is precious (even at 256K — noise still hurts tool-calling).  
- Every confused tool call burns **PRO 6000** dollars.  
- It should not also be the classifier, router, and judge.

**Architecture with decision layer:**

```
Slack / brief / event
        │
        ├─► Jev route / model-route          (who should handle this?)
        │
        ├─► Gemini embed + Neon hybrid retrieve
        │         │
        │         ▼
        │   Jev rerank + answerability
        │         │
        │         ▼
        │   [optional CDM Compress] → slim context pack
        │
        ├─► Jev tool-call-gate               (is this RunPod/tool safe/useful?)
        │
        ▼
   Qwen (make/mix)  or  Claude/Codex (ops)  or  Slack human
        │
        ▼
   Jev verify / completion-gate (optional)
        │
        ▼
   decision_log + learning ledger
```

Jev/CDM **shrink the decision surface** so the small generative model only sees high-signal state.

---

## 3. Deep placement map (WFDJ)

### A. RAG / knowledge (MVP — required)

| ID | Placement | Recipe / primitive | Protects |
| --- | --- | --- | --- |
| **J1** | After hybrid retrieve | `rerank` | Bad library/lesson chunks entering Qwen |
| **J2** | After top-k | `answerability` | Makes with empty/wrong evidence |
| **J3** | Before retrieve | `route` memory stores | Wasted embed queries |
| **C1** | After J1–J2 (Phase 1) | CDM **Compress** | 27B context bloat from long citations |

### B. Agent / GPU cost control (MVP — high value)

| ID | Placement | Recipe / primitive | Protects |
| --- | --- | --- | --- |
| **J8** | Before `/music start` or heavy tool | `tool-call-gate` allow/ask/deny | Accidental overnight GPU / useless boots |
| **J9** | `model-route` | choice: qwen_music / claude_ops / jev_only / human | Don’t send ops to Qwen or music to Claude |
| **J10** | Before Drive upload / destructive job | noul “is this idempotent/safe?” | Bad worker side effects |

### C. Progression / library (MVP)

| ID | Placement | What Jev decides | Human still owns |
| --- | --- | --- | --- |
| **J11** | New playlist track | choice: review_now / defer / junk_suspect | Final grade |
| **J12** | Highlight labels | choice: drop/sound/vocal/bass/mix_move/other | Confirm in modal |
| **J13** | Accept path | noul “library-worthy?” | Accept/reject button |
| **J7** | Rubric **assist** only | score axes as suggestions in Slack | Curator/collaborator grades |

### D. Music generation loop (Phase 1 — with Qwen tools)

Use **jev-recipes music** patterns; hard theory stays in code (`rules`):

| ID | Placement | Recipe | Note |
| --- | --- | --- | --- |
| **J14** | Melody step | `next-note` | App enumerates **legal** candidates first; Jev picks among them |
| **J15** | Phrase boundary | `phrase-complete` | Cadence/rest vs continue |
| **J16** | Slack steer during session | `listener-request-kind` | mood/tempo/style/stop/unclear |
| **J17** | Section / energy choice | choice among plan options | After theory filter |

**Hard rule:** music21 / rules engine filters illegality; Jev only ranks **legal** options (same as recipe docs).

### E. Learning ledger (MVP–Phase 1)

| ID | Placement | Decision |
| --- | --- | --- |
| **J4** | `/music make` | exploit vs explore (~15–20%) |
| **J5** | Weekly lesson job | noul “worth proposing?” |
| **J18** | Contradiction pass | noul “does counter-evidence challenge lesson?” |
| **J19** | `verify` claims in lesson draft | claim supported by cited posts? |

### F. Work ledger / Slack ops (MVP)

| ID | Placement | Decision |
| --- | --- | --- |
| **J6** | New work item | score priority |
| **J20** | Incoming Slack text | `route` → review / work / music / ops / ignore |
| **J21** | `/checkin` quality | noul “actionable enough?” → ask follow-up |

### G. Long-context CDM slots (Phase 1)

| ID | Placement | CDM | Why not Jev alone |
| --- | --- | --- | --- |
| **C2** | Long Slack thread → ingest | **Extract** timestamps, URLs, “why” phrases | 1M context; span offsets |
| **C3** | Tool result (SC API dump, Drive list) | **Compress** to query | Keep Qwen focused |
| **C4** | Weekly brain changelog draft input | **Summarize** then Claude polish | Cheap first pass |
| **C5** | Huge PDF theory dump | **Classify** topic + **Extract** rules | Long doc |

---

## 4. Patterns that work well (from Jev ecosystem)

1. **Retrieve for recall → Jev for precision** — never skip retrieval and ask Jev to “know” the library.  
2. **Answerability after rerank** — relevance ≠ enough to act.  
3. **Always offer `none` / `unclear` / `review`** in choices — reduces forced wrong labels.  
4. **Thresholds per task** — calibrate on *your* labeled grades; don’t trust vendor defaults blindly.  
5. **Fail open** — Gateway down → RRF / human; never freeze `/music`.  
6. **Log every gate** — `decision_log.payload = { model, answers, threshold }`.  
7. **Don’t ask Jev to generate** — no captions, no mixes, no lesson prose.  
8. **Legal set first for music** — theory code → candidates → Jev choice.  
9. **Small model + Compress** — if citation pack > N tokens, CDM Compress before Qwen.  
10. **One winner always ranks first** on rerank — use `minRelevance` and “no answer” path.

---

## 5. MVP vs Phase 1 (bake schedule)

### MVP (must ship with first RAG/make)

- J1 rerank, J2 answerability, J3 route memory  
- J4 explore/exploit, J8 tool/GPU gate, J9 model-route  
- J5 lesson filter, J6 work priority, J20 Slack route  
- decision_log + RRF/human fallback  

### Phase 1 (with agentic DAW + long threads)

- J14–J17 music loop recipes  
- C1–C3 ScaleDown Compress/Extract  
- J18–J19 learning verify  

### Explicitly not Jev/CDM

- Final accept/reject / publish  
- Hard music theory validity  
- Writing the track  

---

## 6. Env

```
# Jev (MVP)
NEON_AI_GATEWAY_TOKEN=
NEON_AI_GATEWAY_BASE_URL=
JEV_MODEL=typesafeai-jev-1-14-0
JEV_MIN_RELEVANCE=0.35
JEV_RERANK_CANDIDATES=40
JEV_ENABLED=true
JEV_TOOL_GATE=true

# ScaleDown CDMs (Phase 1)
# SCALEDOWN_API_KEY=
# CDM_COMPRESS_ENABLED=false
# CDM_EXTRACT_ENABLED=false
```

---

## 7. Acceptance

- Qwen never sees un-reranked hybrid dumps by default.  
- Low answerability blocks a blind make (Slack gets a clear ask).  
- GPU/tool calls can be denied/asked by Jev gate with logged reason.  
- Docs distinguish **Jev** vs **ScaleDown CDM** vs community “causal CDM” nickname.  
- Music next-note / phrase gates only run on theory-filtered candidates.
