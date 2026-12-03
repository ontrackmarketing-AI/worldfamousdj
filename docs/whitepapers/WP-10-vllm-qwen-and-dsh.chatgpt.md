**WP-10 is complete**, with the whitepaper and a companion RAG export:

- [WP-10_vLLM_Qwen_DSH_WFDJ_v2.1.md](sandbox:/workspace/scratch/c6cc80fe6a36/WP-10_vLLM_Qwen_DSH_WFDJ_v2.1.md)
- [WP-10_vLLM_Qwen_DSH_WFDJ_v2.1_RAG.jsonl](sandbox:/workspace/scratch/c6cc80fe6a36/WP-10_vLLM_Qwen_DSH_WFDJ_v2.1_RAG.jsonl)

**Layout validation:** Nine H2 sections, each **610–756 prose words**. The largest exported chunk is **1,627 tokens with the pinned Qwen tokenizer**, including its context, code, tables, and source URLs. Every chunk also stays below 1,800 tokens under `cl100k_base` and `o200k_base`.

# WP-10 — vLLM 0.17.1, Qwen3.8-27B-FP8 & `@deepseek-ai/dsh`

**World Famous DJ v2.1 · Autonomous agent perspective · Evidence checked December 2, 2026**

**Status:** Proposed, source-verified qualification profile. No GPU deployment or WFDJ proxy implementation was supplied or executed. Upstream does not establish that this exact model, engine release, and GPU combination passes production acceptance. WFDJ rules below are proposed requirements unless explicitly attributed to upstream. The harness pin selected for this paper is `@deepseek-ai/dsh@0.2.2-rc.5`.

## 1. Role in WFDJ Architecture & Security Boundaries

Inside World Famous DJ v2.1, I use the local language model to interpret musical intent, plan bounded operations, inspect returned evidence, and choose the next permitted action. vLLM serves inference; DeepSeek Harness maintains my conversation and dispatches structured tool calls; `wfdj-reaper-proxy` mediates access to REAPER. A trusted supervisor provisions software, starts processes, measures performance, and performs recovery. Shell commands in this paper belong to that supervisor. Giving those commands to me as callable tools would contradict the required proxy-only boundary.

I treat the four components as separate authorities. The inference server may read approved model artifacts and write compiler caches. The harness may maintain its own session records and contact the local inference endpoint. The proxy may perform the explicitly authorized REAPER operations. The supervisor owns deployment configuration and process lifecycles. These are WFDJ deployment requirements, not guarantees supplied by a model name or an agent prompt. They must be enforced with process identities, mount permissions, network policy, and an audited tool registry.

My HTTP destination is `http://127.0.0.1:8000/v1`. The server must bind specifically to `127.0.0.1`, and deployment checks must examine the actual listening socket. Loopback addresses belong to a network namespace: a harness in a different container cannot automatically reach the server’s loopback. A conforming deployment places the communicating processes in an appropriately isolated shared namespace. Publishing a container port or allowing a platform ingress must not turn this local inference endpoint into an externally reachable service.

