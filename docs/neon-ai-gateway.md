# Neon AI Gateway + Neon MCP (locked for WFDJ)

**Locked:** **Neon AI Gateway** is the project’s **universal model gateway** — one credential, one base URL, many models (chat, embeddings catalog, **Jev** decisions).

**Also available:** **Neon MCP Server** (`https://mcp.neon.tech/mcp`) — for agents to **manage Neon** (SQL, schema, branches). That is **not** a universal MCP that proxies every LLM call.

Companion: [`jev-decisions.md`](jev-decisions.md), [`rag-embeddings.md`](rag-embeddings.md), [`ttt-ci-bootstrap.md`](ttt-ci-bootstrap.md).

---

## 1. Two different Neon “AI” surfaces (do not conflate)

| Surface | What it is | Use in WFDJ |
| --- | --- | --- |
| **AI Gateway** | OpenAI-compatible HTTP API on your **branch**: `/v1/chat/completions`, `/v1/embeddings`, `/typesafe/v1/systemone` (Jev) | **Production** path for cloud models + Jev |
| **MCP Server** | MCP tools to create branches, run SQL, inspect schema, check gateway availability | **Dev / Claude Code / Codex** on ttt-ci — DB ops, not music make |

Neon docs: MCP is aimed at **local/IDE** workflows; prefer careful scopes; not a substitute for AI Gateway.

---

## 2. AI Gateway as universal entry (locked)

```
ttt-ci / dsh / workers
        │
        ▼
Neon AI Gateway  (NEON_AI_GATEWAY_BASE_URL + TOKEN)
        ├── /v1/chat/completions     → Claude/GPT/Gemini/Qwen-cloud (ops helpers as needed)
        ├── /v1/embeddings           → gateway embedding catalog (optional)
        └── /typesafe/v1/systemone   → Jev decisions (MVP required)
        │
        ▼
Neon Postgres (same project/branch) ← data + pgvector
```

**Exception (still locked):** Music **Qwen3.8-27B FP8** stays on **RunPod vLLM** inside **dsh** — too big/expensive for gateway round-trips; gateway does **not** replace the music GPU.

### What goes through the gateway

| Call | Via Gateway? |
| --- | --- |
| Jev rerank / route / tool-gate | **Yes (MVP)** |
| Ops chat helpers (if not using Claude Code native) | Prefer Yes |
| Multimodal **gemini-embedding-2** (photos/audio/PDF) | **Google/Vertex direct** (Gateway embed catalog is text ~1024-d today — different model) |
| Music make/mix (Qwen 27B tools) | **No** — pod vLLM |
| Neon schema/SQL from coding agents | **Neon MCP** (separate) |

---

## 3. Neon MCP (universal for *database* agents)

URL: `https://mcp.neon.tech/mcp`

Agents on ttt-ci (Claude Code, Codex, Cursor) can:

- Inspect/migrate schema, run SQL, manage branches  
- Call `get_ai_gateway` to discover the branch gateway host  
- Optionally `?readonly=true` for safer prod-adjacent work  

**Not:** REAPER tools, Slack, RunPod, or “call any model via MCP.” Those stay WFDJ/dsh plugins.

Install pattern: `npx neon@latest mcp` (or agent-specific). API key with limited scope preferred for automation.

---

## 4. Env (1Password → `/etc/wfdj/env`)

```
# Neon DB
DATABASE_URL=postgresql://…

# Neon AI Gateway (universal model gateway for the project)
NEON_AI_GATEWAY_TOKEN=nt_live_…
NEON_AI_GATEWAY_BASE_URL=https://br-…   # from Console / neon env pull
# Chat:  $NEON_AI_GATEWAY_BASE_URL/v1
# Jev:   $NEON_AI_GATEWAY_BASE_URL/typesafe/v1/systemone

# Music Qwen stays local on pod
QWEN_BASE_URL=http://127.0.0.1:8000/v1
```

Buy **prepaid AI Gateway credits** ($5 min) on the Neon project; pick a supported AWS region for the project.

---

## 5. Acceptance

- All Jev calls use Neon AI Gateway (one token).  
- Coding agents that need DB use Neon MCP with review/readonly as appropriate.  
- Music Qwen remains on-pod vLLM behind dsh.  
- Docs never call “Neon MCP” the music/LLM router — that’s **AI Gateway**.
