# Runbook: Seed RunPod Network Volume (`wfdj-qwen-weights`)

**Reference:** `WFDJ-PRD.md` v2.1 §10.4, §10.6, §12.3 (`A-21`, `RP7`).  
**Owner:** Bryson (break-glass / RunPod console).

## Purpose

Populate the 250 GB RunPod network volume (`wfdj-qwen-weights`, mounted at `/workspace`) with:
- `Qwen/Qwen3.8-27B-FP8` weights and analysis checkpoints under `/workspace/hf`
- Persistent vLLM / TorchInductor compile cache directories under `/workspace/cache/{vllm,inductor}`
- REAPER licence file at `/workspace/licences/reaper-license.rk` (`0440 root:reaperd`)
- Studio directory skeleton under `/workspace/studio/{templates,samples,manuals,projects,renders,scratch,logs}`

Keeping weights and compile caches on the network volume keeps the runtime Docker image lean and allows cold boots within `RUNPOD_HEALTH_TIMEOUT_SEC` (300 s).

> **Important:** `HF_TOKEN` is used **only** during this manual seeding run and is **never** passed to session pods.

---

## Prerequisites

1. RunPod Secure Cloud network volume `wfdj-qwen-weights` (250 GB) exists in the chosen RTX PRO 6000 datacenter (`RUNPOD_DATACENTER_ID`, OQ-09).
2. `HF_TOKEN` (read-only Hugging Face token) is in Bryson's 1Password vault.
3. REAPER personal/discounted licence file (`reaper-license.rk`, T10) is in 1Password.

---

## Step-by-Step Procedure

1. **Launch a temporary seeding pod (CPU or cheap GPU):**
   - In the RunPod console (Secure Cloud, same datacenter as `wfdj-qwen-weights`):
   - **Pod name MUST start with `wfdj-seed-`** (e.g., `wfdj-seed-20261201`) and carry **NO** `wfdj=studio` tag so the `wfdj-watchdog` orphan reconciler ignores it (§10.4, §10.5).
   - Mount network volume `wfdj-qwen-weights` at `/workspace`.
   - Use the pinned `ghcr.io/<T8>/wfdj-pro6000-qwen-dsh:<git_sha>` image (or a base Ubuntu 24.04 + Python image with `huggingface_hub` installed).
   - Expose **no** public ports (`ports = []`); connect via RunPod web terminal or owner SSH.

2. **Run `pod/tools/seed_volume.sh`:**
   ```bash
   export HF_TOKEN="<paste-readonly-hf-token>"
   export HF_HOME="/workspace/hf"
   bash /opt/studio/tools/seed_volume.sh
   unset HF_TOKEN
   ```
   Verify expected directories exist:
   ```bash
   ls -lh /workspace/hf
   mkdir -p /workspace/cache/vllm /workspace/cache/inductor \
            /workspace/studio/{templates,samples,manuals,projects,renders,scratch,logs} \
            /workspace/licences
   ```

3. **Install the REAPER licence (`0440 root:reaperd`):**
   ```bash
   # Upload or paste reaper-license.rk into /workspace/licences/reaper-license.rk
   chown root:reaperd /workspace/licences/reaper-license.rk || chown root:root /workspace/licences/reaper-license.rk
   chmod 0440 /workspace/licences/reaper-license.rk
   ```
   *(At runtime, `pod/entrypoint.sh` ensures the `reaperd` group ownership and `0440` permissions are enforced before REAPER starts.)*

4. **Verify disk usage and zero leftover secrets:**
   ```bash
   df -h /workspace
   du -sh /workspace/hf /workspace/cache /workspace/studio
   # Ensure no HF token was cached on disk
   rm -rf /workspace/hf/token /root/.cache/huggingface/token
   ```

5. **Terminate the seeding pod immediately:**
   - Terminate `wfdj-seed-*` in the RunPod console and confirm it returns 404 / disappears from active pods so billing stops at $0.

6. **Optional — warm `/workspace/cache` on first real RTX PRO 6000 boot:**
   - Run `/music start` in `#wfdj-gen` once; allow vLLM to populate `/workspace/cache/{vllm,inductor}` and log `gpu_sessions.meta.tok_per_sec` over a 128-token warmup decode, then `/music stop`. Subsequent boots will reuse the cached kernels.
