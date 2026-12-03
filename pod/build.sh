#!/usr/bin/env bash
# World Famous DJ (WFDJ v2.1) — Build, Push GHCR & Update RunPod Template (§8.1, RP7)
# Usage:
#   GHCR_OWNER=myorg ./pod/build.sh [--no-push] [--dry-run]
# Optional RunPod template update (REST v2):
#   RUNPOD_API_KEY=... RUNPOD_TEMPLATE_ID=... ./pod/build.sh

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
# shellcheck source=pod/versions.lock
source "${SCRIPT_DIR}/versions.lock"

DRY_RUN=0
NO_PUSH=0
for arg in "$@"; do
  case "${arg}" in
    --dry-run) DRY_RUN=1 ;;
    --no-push) NO_PUSH=1 ;;
    *)
      echo "Unknown argument: ${arg}" >&2
      exit 2
      ;;
  esac
done

GHCR_OWNER="${GHCR_OWNER:-}"
GHCR_OWNER="${GHCR_OWNER,,}"
if [[ -z "${GHCR_OWNER}" ]]; then
  echo "ERROR: GHCR_OWNER environment variable is required (e.g. GHCR_OWNER=worldfamousdj)" >&2
  exit 2
fi

GIT_SHA="${GIT_SHA:-$(git -C "${REPO_ROOT}" rev-parse HEAD 2>/dev/null || true)}"
if ! [[ "${GIT_SHA}" =~ ^[0-9a-f]{40}$ ]]; then
  echo "ERROR: GIT_SHA must be the full 40-character source commit; supply it explicitly if git is unavailable." >&2
  exit 2
fi
IMAGE_REPO="ghcr.io/${GHCR_OWNER}/wfdj-pro6000-qwen-dsh"
IMAGE_TAG="${IMAGE_REPO}:${GIT_SHA}"
RUNPOD_API_BASE="${RUNPOD_API_BASE:-https://api.runpod.io/v2}"

echo "[wfdj-build] Building ${IMAGE_TAG} from ${REPO_ROOT}"

BUILD_CMD=(
  docker build
  --file "${SCRIPT_DIR}/Dockerfile"
  --tag "${IMAGE_TAG}"
  --build-arg "CUDA_BASE_IMAGE=${CUDA_BASE_IMAGE}"
  --build-arg "VLLM_VERSION=${VLLM_VERSION}"
  --build-arg "TRANSFORMERS_VERSION=${TRANSFORMERS_VERSION}"
  --build-arg "QWEN_MODEL_REVISION=${QWEN_MODEL_REVISION}"
  --build-arg "DSH_VERSION=${DSH_VERSION}"
  --build-arg "REAPER_VERSION=${REAPER_VERSION}"
  --build-arg "REAPER_SHA256=${REAPER_SHA256}"
  --build-arg "SURGE_XT_VERSION=${SURGE_XT_VERSION}"
  --build-arg "SURGE_XT_SHA256=${SURGE_XT_SHA256}"
  --build-arg "VITAL_VERSION=${VITAL_VERSION}"
  --build-arg "LSP_PLUGINS_VERSION=${LSP_PLUGINS_VERSION}"
  --build-arg "RUNPODCTL_VERSION=${RUNPODCTL_VERSION}"
  --build-arg "RUNPODCTL_SHA256=${RUNPODCTL_SHA256}"
  --build-arg "TAILSCALE_VERSION=${TAILSCALE_VERSION}"
  --build-arg "TAILSCALE_SHA256=${TAILSCALE_SHA256}"
  --build-arg "MATCHERING_VERSION=${MATCHERING_VERSION}"
  --build-arg "NODE_MAJOR=${NODE_MAJOR}"
  --build-arg "GIT_SHA=${GIT_SHA}"
  "${REPO_ROOT}"
)

PREFLIGHT_MOUNTS=()
if [[ -n "${WFDJ_VITAL_VST3_DIR:-}" ]]; then
  [[ -d "${WFDJ_VITAL_VST3_DIR}" && "${WFDJ_VITAL_VST3_DIR}" = /* ]] || { echo 'ERROR: WFDJ_VITAL_VST3_DIR must be an absolute directory' >&2; exit 2; }
  [[ "${WFDJ_VITAL_SHA256:-}" =~ ^[0-9a-f]{64}$ ]] || { echo 'ERROR: WFDJ_VITAL_SHA256 must be the lowercase SHA-256 of the Vital module' >&2; exit 2; }
  PREFLIGHT_MOUNTS+=(--mount "type=bind,src=${WFDJ_VITAL_VST3_DIR},dst=/usr/local/lib/vst3/Vital.vst3,readonly" --env "WFDJ_VITAL_SHA256=${WFDJ_VITAL_SHA256}")
fi
if [[ "${DRY_RUN}" -eq 1 ]]; then
  echo "[DRY-RUN] ${BUILD_CMD[*]}"
  printf '[DRY-RUN]'; printf ' %q' docker run --rm --network none "${PREFLIGHT_MOUNTS[@]}" --entrypoint /bin/bash "${IMAGE_TAG}" /opt/wfdj/tools/check-image.sh; printf '\n'
else
  "${BUILD_CMD[@]}"
  docker run --rm --network none "${PREFLIGHT_MOUNTS[@]}" --entrypoint /bin/bash "${IMAGE_TAG}" /opt/wfdj/tools/check-image.sh
fi

if [[ "${NO_PUSH}" -eq 0 ]]; then
  echo "[wfdj-build] Pushing ${IMAGE_TAG}"
  if [[ "${DRY_RUN}" -eq 1 ]]; then
    echo "[DRY-RUN] docker push ${IMAGE_TAG}"
  else
    docker push "${IMAGE_TAG}"
  fi
fi

if [[ "${NO_PUSH}" -eq 0 && -n "${RUNPOD_API_KEY:-}" && -n "${RUNPOD_TEMPLATE_ID:-}" ]]; then
  echo "[wfdj-build] Updating RunPod template ${RUNPOD_TEMPLATE_ID} via REST v2 -> ${IMAGE_TAG}"
  PAYLOAD="$(printf '{"imageName":"%s"}' "${IMAGE_TAG}")"
  if [[ "${DRY_RUN}" -eq 1 ]]; then
    echo "[DRY-RUN] curl -fsSL -X PATCH ${RUNPOD_API_BASE}/templates/${RUNPOD_TEMPLATE_ID} -d '${PAYLOAD}'"
  else
    curl -fsSL \
      -X PATCH \
      -H "Authorization: Bearer ${RUNPOD_API_KEY}" \
      -H "Content-Type: application/json" \
      -d "${PAYLOAD}" \
      "${RUNPOD_API_BASE}/templates/${RUNPOD_TEMPLATE_ID}" >/dev/null
    echo "[wfdj-build] RunPod template ${RUNPOD_TEMPLATE_ID} updated to ${IMAGE_TAG}"
  fi
else
  echo "[wfdj-build] Skipping template API update."
fi

echo "[wfdj-build] Complete: ${IMAGE_TAG}"
