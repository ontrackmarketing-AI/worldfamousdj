#!/usr/bin/env bash
# World Famous DJ (WFDJ v2.1) — Network Volume Seeding Script (§10.4, §10.6, A-21)
# Run ONCE on a manual `wfdj-seed-*` pod with the 250 GB `wfdj-qwen-weights` volume mounted at /workspace.
# Never runs during normal studio sessions. Never stores HF_TOKEN on disk.
#
# Usage:
#   WORKSPACE_DIR=/workspace ./pod/tools/seed_volume.sh --separation-only [--dry-run]

set -euo pipefail
# Checkpoints are public model artifacts and must be readable by wfdjsvc.
umask 0022

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=pod/versions.lock
source "${SCRIPT_DIR}/../versions.lock"

DRY_RUN=0
SEPARATION_ONLY=0
for arg in "$@"; do
  case "${arg}" in
    --dry-run) DRY_RUN=1 ;;
    --separation-only) SEPARATION_ONLY=1 ;;
    *)
      echo "Unknown argument: ${arg}" >&2
      exit 2
      ;;
  esac
done

# The full seed also needs verified allin1, BTC, WhisperX and Qwen provisioning.
# Refuse to report success while those paths remain unimplemented.
if [[ "${SEPARATION_ONLY}" -eq 0 ]]; then
  echo "ERROR: full volume seeding is incomplete (allin1, BTC and WhisperX checkpoints are not provisioned). Use --separation-only for the two separation models." >&2
  exit 2
fi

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

# Existing seed directories may have been created under a restrictive umask.
run chmod 0755 "${HF_DIR}" "${CKPT_DIR}" "${CKPT_DIR}/audio-separator" "${CKPT_DIR}/demucs"

# Warm the exact caches used by the pod worker. The upstream loaders fetch
# companion config files as well as model weights; merely printing names is not
# a successful seed. Runtime must set the same AUDIO_SEPARATOR_MODEL_DIR and
# TORCH_HOME paths. Hashes below record the retrieved bytes for later review;
# they are not a substitute for trusted upstream checksums or licence review.
echo "[seed-volume] Fetching and checking ${BS_ROFORMER_CKPT}"
BS_PATH="${CKPT_DIR}/audio-separator/${BS_ROFORMER_CKPT}"
if [[ "${DRY_RUN}" -eq 1 ]]; then
  echo "[DRY-RUN] fetch upstream model and verify sha256 ${BS_ROFORMER_SHA256}"
else
  if [[ ! -f "${BS_PATH}" ]]; then
    tmp="$(mktemp "${CKPT_DIR}/audio-separator/.checkpoint.XXXXXX")"
    trap 'rm -f "${tmp}"' EXIT
    curl --fail --location --retry 2 \
      "https://github.com/TRvlvr/model_repo/releases/download/all_public_uvr_models/${BS_ROFORMER_CKPT}" \
      -o "${tmp}"
    printf '%s  %s\n' "${BS_ROFORMER_SHA256}" "${tmp}" | sha256sum --check --status
    chmod 0644 "${tmp}"
    mv "${tmp}" "${BS_PATH}"
    trap - EXIT
  fi
  printf '%s  %s\n' "${BS_ROFORMER_SHA256}" "${BS_PATH}" | sha256sum --check --status || {
    echo "ERROR: BS-RoFormer checkpoint digest mismatch: ${BS_PATH}" >&2
    exit 1
  }
  chmod 0644 "${BS_PATH}"
fi
echo "[seed-volume] Loading ${BS_ROFORMER_CKPT} into ${CKPT_DIR}/audio-separator"
run env AUDIO_SEPARATOR_MODEL_DIR="${CKPT_DIR}/audio-separator" WFDJ_BS_CHECKPOINT="${BS_ROFORMER_CKPT}" python3 -c \
  'import os; from audio_separator.separator import Separator; Separator().load_model(model_filename=os.environ["WFDJ_BS_CHECKPOINT"])'
echo "[seed-volume] Loading ${HTDEMUCS_MODEL} into ${CKPT_DIR}/demucs"
run env TORCH_HOME="${CKPT_DIR}/demucs" WFDJ_DEMUCS_MODEL="${HTDEMUCS_MODEL}" python3 -c \
  'import os; from demucs.pretrained import get_model; get_model(os.environ["WFDJ_DEMUCS_MODEL"])'
if [[ "${DRY_RUN}" -eq 0 ]]; then
  chmod -R a+rX "${CKPT_DIR}/audio-separator" "${CKPT_DIR}/demucs"
  test -s "${CKPT_DIR}/audio-separator/${BS_ROFORMER_CKPT}"
  find "${CKPT_DIR}/audio-separator" "${CKPT_DIR}/demucs" -type f -exec sha256sum {} + > "${CKPT_DIR}/separation-sha256.txt"
  echo "[seed-volume] Separation checkpoint hashes: ${CKPT_DIR}/separation-sha256.txt"
fi
echo "[seed-volume] Separation models only; full image and other models are not verified."
