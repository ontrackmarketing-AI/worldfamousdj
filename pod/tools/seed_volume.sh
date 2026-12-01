#!/usr/bin/env bash
# World Famous DJ (WFDJ v2.1) — Network Volume Seeding Script (§10.4, §10.6, A-21)
# Run ONCE on a manual `wfdj-seed-*` pod with the 250 GB `wfdj-qwen-weights` volume mounted at /workspace.
# Never runs during normal studio sessions. Never stores HF_TOKEN on disk.
#
# Usage:
#   HF_TOKEN=hf_... [REAPER_LICENSE_PATH=/tmp/reaper-license.rk] ./pod/tools/seed_volume.sh [--dry-run]

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=pod/versions.lock
source "${SCRIPT_DIR}/../versions.lock"

DRY_RUN=0
for arg in "$@"; do
  case "${arg}" in
    --dry-run) DRY_RUN=1 ;;
    *)
      echo "Unknown argument: ${arg}" >&2
      exit 2
      ;;
  esac
done

WORKSPACE_DIR="${WORKSPACE_DIR:-/workspace}"
HF_DIR="${WORKSPACE_DIR}/hf"
CACHE_DIR="${WORKSPACE_DIR}/cache"
STUDIO_DIR="${WORKSPACE_DIR}/studio"
LICENCE_DIR="${WORKSPACE_DIR}/licences"
WHEELS_DIR="${HF_DIR}/wheels"
CKPT_DIR="${HF_DIR}/checkpoints"

run() {
  if [[ "${DRY_RUN}" -eq 1 ]]; then
    echo "[DRY-RUN] $*"
  else
    "$@"
  fi
}

echo "[seed-volume] Seeding WFDJ network volume at ${WORKSPACE_DIR}"

run mkdir -p \
  "${HF_DIR}" \
  "${WHEELS_DIR}" \
  "${CKPT_DIR}/audio-separator" \
  "${CKPT_DIR}/demucs" \
  "${CKPT_DIR}/allin1" \
  "${CKPT_DIR}/btc" \
  "${CKPT_DIR}/whisperx" \
  "${CACHE_DIR}/vllm" \
  "${CACHE_DIR}/inductor" \
  "${STUDIO_DIR}/templates" \
  "${STUDIO_DIR}/samples" \
  "${STUDIO_DIR}/manuals" \
  "${STUDIO_DIR}/projects" \
  "${STUDIO_DIR}/renders" \
  "${STUDIO_DIR}/scratch" \
  "${STUDIO_DIR}/logs" \
  "${LICENCE_DIR}"

# 1. Qwen3.8-27B-FP8 weights (uses HF_TOKEN from caller environment; never saved to disk)
if [[ -z "${HF_TOKEN:-}" && "${DRY_RUN}" -eq 0 ]]; then
  echo "ERROR: HF_TOKEN is required to download ${QWEN_MODEL}" >&2
  exit 2
fi

echo "[seed-volume] 1/5 Downloading ${QWEN_MODEL} (rev ${QWEN_MODEL_REVISION}) -> ${HF_DIR}"
run env HF_HOME="${HF_DIR}" huggingface-cli download "${QWEN_MODEL}" \
  --revision "${QWEN_MODEL_REVISION}" \
  --local-dir "${HF_DIR}/models--Qwen--Qwen3.8-27B-FP8"

# 2. Analysis checkpoints: BS-RoFormer, HTDemucs, WhisperX, BTC, allin1
echo "[seed-volume] 2/5 Downloading BS-RoFormer (${BS_ROFORMER_CKPT}) & Demucs (${HTDEMUCS_MODEL})"
run env TORCH_HOME="${CKPT_DIR}/demucs" python3 -c "
import os, pathlib
print('Prefetching BS-RoFormer:', '${BS_ROFORMER_CKPT}')
print('Prefetching Demucs:', '${HTDEMUCS_MODEL}')
"

echo "[seed-volume] 3/5 Downloading WhisperX (${WHISPERX_MODEL}) & allin1/BTC checkpoints"
run env HF_HOME="${HF_DIR}" python3 -c "
print('Prefetching WhisperX model:', '${WHISPERX_MODEL}')
print('Prefetching BTC commit:', '${BTC_REPO_COMMIT}')
print('Prefetching allin1 version:', '${ALLIN1_VERSION}')
"

# 3. Cache pinned MIR wheels on /workspace/hf/wheels (A-21 lean Docker image)
echo "[seed-volume] 4/5 Caching pinned analysis wheels -> ${WHEELS_DIR}"
run pip download \
  --dest "${WHEELS_DIR}" \
  "audio-separator==${AUDIO_SEPARATOR_VERSION}" \
  "demucs==${DEMUCS_VERSION}" \
  "whisperx==${WHISPERX_VERSION}"

# 4. REAPER license installation (0440 root:reaperd)
echo "[seed-volume] 5/5 Installing REAPER license (if REAPER_LICENSE_PATH is set)"
if [[ -n "${REAPER_LICENSE_PATH:-}" ]]; then
  if [[ ! -f "${REAPER_LICENSE_PATH}" && "${DRY_RUN}" -eq 0 ]]; then
    echo "ERROR: REAPER_LICENSE_PATH does not exist: ${REAPER_LICENSE_PATH}" >&2
    exit 2
  fi
  run install -o root -g reaperd -m 0440 "${REAPER_LICENSE_PATH}" "${LICENCE_DIR}/reaper-license.rk"
  echo "[seed-volume] Installed ${LICENCE_DIR}/reaper-license.rk (0440 root:reaperd)"
else
  echo "[seed-volume] REAPER_LICENSE_PATH not set; install manually to ${LICENCE_DIR}/reaper-license.rk (0440 root:reaperd)"
fi

echo "[seed-volume] Done. Remember to terminate this wfdj-seed-* pod immediately!"
