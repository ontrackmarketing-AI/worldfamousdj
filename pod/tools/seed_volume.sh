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
if [[ -r "${SCRIPT_DIR}/../versions.lock" ]]; then
  source "${SCRIPT_DIR}/../versions.lock"
else
  # The installed image keeps the lock alongside the read-only studio assets.
  source /opt/studio/versions.lock
fi

DRY_RUN=0
SEPARATION_ONLY=0
WHISPER_ONLY=0
ALLIN1_ONLY=0
BTC_ONLY=0
ALIGN_EN_ONLY=0
for arg in "$@"; do
  case "${arg}" in
    --dry-run) DRY_RUN=1 ;;
    --separation-only) SEPARATION_ONLY=1 ;;
    --whisper-only) WHISPER_ONLY=1 ;;
    --allin1-only) ALLIN1_ONLY=1 ;;
    --btc-only) BTC_ONLY=1 ;;
    --alignment-en-only) ALIGN_EN_ONLY=1 ;;
    *)
      echo "Unknown argument: ${arg}" >&2
      exit 2
      ;;
  esac
done

# The full seed also needs verified allin1, BTC, WhisperX and Qwen provisioning.
# Refuse to report success while those paths remain unimplemented.
if (( SEPARATION_ONLY + WHISPER_ONLY + ALLIN1_ONLY + BTC_ONLY + ALIGN_EN_ONLY > 1 )); then
  echo "ERROR: select one seed mode" >&2
  exit 2
fi
if (( SEPARATION_ONLY + WHISPER_ONLY + ALLIN1_ONLY + BTC_ONLY + ALIGN_EN_ONLY == 0 )); then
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

if [[ "${ALIGN_EN_ONLY}" -eq 1 ]]; then
  align_dir="${CKPT_DIR}/demucs/hub/checkpoints"
  align_path="${align_dir}/${WHISPERX_EN_ALIGN_FILE}"
  run mkdir -p "${align_dir}"
  if [[ "${DRY_RUN}" -eq 1 ]]; then
    echo "[DRY-RUN] fetch English alignment checkpoint and verify ${WHISPERX_EN_ALIGN_SHA256}"
  else
    if [[ ! -f "${align_path}" ]]; then
      tmp="$(mktemp "${align_dir}/.alignment.XXXXXX")"
      trap 'rm -f "${tmp}"' EXIT
      curl --fail --location --retry 2 "https://download.pytorch.org/torchaudio/models/${WHISPERX_EN_ALIGN_FILE}" -o "${tmp}"
      printf '%s  %s\n' "${WHISPERX_EN_ALIGN_SHA256}" "${tmp}" | sha256sum --check --status
      chmod 0644 "${tmp}"
      mv "${tmp}" "${align_path}"
      trap - EXIT
    fi
    printf '%s  %s\n' "${WHISPERX_EN_ALIGN_SHA256}" "${align_path}" | sha256sum --check --status || { echo 'ERROR: English alignment digest mismatch' >&2; exit 1; }
    chmod -R a+rX "${CKPT_DIR}/demucs"
  fi
  run env TORCH_HOME="${CKPT_DIR}/demucs" "${WFDJ_MIR_PYTHON:-/opt/wfdj/mir/bin/python}" -c \
    'import whisperx; whisperx.load_align_model(language_code="en", device="cpu")'
  echo "[seed-volume] English alignment only; other languages and ASR load remain unverified."
  exit 0
fi

if [[ "${BTC_ONLY}" -eq 1 ]]; then
  # The 170-class checkpoint is an independently reviewable asset. The BTC
  # adapter, dependencies, confidence semantics and rights are still unverified.
  btc_path="${CKPT_DIR}/btc/btc_model_large_voca.pt"
  if [[ "${DRY_RUN}" -eq 1 ]]; then
    echo "[DRY-RUN] fetch BTC commit ${BTC_REPO_COMMIT} and verify sha256 ${BTC_LARGE_SHA256}"
  else
    if [[ ! -f "${btc_path}" ]]; then
      tmp="$(mktemp "${CKPT_DIR}/btc/.checkpoint.XXXXXX")"
      trap 'rm -f "${tmp}"' EXIT
      curl --fail --location --retry 2 \
        "https://raw.githubusercontent.com/jayg996/BTC-ISMIR19/${BTC_REPO_COMMIT}/test/btc_model_large_voca.pt" -o "${tmp}"
      printf '%s  %s\n' "${BTC_LARGE_SHA256}" "${tmp}" | sha256sum --check --status
      chmod 0644 "${tmp}"
      mv "${tmp}" "${btc_path}"
      trap - EXIT
    fi
    printf '%s  %s\n' "${BTC_LARGE_SHA256}" "${btc_path}" | sha256sum --check --status || {
      echo "ERROR: BTC checkpoint digest mismatch: ${btc_path}" >&2; exit 1;
    }
    chmod 0755 "${CKPT_DIR}/btc"
    chmod 0644 "${btc_path}"
  fi
  echo "[seed-volume] BTC checkpoint only; runtime adapter and model rights are not verified."
  exit 0
fi

