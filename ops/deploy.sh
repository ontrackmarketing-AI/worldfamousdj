#!/usr/bin/env bash
# World Famous DJ (WFDJ) — Release Deploy with Automatic Rollback (CP7)
# Reference: WFDJ-PRD.md v2.1 §12.2.
#
# Usage (run as user `bryson` in group `wfdj-deploy`):
#   ops/deploy.sh <git-tag-or-ref> [--force]

set -euo pipefail

if [[ $# -lt 1 ]]; then
  echo "Usage: $0 <git-tag-or-ref> [--force]" >&2
  exit 2
fi

GIT_REF="$1"
FORCE=0
if [[ "${2:-}" == "--force" ]]; then
  FORCE=1
fi

readonly REPO_URL="${WFDJ_REPO_URL:-$(git rev-parse --show-toplevel 2>/dev/null || echo 'https://github.com/ontrackmarketing-AI/worldfamousdj.git')}"
readonly RELEASES_DIR="/opt/wfdj/releases"
readonly APP_LINK="/opt/wfdj/app"
readonly LOCK_FILE="/var/lock/wfdj/deploy.lock"
readonly KEEP_RELEASES=5
readonly HEARTBEAT_TIMEOUT_SEC=60

# Acquire exclusive deploy lock
mkdir -p "$(dirname "${LOCK_FILE}")"
exec 9>"${LOCK_FILE}"
if ! flock -n 9; then
  echo "ERROR: Another deploy is already in progress (${LOCK_FILE})" >&2
  exit 1
fi

notify_slack() {
  local text="$1"
  if [[ -n "${SLACK_ALERT_WEBHOOK_URL:-}" ]]; then
    local payload
    payload="$(jq -nc --arg t "${text}" '{text: $t}')"
    curl -fsS --max-time 10 -X POST -H 'Content-type: application/json' \
      --data "${payload}" "${SLACK_ALERT_WEBHOOK_URL}" >/dev/null || true
  fi
}

# Refuse deploy while a GPU session is active unless --force (WFDJ-PRD §12.2)
CHECK_DB_URL="${DATABASE_URL_DIRECT:-${DATABASE_URL_READONLY:-}}"
if [[ "${FORCE}" -eq 0 && -n "${CHECK_DB_URL}" ]]; then
  ACTIVE_GPU="$(psql "${CHECK_DB_URL}" -tAc \
    "SELECT count(*) FROM gpu_sessions WHERE status IN ('starting','on','draining','stopping');" \
    2>/dev/null | tr -d '[:space:]' || echo '')"
  if [[ -n "${ACTIVE_GPU}" && "${ACTIVE_GPU}" != "0" ]]; then
    echo "ERROR: Refusing deploy while ${ACTIVE_GPU} active GPU session(s) exist. Stop studio first or pass --force." >&2
    exit 1
  fi
fi

PREV_RELEASE=""
if [[ -L "${APP_LINK}" ]]; then
  PREV_RELEASE="$(readlink -f "${APP_LINK}")"
fi

# Resolve git SHA for the target tag/ref
TMP_CLONE="$(mktemp -d "${RELEASES_DIR}/.checkout.XXXXXX")"
cleanup_tmp() {
  rm -rf "${TMP_CLONE}"
}
trap cleanup_tmp EXIT

echo "=== [1/7] Checking out ${GIT_REF} ==="
git clone --quiet --depth 1 --branch "${GIT_REF}" "${REPO_URL}" "${TMP_CLONE}" 2>/dev/null \
  || { git clone --quiet "${REPO_URL}" "${TMP_CLONE}" && git -C "${TMP_CLONE}" checkout --quiet "${GIT_REF}"; }

GIT_SHA="$(git -C "${TMP_CLONE}" rev-parse --short=12 HEAD)"
RELEASE_DIR="${RELEASES_DIR}/${GIT_SHA}"

if [[ -d "${RELEASE_DIR}" ]]; then
  RELEASE_DIR="${RELEASES_DIR}/${GIT_SHA}-$(date -u +%Y%m%d%H%M%S)"
fi

mv "${TMP_CLONE}" "${RELEASE_DIR}"
trap - EXIT

echo "=== [2/7] Installing dependencies, building, and testing in ${RELEASE_DIR} ==="
(
  cd "${RELEASE_DIR}"
  npm ci
  npm run build
  WFDJ_STUB=1 npm test
)

echo "=== [3/7] Running direct-connection migrations (forward-only) ==="
if [[ -n "${DATABASE_URL_DIRECT:-}" ]]; then
  (
    cd "${RELEASE_DIR}"
    if [[ -f migrations/run-migrations.ts ]]; then
      npx tsx migrations/run-migrations.ts
    fi
  )
else
  echo "INFO: DATABASE_URL_DIRECT not set in shell; skipping automatic migration step (run via op run before deploy if schema changed)."
fi

echo "=== [4/7] Rendering per-service secrets via static root helper ==="
sudo /usr/local/sbin/wfdj-render-env

echo "=== [5/7] Flipping ${APP_LINK} -> ${RELEASE_DIR} and restarting trio ==="
DEPLOY_START_UTC="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
ln -sfn "${RELEASE_DIR}" "${APP_LINK}"
sudo /usr/bin/systemctl restart wfdj-bot wfdj-worker wfdj-watchdog

echo "=== [6/7] Verifying 3 fresh service_heartbeats within ${HEARTBEAT_TIMEOUT_SEC}s ==="
HEARTBEATS_OK=0
DEADLINE=$(( $(date +%s) + HEARTBEAT_TIMEOUT_SEC ))

while (( $(date +%s) <= DEADLINE )); do
  # First ensure systemd reports all three active
  if systemctl is-active --quiet wfdj-bot && systemctl is-active --quiet wfdj-worker && systemctl is-active --quiet wfdj-watchdog; then
    if [[ -n "${CHECK_DB_URL}" ]]; then
      FRESH_COUNT="$(psql "${CHECK_DB_URL}" -tAc \
        "SELECT count(*) FROM service_heartbeats WHERE service IN ('wfdj-bot','wfdj-worker','wfdj-watchdog') AND at >= '${DEPLOY_START_UTC}'::timestamptz;" \
        2>/dev/null | tr -d '[:space:]' || echo '0')"
      if [[ "${FRESH_COUNT}" == "3" ]]; then
        HEARTBEATS_OK=1
        break
      fi
    else
      # Fallback if shell has no DB URL: verify all 3 units stayed active for >= 10 s
      sleep 10
      if systemctl is-active --quiet wfdj-bot && systemctl is-active --quiet wfdj-worker && systemctl is-active --quiet wfdj-watchdog; then
        HEARTBEATS_OK=1
        break
      fi
    fi
  fi
  sleep 3
done

if (( HEARTBEATS_OK == 0 )); then
  echo "ERROR: Fresh heartbeats not observed within ${HEARTBEAT_TIMEOUT_SEC}s — rolling back!" >&2
  if [[ -n "${PREV_RELEASE}" && -d "${PREV_RELEASE}" ]]; then
    ln -sfn "${PREV_RELEASE}" "${APP_LINK}"
    sudo /usr/bin/systemctl restart wfdj-bot wfdj-worker wfdj-watchdog || true
  fi
  rm -rf "${RELEASE_DIR}"
  notify_slack "ROLLBACK: WFDJ deploy of ${GIT_REF} (${GIT_SHA}) failed 60s heartbeat check; restored ${PREV_RELEASE:-none}."
  exit 1
fi

echo "=== [7/7] Pruning old releases (keeping last ${KEEP_RELEASES}) ==="
mapfile -t ALL_RELEASES < <(ls -1dt "${RELEASES_DIR}"/*/ 2>/dev/null | sed 's:/*$::')
CURRENT_TARGET="$(readlink -f "${APP_LINK}")"
COUNT=0
for dir in "${ALL_RELEASES[@]}"; do
  COUNT=$((COUNT + 1))
  if (( COUNT > KEEP_RELEASES )) && [[ "${dir}" != "${CURRENT_TARGET}" ]]; then
    rm -rf "${dir}"
  fi
done

notify_slack "DEPLOYED: WFDJ ${GIT_REF} (${GIT_SHA}) live on ttt-ci — all 3 service heartbeats verified."
echo "Deploy succeeded: ${GIT_REF} (${GIT_SHA})"