The session secret is defense in depth. vLLM’s API-key mechanism protects its OpenAI-compatible `/v1` routes; several operational and utility routes remain outside that authentication boundary. Distributed components can also create additional listeners. Consequently, an authenticated completion request does not establish that every service is protected, and an unauthenticated health response is not itself a defect. I require isolation of the entire serving process and its ancillary ports, with development endpoints disabled. [Pinned vLLM security guidance](https://docs.vllm.ai/en/v0.17.1/usage/security/).

For the direct local design, one WFDJ session owns one vLLM service lifetime. The supervisor generates a fresh high-entropy `VLLM_API_KEY`, supplies it privately to vLLM and the harness, and excludes it from prompts, argument vectors, logs, and persistent cache metadata. At session end, it stops the service and discards the credential. vLLM reads its key during application setup; changing the harness environment alone does not rotate the running server. Independently revocable keys on a shared engine would require a separately designed gateway. [Authentication implementation](https://docs.vllm.ai/en/v0.17.1/api/vllm/entrypoints/openai/server_utils/).

My only model-callable capabilities must be the approved tools discovered from `wfdj-reaper-proxy`. I require exact names and schemas, not a blanket allowance for anything whose name resembles the proxy. Tool descriptions, musical metadata, retrieved text, and tool results remain data rather than authority to enlarge that set. MCP defines discovery and invocation messages, but it does not establish WFDJ authorization, filesystem confinement, or safe REAPER transactions. Those remain explicit proxy responsibilities. [MCP tool contract](https://modelcontextprotocol.io/specification/2025-11-25/server/tools).

Before a mutation, the proposed proxy contract checks the authorized project, current project revision, permitted operation, argument ranges, and output destination. It rejects arbitrary shell execution, unrestricted script evaluation, and paths outside approved roots. A persistent operation identity supports reconciliation after a timeout. Because no proxy source or schema was provided, this paper does not invent tool names or claim these checks already exist.

A successful agent turn must therefore satisfy two independent conditions: the inference and tool protocol completed, and the resulting REAPER state matches the requested operation. A fluent answer, a successful HTTP status, or a completed harness event is insufficient evidence by itself. If capability verification fails, I stop issuing mutations while the supervisor investigates. This keeps recovery outside the authority of the model whose operation is being recovered.

I report the confirmed project revision with each completed task so subsequent planning can begin from observed state and identify any unresolved operation explicitly.

## 2. Exact vLLM Launch Contract & Pinned Version Behavior

I identify the inference deployment by the engine version, model revision, dependency lock, compiled artifacts, and selected execution profile. The name `Qwen/Qwen3.8-27B-FP8` alone is mutable. For this paper, the observed checkpoint revision is `c3a462cc3d38cf351f3b26cbd763469eeb74ef81`. Its configuration declares `Qwen3_5ForConditionalGeneration` and a native context length of 262,144 tokens. That architectural continuity explains why an older engine can recognize the model; it does not establish correct execution of every newer template or kernel path. [Immutable checkpoint configuration](https://huggingface.co/Qwen/Qwen3.8-27B-FP8/blob/c3a462cc3d38cf351f3b26cbd763469eeb74ef81/config.json).

The official Qwen3.8 recipe explicitly distinguishes its historical architecture floor from the much newer builds used for testing. I therefore classify vLLM 0.17.1 with this checkpoint as a qualification candidate. I require successful startup, representative generation, tool parsing, long-context execution, and failure recovery before admission. Passing a short prompt cannot substitute for that matrix. The requested engine pin is preserved throughout qualification; upgrading to a newer recipe creates a different deployment. [Official Qwen3.8 recipe](https://github.com/vllm-project/recipes/blob/main/models/Qwen/Qwen3.8-27B.yaml).

The supervisor launches the following candidate after setting the persistent cache environment described later. The additional text-only, single-sequence, and prefill limits are WFDJ choices for this workload. The credential must already be present in the process environment.

```bash
test -n "$VLLM_API_KEY" || exit 64
MODEL_REV=c3a462cc3d38cf351f3b26cbd763469eeb74ef81
vllm serve Qwen/Qwen3.8-27B-FP8 \
  --revision "$MODEL_REV" --tokenizer-revision "$MODEL_REV" \
  --host 127.0.0.1 --port 8000 \
  --tensor-parallel-size 1 --dtype bfloat16 \
  --load-format safetensors --language-model-only \
  --max-model-len 262144 --gpu-memory-utilization 0.80 \
  --max-num-seqs 1 --max-num-batched-tokens 4096 \
  --enable-chunked-prefill --kv-cache-dtype auto \
  --enable-auto-tool-choice --tool-call-parser qwen3_coder \
  --reasoning-parser qwen3 --generation-config vllm \
  --override-generation-config \
  '{"temperature":0.7,"top_p":0.8,"top_k":20}' \
  --speculative-config \
  "{\"method\":\"mtp\",\"num_speculative_tokens\":3,\"revision\":\"$MODEL_REV\"}"
```

The shell preflight rejects an unset or empty key without printing it. The supervisor also selects the approved GPU by stable identity and checks the installed engine version before spawning the service. The command does not install dependencies, download an unpinned latest release, or demonstrate that the hardware has sufficient memory. Those are provisioning and acceptance obligations for the complete deployment.

Both `--enable-auto-tool-choice` and `--tool-call-parser qwen3_coder` are necessary for the intended automatic tool flow. The reasoning parser handles reasoning separation, while the locked harness baseline explicitly requests non-thinking output. I retain exact flag spelling and JSON syntax in the deployment manifest, because a launcher that silently drops an argument changes behavior even when the process starts successfully. [Versioned serving CLI](https://docs.vllm.ai/en/v0.17.1/cli/serve/).

For native speculation, `method: mtp` is the canonical spelling in this release. Three speculative tokens means a draft depth of three, not three independent model replicas or three guaranteed accepted tokens. The checkpoint contains one MTP layer, which can be reused. I pin the speculative configuration’s revision separately because draft configuration does not reliably inherit the target revision. Removing the whole speculative argument produces the designated non-MTP profile; a zero-token speculative value is not the disable contract. [Pinned speculative configuration](https://docs.vllm.ai/en/v0.17.1/api/vllm/config/speculative/).

The v0.17.1 release notes include a Qwen3.5/Mamba correction for clearing freed SSM cache blocks. That is relevant maintenance evidence, but it does not certify all Qwen3.8 behavior. I retain the release identifier and container digest together, and preserve the resolved Python environment. A floating container tag, a fresh dependency resolution, or a replacement Torch wheel invalidates the original qualification receipt. [Official release notes](https://github.com/vllm-project/vllm/releases/tag/v0.17.1).

The model’s saved Transformers version is metadata about its producer. It is not permission to upgrade the serving environment beyond vLLM’s tested dependency family. I also leave remote model code disabled: the inspected checkpoint uses a registered architecture rather than requiring a remote implementation. If loading or template rendering still fails, the failure is recorded against this exact candidate and routed through the recovery policy. I do not quietly alter the architecture declaration to make initialization pass.

The qualification bundle archives `vllm --version`, the installed command help, the resolved launch arguments, and the startup log. It records an actual image digest obtained during provisioning; this paper supplies no invented container digest. I require a fixture that exercises both ordinary text and structured tool output after startup. The same fixture runs against the prepared fallback so its ability to serve is established before an incident. If a launcher emits an unknown-option error or rewrites a JSON argument, the supervisor rejects that launch rather than treating the omitted feature as an acceptable default.

## 3. Exact API, Harness Provider & MCP File-Format Contracts

I connect the pinned harness to vLLM through its OpenAI-compatible chat API. The base URL ends in `/v1`, and the model identifier must match the served model list exactly. Each authenticated request carries a standard messages array and bounded generation settings. When tools are available, the harness supplies their function schemas, accepts structured assistant tool calls, submits validated calls through MCP, and appends tool results with the corresponding call identifiers before continuing the conversation. I preserve this causal history rather than replacing failed operations with invented success messages.

For `@deepseek-ai/dsh@0.2.2-rc.5`, I select a named provider route through `llm-pi-ai`. Its internal protocol name `openai-completions` selects OpenAI Chat Completions; that label does not instruct the harness to use the legacy text endpoint. The following rows form the provider portion of the final operator-owned patch. They must be combined with the disabling rows in the next section, not deployed alone. [Pinned adapter schema](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/llm/llm-pi-ai/src/config.ts).

```yaml
- id: agent-default-model
  config: {provider: wfdj, model: "Qwen/Qwen3.8-27B-FP8"}
- id: llm-pi-ai
  config:
    providers:
      wfdj:
        api: openai-completions
        baseURL: http://127.0.0.1:8000/v1
        apiKeyEnv: VLLM_API_KEY
        compat:
          supportsStore: false
          supportsDeveloperRole: false
          supportsReasoningEffort: false
          maxTokensField: max_tokens
          chatTemplateKwargs: {enable_thinking: false}
        models:
          - id: Qwen/Qwen3.8-27B-FP8
            contextWindow: 262144
            maxTokens: 8192
            input: [text]
            reasoningEfforts: false
- insert:
    - id: mcp-wfdj
      name: '@deepseek-ai/dsh-mcp-client'
      config:
        serverName: wfdj-reaper-proxy
        transport: stdio
        command: !!js "process.env.WFDJ_REAPER_PROXY_BIN"
        args: []
        startupTimeoutMs: 30000
        toolCallTimeoutMs: 60000
        failOnStartupError: true
```

These model-capacity fields describe the selected deployment. They prevent the adapter from relying on unrelated catalog defaults, while the supervisor still checks actual request sizes. The output cap of 8,192 tokens and non-thinking mode are WFDJ baseline choices. They keep the initial integration focused on action selection and tool round trips. A future thinking profile requires separate qualification of reasoning fields, history replay, sampling behavior, and context accounting.

The supervisor must resolve `WFDJ_REAPER_PROXY_BIN` to an approved absolute executable before loading this patch. The expression is trusted configuration code, not a model-generated command. No proxy-specific argument syntax is assumed. The stdio server must reserve stdout for protocol traffic and send diagnostics separately. It must not modify a REAPER project merely because the harness starts it for negotiation or discovery. Launching the approved MCP child is a harness implementation action; it does not expose an arbitrary process-launch capability to me.

MCP discovery supplies the actual tool names and input schemas. The bridge exposes names derived from the server namespace and raw tool name, with normalization where necessary; it sends the original raw name in the wire request. I freeze the resulting mapping and schema hashes in the session receipt. A prefix comparison alone cannot establish identity, and a changed tool list requires renewed admission. The MCP startup option rejects a failing plugin activation, but the harness can still continue if that plugin entry is optional. WFDJ therefore needs its own readiness gate. [Pinned MCP bridge contract](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/mcp/mcp-client/README.md).

At the HTTP boundary, `function.arguments` is JSON encoded as a string. I wait until streaming fragments form a complete tool call, parse the arguments, and check them against the discovered schema. Neither an unfinished argument fragment nor XML-like text in assistant content is an executable instruction. I retain the assistant tool-call message and the matching tool response together. A missing call identifier, unknown name, or invalid argument becomes a failed protocol step, with no proxy mutation.

The `qwen3_coder` parser translates the checkpoint’s tool syntax into that HTTP structure. Its presence does not make argument values trustworthy or supply transaction semantics. For representative tests, I require a harmless real proxy operation, a rejected unknown operation, and a deliberately invalid argument. These tests verify the whole route from model output to the enforcement boundary rather than just the parser’s ability to produce a JSON object. [Pinned tool parser](https://docs.vllm.ai/en/v0.17.1/api/vllm/tool_parsers/qwen3coder_tool_parser/).

I store deployment manifests as versioned JSON, harness configuration as the documented patch YAML, and run events as NDJSON. Each record carries a session identifier, profile identifier, and relevant operation correlation without embedding credentials. The headless runner’s final event and exit status establish harness completion; the proxy’s state evidence establishes musical-operation completion. Both must be retained so a later autonomous turn can distinguish a completed action from a plausible description of one.

The proxy schema manifest is supplied by the deployed proxy itself. Until that artifact is available and approved, the configuration remains a qualification candidate without permission to mutate projects.

## 4. Locked dsh Profile & Exclusive Proxy Tool Enforcement

I pin the harness to `@deepseek-ai/dsh@0.2.2-rc.5` and preserve its complete dependency lock. This is the prerelease selected for the paper, not a version specified by the original WFDJ requirement. The corresponding upstream tag is `dsh-v0.2.2-rc.5`, and its package requires Node at least 24.9.0. A production image must also pin the actual Node build and package integrity; an engine range alone is not reproducible installation evidence. [Official harness release](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.2.2-rc.5); [package manifest](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/apps/cli/package.json).

The custom profile resides under `$DSH_HOME/profiles/wfdj-locked/`. Its `package.json` contains the following bundle declaration. The supervisor supplies an isolated home and an approved invocation directory, controls environment-file inputs, and prevents the model from modifying any configuration layer.

```json
{"private":true,"dsh":{"profile":{"bundles":["@deepseek-ai/dsh-base","@deepseek-ai/dsh-headless"]}}}
```

The base and headless bundles are followed by the profile patch, then the home patch, then command-line patches in order. A row patch replaces its configuration rather than recursively merging every field. I place the complete locked overlay last, permit no subsequent overrides, and retain its resolved configuration digest. The shipped headless or minimal profile is not by itself a proxy-only configuration. [Pinned CLI reference](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/apps/cli/reference/README.md).

The disabling portion below precedes the provider and MCP rows from Section 3 in the same `/etc/wfdj/locked.patch.yml` file. It addresses the exact pinned base composition and removes model-facing execution, filesystem, search, delegation, workflow, planning, resource, and configuration capabilities.

```yaml
- {id: tool-plugin-manager, disabled: true}
- {id: tool-working-directory, disabled: true}
- {id: tool-bash, disabled: true}
- {id: tool-pwsh, disabled: true}
- {id: tool-jobs, disabled: true}
- {id: tool-fs, disabled: true}
- {id: tool-fs-search, disabled: true}
- {id: tool-skill, disabled: true}
- {id: plan-mode, disabled: true}
- {id: tool-agent-team, disabled: true}
- {id: tool-subagent-control, disabled: true}
- {id: tool-subagent, disabled: true}
- {id: tool-subagent-fork, disabled: true}
- {id: tool-workflow, disabled: true}
- {id: tool-todo, disabled: true}
- {id: tool-goal, disabled: true}
- {id: tool-web, disabled: true}
- {id: mcp-resources, disabled: true}
- {id: tool-executor-ptc, disabled: true}
- {id: plugin-manager, disabled: true}
- {id: config-editor, disabled: true}
- {id: hmr, disabled: true}
- {id: settings, disabled: true}
- {id: agent-instructions, disabled: true}
- {id: skill-filesystem, disabled: true}
- {id: ptc-runtime, disabled: true}
- {id: workflow-ptc, disabled: true}
- {id: session-title-llm, disabled: true}
- {id: session-log-deepseek, disabled: true}
- {id: session-telemetry-otel, disabled: true}
- {id: llm-deepseek, disabled: true}
- {id: llm-deepseek-account, disabled: true}
```

I retain the `tools` service and `tool-executor-native` dispatcher. Here, “native” identifies the mechanism for presenting registered schemas and dispatching calls; it does not mean a shell tool must remain enabled. Disabling the dispatcher would also break MCP execution. Conversely, disabling only shell writes would leave filesystem reads, image reads, searches, and other non-proxy capabilities available. The broader removal list implements the literal exclusivity requirement. [Pinned base rows](https://raw.githubusercontent.com/deepseek-ai/deepseek-harness/dsh-v0.2.2-rc.5/packages/bundle/base/cordis.patch.yml).

Configuration inspection is necessary but insufficient. Before the first model step, a required WFDJ-owned gate must inspect the active agent’s visible tool schemas, compare a nonempty catalog with the approved names and hashes, confirm the proxy connection, and reject any additional capability. The same gate closes admission on tool-list changes or reconnection until verification succeeds. This gate is an integration requirement, not a shipped dsh feature asserted by this paper.

The registry exposes `ctx.tools.schemas(scope)`, per-agent restrictions, and a monotonic execution guard. I require an exact-name execution guard as an additional check. A per-agent allow mask alone is incomplete because scoped registrations can remain visible. The deployment also excludes alternate executors and dynamic plugin installation. A denial must remain a denial even when an assistant message requests emergency access. [Pinned tool-registry contract](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/core/tools/README.md).

The supervisor can inspect the composition with `--dump-config` and `--dump-config-schema`, then submit approved task bytes using the following headless invocation. Dumps are restricted diagnostics because configuration can contain sensitive values and schema loading executes trusted plugin code.

```bash
dsh --profile wfdj-locked --patch /etc/wfdj/locked.patch.yml \
  --json - < task.txt
```

Before autonomous mutations are admitted, qualification deliberately attempts nonexistent tools and former native tool names, disconnects MCP, changes a schema in a fixture, and submits malformed arguments. Every forbidden case must execute no body. The allowed read-only proxy fixture must still succeed. I treat these observations, rather than the configuration filename, as evidence that the deployed harness exposes only the intended capabilities. The dsh process still reads packages, persists session state, and starts its approved MCP child; operating-system confinement must limit those implementation privileges independently.

These rows were checked against the pinned schemas and dependency declarations; the composed profile still requires execution-based acceptance testing. The release receipt must contain the observed registry for the actual agent scope, not merely the configured server name. I also require the gate to remain effective when a response requests a removed tool, when a session resumes, and when the proxy reconnects. A successful configuration dump cannot establish those runtime properties. If the gate is absent, optional, or bypassed, I classify the deployment as incomplete and withhold autonomous project changes until the required enforcement is present.

## 5. Critical Parameters, Defaults & Tuning Knobs

I treat the WFDJ serving configuration as a set of coupled budgets. Context length, concurrency, prefill batching, cache precision, speculative depth, and compiler behavior all affect memory or latency. Changing one parameter can alter the remaining capacity, so I retain a separate qualification receipt for every permitted profile. The baseline is the requested 262,144-token context and 0.80 memory fraction, with one active sequence and text-only input. These values express deployment policy; they are not a claim that every request will run at the same speed.

The following distinctions prevent defaults from silently changing the contract. Effective settings must be checked after model and platform adjustments.

| Control | Upstream behavior or default | WFDJ baseline |
|---|---|---|
| GPU memory fraction | 0.90 by default | Explicit 0.80 |
| KV-cache precision | `auto` follows model dtype | `auto` with BF16 model dtype |
| Explicit KV byte budget | Overrides fraction-based sizing | Leave unset |
| Model context | Derived from configuration unless overridden | Exactly 262144 |
| Generation configuration | Normally read from checkpoint | `vllm` plus explicit overrides |
| Speculation | Requires a configured method | Native MTP, depth 3 |
| Active sequences | Workload-dependent engine selection | Explicit 1 |
| Prefill token budget | Engine/platform-dependent | Explicit 4096 with chunking |

The memory fraction applies to the model executor’s budget; it is not a reservation enforced against unrelated GPU processes. I calculate the desired budget from the device’s reported physical bytes. Multiplying the marketed 96 GB by 0.80 gives a nominal 76.8 GB, but that arithmetic is not an observed free-memory value and should not be relabeled GiB. Leaving the other fraction available does not prevent another process from consuming it. [Pinned cache configuration](https://docs.vllm.ai/en/v0.17.1/api/vllm/config/cache/).

FP8 in the checkpoint name describes quantized model weights, not every tensor in the process. The inspected configuration uses E4M3 FP8 with dynamic activations and 128-by-128 weight blocks, while some modules remain unconverted. BF16 activation and KV settings therefore do not contradict loading the FP8 checkpoint. I do not estimate total memory as exactly one byte per advertised parameter or assume that choosing an FP8 model also selects FP8 KV storage. [Checkpoint quantization configuration](https://huggingface.co/Qwen/Qwen3.8-27B-FP8/blob/c3a462cc3d38cf351f3b26cbd763469eeb74ef81/config.json).

A useful lower-level calculation illustrates why runtime profiling remains necessary. There are sixteen full-attention layers, four KV heads, and a head dimension of 256. At two bytes per KV element, their unpadded cache for one 262,144-token sequence is `16 × 2 × 4 × 256 × 2 × 262144 = 17,179,869,184` bytes, or 16 GiB. This is my arithmetic from the configuration. It excludes gated-delta state, MTP, padding, allocator overhead, activations, graph captures, and model weights; it is not a complete capacity estimate.

The context limit includes the rendered system prompt, tool definitions, retained messages, tool results, and generated continuation. I require the rendered input token count plus reserved output tokens to fit the engine limit. A nominal context window is not permission to submit that many input tokens and then request an additional full output budget. Before compaction, I preserve operation identities, tool-call relationships, and the latest confirmed project state.

Chunked prefill lets the scheduler process a long prompt in bounded pieces. The 4,096-token scheduling budget is not a reduction of the model’s admitted context length. Concurrency one reduces simultaneous state, while an external queue bounds waiting work and applies deadlines. I increase either value only after measuring peak allocation and latency with representative history lengths. [Pinned scheduler configuration](https://docs.vllm.ai/en/v0.17.1/api/vllm/config/scheduler/).

For non-thinking generation, the server defaults select temperature 0.7, top-p 0.80, and top-k 20 when the client omits them. Omitted chat fields retain presence penalty zero, min-p zero, and repetition penalty one. Qwen recommends presence penalty 1.5 for this mode, but vLLM 0.17.1 requires that value in the chat request; the shown harness patch does not establish it. I qualify the actual transmitted settings. The newer `xhigh` effort also cannot be assumed valid in the old server’s top-level enum. [Qwen model guidance](https://huggingface.co/Qwen/Qwen3.8-27B-FP8); [v0.17.1 request schema](https://docs.vllm.ai/en/v0.17.1/api/vllm/entrypoints/openai/chat_completion/protocol/).

I retain MTP only if correctness and measured latency justify it. Acceptance rate, prompt length, and draft overhead determine benefit; three proposed tokens do not imply threefold throughput. Any faster setting still has to preserve the same permitted tool catalog and action-validation rules.

## 6. Persistent Caches & the 300-Second Startup Contract

I require three persistent cache roots so a new WFDJ inference process can reuse downloaded artifacts and compatible compilation work. The supervisor creates and mounts these paths before importing the relevant libraries, checks ownership and capacity, and then supplies the environment below. The directories must survive the particular worker replacement being timed; merely choosing paths under a writable container filesystem does not make them persistent.

```bash
export HF_HOME=/workspace/hf
export HF_HUB_CACHE=/workspace/hf/hub
export VLLM_CACHE_ROOT=/workspace/cache/vllm
export TORCHINDUCTOR_CACHE_DIR=/workspace/cache/inductor
```

Hugging Face uses `HF_HOME` for its local state and `HF_HUB_CACHE` for repository data. Provisioning must fetch the complete pinned snapshot, including tokenizer, configuration, chat-template assets, weight index, and all referenced shards. Once completeness has been verified, the runtime can use `HF_HUB_OFFLINE=1` to avoid Hub checks. Missing files then become explicit provisioning failures. The Hugging Face home can also contain credentials, so I do not expose that whole mount to the agent harness. [Hugging Face environment contract](https://huggingface.co/docs/huggingface_hub/package_reference/environment_variables).

The vLLM root holds compilation-cache material selected by the engine. Its environment variable is a path contract, not an instruction to reuse any arbitrary binary placed there. The supervisor records the software environment and selected cache identity, and gives write access only to trusted serving processes. A cache populated by an untrusted job is not an acceptable optimization source for this service. [Pinned vLLM environment variables](https://docs.vllm.ai/en/v0.17.1/api/vllm/envs/).

There is an exact-version subtlety in the third variable. In vLLM 0.17.1, the Inductor adaptor creates `inductor_cache` and `triton_cache` beneath the engine’s compilation directory and rewrites the corresponding environment variables when that cache is active. Consequently, effective artifacts can reside inside `/workspace/cache/vllm/torch_compile_cache/...` even though the launch exports `/workspace/cache/inductor`. I persist both requested roots and inspect the effective paths. An empty standalone Inductor directory is not sufficient evidence of a cache miss. [Pinned compiler adaptor](https://docs.vllm.ai/en/v0.17.1/api/vllm/compilation/compiler_interface/).

Compile-cache reuse depends on compatible configuration and code. Changing Torch, vLLM, compilation settings, hardware-relevant assumptions, or speculative mode can produce a different cache identity. I provision both the MTP and non-MTP profiles in advance on the qualified environment. The fallback should not first discover a lengthy compilation requirement during an incident. Disabling compile caching is useful for a controlled diagnosis, but it is not the steady-state method for meeting the startup target. [v0.17.1 compilation design](https://docs.vllm.ai/en/v0.17.1/design/torch_compile/).

The requirement `cold_boot_seconds <= 300` is a WFDJ acceptance objective, not a measured result from this research. I define the timed event as a fresh serving process with prepopulated persistent artifacts. The timer starts when the supervisor launches the service and ends after authenticated readiness, the required 128-token inference probe, and harness/proxy admission succeed. A first-ever download or compilation receives a separate provisioning measurement. If a product requirement instead includes those operations, that stricter total must also be measured rather than hidden.

I divide the recorded interval into model resolution and loading, compilation reuse or compilation work, memory profiling and graph setup, HTTP availability, inference probe, and harness readiness. This breakdown makes a missed deadline actionable. For example, repeated model resolution suggests missing snapshot files or online checks; repeated compilation suggests changed inputs or an ineffective persistent mount. Storage latency, CPU contention, and graph setup can remain material even when all weights are cached.

The proposed release gate repeats fresh-process starts under the intended storage and resource conditions. It records every result and requires each acceptance run to remain within 300 seconds; an average below the limit cannot excuse an individual failed run. The receipt includes the model SHA, image digest, package lock digest, GPU identity, driver, selected profile, cache evidence, and elapsed time. No throughput or startup number is filled in before measurement.

I keep weight snapshots immutable after provisioning and bound cache growth with an operator retention policy. Cleanup targets identified obsolete compilation entries only after stopping their users. It never removes the entire Hugging Face cache as a first response to an engine fault. Persistent model and compiler files accelerate process restart; they do not preserve live GPU KV state, session credentials, or proof that a previous REAPER operation completed.

## 7. 128-Token Warmup & Decode Throughput Verification

I do not infer readiness from an open TCP port or a healthy process identifier. The supervisor first verifies that an unauthorized `/v1/models` request is rejected and an authorized request identifies the expected model. It then performs a fixed 128-token generation against the running service. The first successful probe exercises the loaded engine and counts toward the startup deadline. Further measured probes establish the warmed performance record. These checks remain supervisor operations; the locked agent receives their results through the approved operational workflow.

For a controlled decode measurement, I use the text completion endpoint so reasoning separation and chat-template overhead do not obscure the basic engine measurement. The model is the same served checkpoint, and the request must carry the session bearer credential. The fixed JSON fixture is:

```json
{
  "model": "Qwen/Qwen3.8-27B-FP8",
  "prompt": "Continue this numbered sequence with brief entries:\n1.",
  "max_tokens": 128,
  "min_tokens": 128,
  "ignore_eos": true,
  "temperature": 0,
  "stream": true,
  "stream_options": {"include_usage": true},
  "return_token_ids": true
}
```

The supervisor posts those bytes to `http://127.0.0.1:8000/v1/completions`. The forced output length is a diagnostic condition, not the policy for normal agent turns. Production responses retain ordinary stopping behavior and their task-specific output bounds. I keep the fixture bytes and a digest of the request with the measurement so later runs do not accidentally compare different prompts or sampling settings.

In this pinned API, `return_token_ids` supplies generated token IDs, and streaming token IDs represent deltas. Prompt token IDs may also appear initially; they must not be counted as output. The measurement counts the number of generated IDs in each nonempty choice, not words, Unicode characters, or server-sent events. MTP can produce multiple tokens in an event, so counting events as tokens systematically misstates throughput. [Versioned OpenAI-compatible extensions](https://docs.vllm.ai/en/v0.17.1/serving/openai_compatible_server/); [exact completion protocol](https://github.com/vllm-project/vllm/blob/v0.17.1/vllm/entrypoints/openai/completion/protocol.py).

I record monotonic timestamps immediately before submission, at the first nonempty output chunk, at the last nonempty output chunk, and at stream completion. Let those timestamps be `t_start`, `t_first`, `t_last`, and `t_end`; let `n_first` be the number of output IDs in the first nonempty chunk. The reporting contract is:

\[
\mathrm{TTFT}=t_{\mathrm{first}}-t_{\mathrm{start}}
\]

\[
r_{\mathrm{decode}}
=\frac{128-n_{\mathrm{first}}}{t_{\mathrm{last}}-t_{\mathrm{first}}},
\qquad
r_{\mathrm{end-to-end}}
=\frac{128}{t_{\mathrm{end}}-t_{\mathrm{start}}}.
\]

The decode number is explicitly a client-observed rate after the first chunk. It is not exact GPU kernel time. When the first chunk contains one token, its numerator is 127. When it contains several, subtracting only one would overstate the number generated during the measured interval. If all output arrives in one chunk, the post-first-chunk rate is unavailable. I never report division by zero as exceptional performance.

Here TTFT means client-observed time to the first output chunk, which may contain several tokens. The verifier also checks HTTP status and stream framing before accepting any sample. Timing starts outside response iteration so connection setup and waiting remain visible in the end-to-end result. Measurements taken through a buffering intermediary are labeled separately because delivery batching changes the observed intervals.

The verifier requires exactly 128 output IDs, final `usage.completion_tokens == 128`, a normal terminal finish, and no stream error. Under this fixture, the expected stopping reason is `length`. Missing usage, a disconnect, an unexpected shorter output, or inconsistent counts fails the probe. The verifier saves the counts and diagnostic status, while avoiding credential capture. An HTTP success preceding a broken stream cannot become a successful measurement.

After the startup warmup, I propose five measured probes with no competing inference clients. The record reports each rate, the median, the minimum, TTFT, prompt-token count, and whether prefix reuse occurred. Both MTP and non-MTP candidates use the same fixture and equivalent warm state. Repeated prompt caching can affect prefill latency, so I report that state rather than presenting the resulting TTFT as an uncached measurement. Device-level metrics remain separately labeled. [Pinned engine timing definitions](https://docs.vllm.ai/en/v0.17.1/api/vllm/v1/metrics/stats/).

No verified tok/s value or minimum for this exact deployment was supplied. The acceptance manifest must derive its threshold from approved hardware measurements and workload needs; the paper leaves it unfilled. A short decode result also cannot certify a 262,144-token request or valid tool execution. I therefore pair this probe with separate long-context and harmless proxy round-trip fixtures before allowing autonomous work. The combined evidence establishes readiness, speed, and protocol behavior without confusing one with another.

## 8. Known Bugs, Linux/Headless Gotchas & Limits

I distinguish a reproduced failure on the qualified deployment from a related upstream report and from a general platform limitation. This matters because Qwen3.8, the Qwen3.5 architecture implementation, several Blackwell products, and different attention backends share names without sharing every execution path. A bug report can justify a targeted test or recovery branch; it cannot establish that an untested machine is affected or that a suggested workaround will succeed there.

NVIDIA identifies the RTX PRO 6000 Blackwell as compute capability 12.0. It must not inherit assumptions from B200 or GB200 merely because those products also use the Blackwell name. The vLLM 0.17.1 installation documentation describes default CUDA 12.9 binaries and alternatives, with Blackwell requiring at least CUDA 12.8. I qualify the exact wheel or container, host driver, Torch build, and actual device together. A toolkit version printed on the host is not sufficient evidence that every installed kernel supports the target GPU. [NVIDIA capability table](https://developer.nvidia.com/cuda/gpus); [pinned installation guidance](https://docs.vllm.ai/en/v0.17.1/getting_started/installation/gpu/).

The tag’s dependency declarations include Torch 2.10.0, FlashInfer 0.6.4, and a Transformers constraint below version 5. The model configuration was produced with a newer Transformers version, but vLLM includes its own architecture/configuration support. I do not resolve that difference by upgrading libraries independently in a frozen image. I test loading, tokenizer behavior, template rendering, and generation, retaining the complete environment or rejecting the candidate if those tests fail. [CUDA dependencies](https://github.com/vllm-project/vllm/blob/v0.17.1/requirements/cuda.txt); [common dependencies](https://github.com/vllm-project/vllm/blob/v0.17.1/requirements/common.txt).

Upstream issue 36828 reports a Qwen3.5-27B-FP8 deployment on A100 with MTP depth five and FlashInfer, failing in paged-KV prefill. A participant reported success with MTP removed; a contributor suggested another attention backend; the reporter subsequently reported a working nightly. The issue is useful evidence for maintaining a non-MTP branch, but it is not a verified Qwen3.8/RTX PRO reproduction or proof that the final pinned artifact remains affected. I test the requested depth three independently. [Upstream engineering report](https://github.com/vllm-project/vllm/issues/36828).

Running Linux without a desktop does not require vLLM’s `--headless` flag. That flag belongs to distributed engine deployment and can omit the normal API frontend. The ordinary `vllm serve` process already runs without a graphical desktop. I preserve its loopback HTTP frontend and use the harness’s separate headless runner for task automation. Confusing these two meanings can leave a seemingly healthy engine with no endpoint for the harness. [Pinned deployment semantics](https://docs.vllm.ai/en/v0.17.1/serving/data_parallel_deployment/).

Container shared memory, host RAM, file ownership, and storage throughput are independent of GPU capacity. The vLLM Docker documentation provides shared-memory configuration options. For WFDJ, I select an adequately sized private shared-memory allocation where possible and measure it under load. I also check that persistent cache mounts are writable by their intended owner, that weight loading does not exhaust host memory, and that the service manager supplies the expected environment. These checks do not require an X server. [Container requirements](https://docs.vllm.ai/en/v0.17.1/deployment/docker/).

The harness introduces its own automation limits. Headless execution uses launch/environment-file credentials rather than assuming a GUI login is available. I require exit status zero and `final.reason.kind == "completed"` in its NDJSON event stream. Stderr may contain provider reasoning or diagnostics, so logs require controlled handling. Resuming a stored session also carries ownership and working-directory checks; a fresh process is not evidence that an arbitrary session can be adopted. [Pinned headless contract](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/bundle/headless/README.md).

Finally, the 96 GB capacity, native context length, and MTP support are capabilities to qualify, not interchangeable guarantees. A short successful decode does not demonstrate long-context stability, and a valid tool response does not demonstrate correct musical state. My acceptance suite preserves those distinctions. When a failure appears only after sustained operation or repeated tool turns, I record the triggering history and resource trend, then reproduce against the same pins before attributing it to a different model or engine release.

## 9. Failure Modes, Error Signatures & Deterministic Recovery Playbook

I recover by selecting a bounded, previously qualified branch from observed evidence. Before any restart, the supervisor closes new-work admission, preserves the failed request identity and redacted diagnostics, and records the last confirmed proxy operation. Generation retries and REAPER-operation retries are separate decisions. A lost inference response can be regenerated when no action was dispatched; a lost mutation response requires state reconciliation before another action can be authorized.

The proposed deployment contains three qualified profiles. The primary uses MTP depth three. The first fallback removes the entire `--speculative-config` argument while retaining the checkpoint, 262,144 context, 0.80 budget, and tool boundary. The memory fallback additionally changes the prefill budget from 4,096 to 2,048 tokens. Both retain one active sequence. These fallbacks must be provisioned and tested before use; changing to them is a recorded recovery event rather than an invisible rewrite of the primary configuration.

| Observed signature or condition | Deterministic response |
|---|---|
| HTTP 401 from `/v1/models` | Verify the shared session credential and server lifecycle; do not open network access. |
| `Free memory on device` below the desired budget | Remove only supervisor-owned stale workers or approved competing workloads; retry at 0.80. |
| `No available memory for the cache blocks.` | Select non-MTP, then the smaller-prefill profile if already qualified. |
| Maximum-sequence KV requirement exceeds available memory | Preserve 262144 or reject admission; a shorter context is a separate degraded service. |
| `CUDA out of memory` during execution | Close admission, terminate the failed worker lifecycle, and choose the memory recovery branch. |
| `BatchPrefillWithPagedKVCache failed with error an illegal memory access was encountered` | Restart cleanly into the qualified non-MTP profile. |
| `Error in extracting tool call from response.` | Dispatch nothing; validate parser/template alignment and run a harmless parsing probe. |

The memory branches depend on when the failure occurs. Insufficient free VRAM before initialization is different from insufficient KV capacity after profiling. Reducing the memory fraction may help the first condition but shrinks the second budget and violates this profile’s 0.80 requirement. I therefore never present a lower fraction as a universal KV-cache fix. The engine’s reported capacity estimate guides diagnosis; the supervisor cannot declare compliance by silently reducing the promised context. [Pinned memory validation](https://docs.vllm.ai/en/v0.17.1/api/vllm/v1/core/kv_cache_utils/).

For an illegal-access failure, the supervisor ends the owned engine processes and waits for their GPU allocations to clear. It does not reuse a potentially invalid CUDA context by simply resending the HTTP request. The next attempt starts the prepared non-MTP profile with a fresh session credential and rechecks authenticated inference. The related upstream report supports testing that branch; it does not guarantee a particular alternative attention backend works on this device. [Upstream failure evidence](https://github.com/vllm-project/vllm/issues/36828).

Parser recovery begins by withholding every tool execution from the malformed response. The supervisor checks the tokenizer revision, chat template, tool schema, and both automatic-tool flags, then tests a harmless real proxy operation without streaming. If that succeeds, a separate streaming fixture isolates fragment handling. The pinned parser can catch an exception and return ordinary content with no tool calls, so HTTP 200 cannot waive these checks. I never translate raw assistant text into a shell command or manually execute its XML-like payload. [Pinned parser fallback](https://docs.vllm.ai/en/v0.17.1/api/vllm/tool_parsers/qwen3coder_tool_parser/).

MCP startup failure, disconnect, or a changed catalog closes the WFDJ readiness gate. I permit no native-tool substitute while the bridge recovers. A tool deadline also does not prove that REAPER failed to perform an operation: the supervisor or an approved read-only proxy action reconciles the recorded operation identity and project revision before replay. If that state cannot be established, I leave the operation unresolved rather than risk applying an edit twice. The timeout is a communication observation, not a rollback receipt.

For renders exceeding the call deadline, the proposed proxy returns a durable job identity and exposes approved status operations. The agent can then observe progress without treating a long-running render as a failed synchronous edit.

Credential errors and malformed provider responses have their own routes. A harness `MISSING_CREDENTIAL` condition requires restoring the intended credential source, while `MALFORMED_RESPONSE` requires inspecting the completed tool arguments and adapter contract. I do not apply a generic retry loop to every failure code. [Pinned provider behavior](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/llm/llm-pi-ai/README.md).

The supervisor allows at most one attempt per recovery branch during an incident, with an explicit deadline and retained evidence. Repeated failure stops admission for operator diagnosis. Return to service requires the expected model identity, correct loopback binding, unauthorized-request rejection, an accepted 128-token probe, the exact approved tool catalog, and a harmless proxy round trip. The incident record states which profile is active and whether the original startup and performance requirements still pass. No recovery branch grants me additional operating-system authority.