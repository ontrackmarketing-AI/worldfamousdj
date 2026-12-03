#!/usr/bin/env bash
# World Famous DJ (WFDJ) — Release Deploy with Automatic Rollback (CP7)
# Reference: WFDJ-PRD.md v2.1 §12.2.
#
# Usage (run as user `bryson` in group `wfdj-deploy`):
#   ops/deploy.sh <git-tag-or-ref> [--force]

set -euo pipefail
umask 022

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
readonly CHECK_DB_URL="${DATABASE_URL_DIRECT:?Export DATABASE_URL_DIRECT for migrations and heartbeat verification}"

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

query_db() {
  PGCONNECT_TIMEOUT=5 PGOPTIONS="-c statement_timeout=5000" \
    psql --dbname="${CHECK_DB_URL}" --no-psqlrc --no-password -qAt -v ON_ERROR_STOP=1 "$@"
}

require_idle_studio() {
  if (( FORCE )); then
    return
  fi
  local active_gpu
  active_gpu="$(query_db -c "SELECT count(*) FROM gpu_sessions WHERE status IN ('starting','on','draining','stopping');")"
  if [[ "${active_gpu}" != "0" ]]; then
    echo "ERROR: Studio must be idle before deploy. Stop studio first or pass --force." >&2
    exit 1
  fi
}

point_app_at() {
  local next_link="${APP_LINK}.next.$$"
  ln -s "$1" "${next_link}" || return
  if ! mv -Tf "${next_link}" "${APP_LINK}"; then
    rm -f "${next_link}"
    return 1
  fi
}

require_idle_studio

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

GIT_SHA="$(git -C "${TMP_CLONE}" rev-parse HEAD)"
RELEASE_DIR="${RELEASES_DIR}/${GIT_SHA:0:12}"

if [[ -d "${RELEASE_DIR}" ]]; then
  RELEASE_DIR="${RELEASE_DIR}-${TMP_CLONE##*.}"
fi

RELEASE_INSTANCE="${RELEASE_DIR##*/}"
printf '%s\n%s\n' "${GIT_SHA}" "${RELEASE_INSTANCE}" > "${TMP_CLONE}/.wfdj-release"
# mktemp creates mode 0700. The systemd service UIDs need to traverse the release.
chmod 0755 "${TMP_CLONE}"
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
(
  cd "${RELEASE_DIR}"
  npm run db:migrate
)

echo "=== [4/7] Rendering per-service secrets via static root helper ==="
sudo /usr/local/sbin/wfdj-render-env

echo "=== [5/7] Flipping ${APP_LINK} -> ${RELEASE_DIR} and restarting trio ==="
require_idle_studio
DEPLOY_START="$(query_db -c 'SELECT clock_timestamp();')"
point_app_at "${RELEASE_DIR}"

echo "=== [6/7] Verifying 3 fresh service_heartbeats within ${HEARTBEAT_TIMEOUT_SEC}s ==="
verify_heartbeats() {
  local deadline=$(( SECONDS + HEARTBEAT_TIMEOUT_SEC ))
  local fresh_count
  while (( SECONDS <= deadline )); do
    # The units allow five rapid restarts. Roll back before they hit the limit.
    if systemctl show --property=NRestarts --value wfdj-bot wfdj-worker wfdj-watchdog |
       grep -Eq '^([2-9]|[1-9][0-9]+)$'; then
      return 1
    fi
    if systemctl is-active --quiet wfdj-bot &&
       systemctl is-active --quiet wfdj-worker &&
       systemctl is-active --quiet wfdj-watchdog; then
      fresh_count="$(query_db -v started="${DEPLOY_START}" -v sha="${GIT_SHA}" \
        -v instance="${RELEASE_INSTANCE}" 2>/dev/null <<'SQL'
SELECT count(*)
FROM service_heartbeats
WHERE service IN ('wfdj-bot', 'wfdj-worker', 'wfdj-watchdog')
  AND at >= :'started'::timestamptz
  AND detail->>'release_sha' = :'sha'
  AND detail->>'release_instance' = :'instance';
SQL
      )" || fresh_count=0
      if [[ "${fresh_count}" == "3" ]]; then
        return 0
      fi
    fi
    sleep 3
  done
  return 1
}

if ! sudo /usr/bin/systemctl restart wfdj-bot wfdj-worker wfdj-watchdog || ! verify_heartbeats; then
  echo "ERROR: Restart or release heartbeat verification failed. Rolling back." >&2
  if [[ -n "${PREV_RELEASE}" ]] && point_app_at "${PREV_RELEASE}" &&
     sudo /usr/bin/systemctl restart wfdj-bot wfdj-worker wfdj-watchdog; then
    rm -rf "${RELEASE_DIR}"
    notify_slack "ROLLBACK: WFDJ deploy of ${GIT_REF} (${GIT_SHA}) failed. Restored ${PREV_RELEASE}."
  elif [[ -z "${PREV_RELEASE}" ]]; then
    rm -f "${APP_LINK}"
    sudo /usr/bin/systemctl restart wfdj-bot wfdj-worker wfdj-watchdog || true
    notify_slack "ROLLBACK: First WFDJ deploy of ${GIT_REF} (${GIT_SHA}) failed. Cleared the app link."
  else
    notify_slack "ROLLBACK FAILED: WFDJ deploy of ${GIT_REF} (${GIT_SHA}) needs operator recovery."
    echo "ERROR: Could not restore and restart ${PREV_RELEASE}." >&2
  fi
  exit 1
fi

echo "=== [7/7] Pruning old releases (keeping last ${KEEP_RELEASES}) ==="
mapfile -d '' -t ALL_RELEASES < <(
  find "${RELEASES_DIR}" -mindepth 1 -maxdepth 1 -type d ! -name '.*' -printf '%T@ %p\0' |
    sort -znr | cut -z -d ' ' -f2-
)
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