if [[ "${ALLIN1_ONLY}" -eq 1 ]]; then
  # The upstream harmonix-all ensemble comprises eight fold weights. Cache the
  # pinned revision in the same HF_HOME used by the worker; this does not
  # install or prove the required NATTEN and madmom runtime dependencies.
  run env HF_HOME="${HF_DIR}" WFDJ_ALLIN1_REVISION="${ALLIN1_HF_REVISION}" "${WFDJ_ALLIN1_PYTHON:-/opt/wfdj/python311/venv/bin/python}" -c \
    'import os; from huggingface_hub import snapshot_download; snapshot_download(repo_id="taejunkim/allinone", revision=os.environ["WFDJ_ALLIN1_REVISION"], allow_patterns=["harmonix-fold*.pth"])'
  if [[ "${DRY_RUN}" -eq 0 ]]; then
    snapshot="${HF_DIR}/hub/models--taejunkim--allinone/snapshots/${ALLIN1_HF_REVISION}"
    count="$(find "${snapshot}" -maxdepth 1 -name "harmonix-fold*.pth" | wc -l)"
    [[ "${count}" -eq 8 ]] || { echo "ERROR: expected 8 allin1 checkpoints, found ${count}" >&2; exit 1; }
    for file in "${snapshot}"/harmonix-fold*.pth; do test -s "${file}"; done
    chmod -R a+rX "${HF_DIR}/hub/models--taejunkim--allinone"
  fi
  echo "[seed-volume] allin1 weights only; NATTEN and madmom runtime are not verified."
  exit 0
fi

if [[ "${WHISPER_ONLY}" -eq 1 ]]; then
  # faster-whisper 1.1.0 maps large-v3-turbo to this CTranslate2 repository.
  # Pin the snapshot and use a local path at runtime; language-specific
  # alignment and VAD models remain separate, unverified prerequisites.
  model_dir="${CKPT_DIR}/whisperx/${WHISPERX_MODEL}"
  run mkdir -p "${model_dir}"
  run env WFDJ_WHISPER_REPO="${WHISPERX_HF_REPO}" WFDJ_WHISPER_REVISION="${WHISPERX_HF_REVISION}" WFDJ_WHISPER_OUTPUT="${model_dir}" "${WFDJ_MIR_PYTHON:-/opt/wfdj/mir/bin/python}" -c \
    'import os; from huggingface_hub import snapshot_download; snapshot_download(repo_id=os.environ["WFDJ_WHISPER_REPO"], revision=os.environ["WFDJ_WHISPER_REVISION"], local_dir=os.environ["WFDJ_WHISPER_OUTPUT"], allow_patterns=["config.json", "preprocessor_config.json", "model.bin", "tokenizer.json", "vocabulary.*"])'
  if [[ "${DRY_RUN}" -eq 0 ]]; then
    for file in config.json model.bin tokenizer.json; do
      test -s "${model_dir}/${file}" || { echo "ERROR: missing WhisperX model file ${file}" >&2; exit 1; }
    done
    chmod 0755 "${CKPT_DIR}/whisperx" "${model_dir}"
    chmod -R a+rX "${model_dir}"
    (cd "${model_dir}" && sha256sum config.json model.bin tokenizer.json > SHA256SUMS)
  fi
  echo "[seed-volume] Whisper ASR snapshot only; alignment and VAD assets are not verified."
  exit 0
fi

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
run env AUDIO_SEPARATOR_MODEL_DIR="${CKPT_DIR}/audio-separator" WFDJ_BS_CHECKPOINT="${BS_ROFORMER_CKPT}" "${WFDJ_MIR_PYTHON:-/opt/wfdj/mir/bin/python}" -c \
  'import os; from audio_separator.separator import Separator; Separator().load_model(model_filename=os.environ["WFDJ_BS_CHECKPOINT"])'
echo "[seed-volume] Loading ${HTDEMUCS_MODEL} into ${CKPT_DIR}/demucs"
run env TORCH_HOME="${CKPT_DIR}/demucs" WFDJ_DEMUCS_MODEL="${HTDEMUCS_MODEL}" "${WFDJ_MIR_PYTHON:-/opt/wfdj/mir/bin/python}" -c \
  'import os; from demucs.pretrained import get_model; get_model(os.environ["WFDJ_DEMUCS_MODEL"])'
echo "[seed-volume] Loading allin1's ${ALLIN1_DEMUCS_MODEL} into ${CKPT_DIR}/demucs"
run env TORCH_HOME="${CKPT_DIR}/demucs" WFDJ_DEMUCS_MODEL="${ALLIN1_DEMUCS_MODEL}" "${WFDJ_ALLIN1_PYTHON:-/opt/wfdj/python311/venv/bin/python}" -c \
  'import os; from demucs.pretrained import get_model; get_model(os.environ["WFDJ_DEMUCS_MODEL"])'
if [[ "${DRY_RUN}" -eq 0 ]]; then
  chmod -R a+rX "${CKPT_DIR}/audio-separator" "${CKPT_DIR}/demucs"
  test -s "${CKPT_DIR}/audio-separator/${BS_ROFORMER_CKPT}"
  find "${CKPT_DIR}/audio-separator" "${CKPT_DIR}/demucs" -type f -exec sha256sum {} + > "${CKPT_DIR}/separation-sha256.txt"
  echo "[seed-volume] Separation checkpoint hashes: ${CKPT_DIR}/separation-sha256.txt"
fi
echo "[seed-volume] Separation models only; full image and other models are not verified."
