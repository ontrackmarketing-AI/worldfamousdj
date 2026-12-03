#!/usr/bin/env bash
# World Famous DJ (WFDJ v2.1) — Layer-4 Root Pod Billing Guard (§10.5)
# Survives ttt-ci outage, watchdog death, and Neon outage.
#
# Self-terminates the pod via `runpodctl remove pod "$RUNPOD_POD_ID"` if ANY condition holds:
#   1. Pod uptime >= POD_GUARD_MAX_UPTIME_MIN (default 250 min = 4 h 10 m)
#   2. /run/wfdj/heartbeat/last_neon_heartbeat missing or age >= POD_GUARD_HEARTBEAT_LOSS_MIN (default 15 min)
#   3. Current UTC time > NIGHTLY_BOUNDARY_AT + 10 min
#
# Usage:
#   wfdj-pod-guard.sh [--guard-env PATH] [--heartbeat-file PATH] [--dry-run] [--once]
#                     [--uptime-sec N] [--now-epoch N] [--poll-sec N]

set -euo pipefail

GUARD_ENV="/run/wfdj/guard.env"
HEARTBEAT_FILE="/run/wfdj/heartbeat/last_neon_heartbeat"
DRY_RUN=0
RUN_ONCE=0
OVERRIDE_UPTIME_SEC=""
OVERRIDE_NOW_EPOCH=""
POLL_SEC=30
TRIGGER_REASON=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --guard-env) GUARD_ENV="$2"; shift 2 ;;
    --heartbeat-file) HEARTBEAT_FILE="$2"; shift 2 ;;
    --dry-run) DRY_RUN=1; shift ;;
    --once) RUN_ONCE=1; shift ;;
    --uptime-sec) OVERRIDE_UPTIME_SEC="$2"; shift 2 ;;
    --now-epoch) OVERRIDE_NOW_EPOCH="$2"; shift 2 ;;
    --poll-sec) POLL_SEC="$2"; shift 2 ;;
    *)
      echo "[wfdj-pod-guard] Unknown flag: $1" >&2
      exit 2
      ;;
  esac
done

log() {
  printf '[wfdj-pod-guard] %s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >&2
}

if [[ -f "${GUARD_ENV}" ]]; then
  set -a
  # shellcheck disable=SC1090
  source "${GUARD_ENV}"
  set +a
else
  log "WARNING: Guard env file not found: ${GUARD_ENV}"
fi

MAX_UPTIME_MIN="${POD_GUARD_MAX_UPTIME_MIN:-250}"
HEARTBEAT_LOSS_MIN="${POD_GUARD_HEARTBEAT_LOSS_MIN:-15}"
MAX_UPTIME_SEC=$(( MAX_UPTIME_MIN * 60 ))
HEARTBEAT_LOSS_SEC=$(( HEARTBEAT_LOSS_MIN * 60 ))
NIGHTLY_GRACE_SEC=600 # +10 minutes past NIGHTLY_BOUNDARY_AT

# Export RUNPOD_API_KEY so runpodctl can authenticate with the stashed pod-scoped credential
if [[ -n "${RUNPOD_API_KEY:-}" ]]; then
  export RUNPOD_API_KEY
fi

get_now_epoch() {
  if [[ -n "${OVERRIDE_NOW_EPOCH}" ]]; then
    echo "${OVERRIDE_NOW_EPOCH}"
  else
    date -u +%s
  fi
}

get_uptime_sec() {
  if [[ -n "${OVERRIDE_UPTIME_SEC}" ]]; then
    echo "${OVERRIDE_UPTIME_SEC}"
  else
    echo $(( $(get_now_epoch) - SESSION_START_EPOCH ))
  fi
}

parse_iso_to_epoch() {
  local iso="$1"
  if [[ -z "${iso}" ]]; then
    echo ""
    return 0
  fi
  if date -u -d "${iso}" +%s 2>/dev/null; then
    return 0
  fi
  python3 -c 'import datetime, sys; print(int(datetime.datetime.fromisoformat(sys.argv[1].replace("Z", "+00:00")).timestamp()))' "${iso}" 2>/dev/null || echo ""
}

NIGHTLY_EPOCH="$(parse_iso_to_epoch "${NIGHTLY_BOUNDARY_AT:-}")"
SESSION_START_EPOCH="${POD_SESSION_STARTED_AT_EPOCH:-$(get_now_epoch)}"
if ! [[ "${SESSION_START_EPOCH}" =~ ^[0-9]+$ ]]; then
  log "ERROR: invalid pod session start; immediately triggering the guard"
  SESSION_START_EPOCH=0
fi

terminate_self() {
  local reason="$1"
  local pod_id="${RUNPOD_POD_ID:-}"
  log "TRIGGERED (${reason}): terminating pod_id=${pod_id:-<unset>}"
  if [[ "${DRY_RUN}" -eq 1 ]]; then
    printf '{"triggered":true,"reason":"%s","pod_id":"%s","action":"runpodctl remove pod %s","dry_run":true}\n' \
      "${reason}" "${pod_id}" "${pod_id}"
    return 0
  fi
  if [[ -z "${pod_id}" ]]; then
    log "ERROR: RUNPOD_POD_ID is empty; cannot run runpodctl remove pod"
    return 1
  fi
  if ! runpodctl remove pod "${pod_id}"; then
    log "ERROR: termination command failed for pod_id=${pod_id}; will retry"
    return 1
  fi
  log "Termination requested for pod_id=${pod_id}; still running, will retry"
}

check_once() {
  local now_epoch uptime_sec hb_epoch hb_age
  now_epoch="$(get_now_epoch)"
  uptime_sec="$(get_uptime_sec)"
  if [[ -n "${TRIGGER_REASON}" ]]; then
    terminate_self "${TRIGGER_REASON}" || return 1
    [[ "${DRY_RUN}" -eq 1 ]] && return 0
    return 1
  fi

  # Check 1: Hard uptime ceiling (>= 250 min)
  if (( uptime_sec >= MAX_UPTIME_SEC )); then
    TRIGGER_REASON="uptime_exceeded:${uptime_sec}s>=${MAX_UPTIME_SEC}s"
    terminate_self "${TRIGGER_REASON}" || return 1
    [[ "${DRY_RUN}" -eq 1 ]] && return 0
    return 1
  fi

  # Check 2: Neon heartbeat freshness (< 15 min)
  if [[ ! -f "${HEARTBEAT_FILE}" ]]; then
    TRIGGER_REASON="heartbeat_missing:${HEARTBEAT_FILE}"
    terminate_self "${TRIGGER_REASON}" || return 1
    [[ "${DRY_RUN}" -eq 1 ]] && return 0
    return 1
  fi
  hb_epoch="$(tr -d '[:space:]' < "${HEARTBEAT_FILE}" 2>/dev/null || echo 0)"
  if ! [[ "${hb_epoch}" =~ ^[0-9]+$ ]]; then
    hb_epoch=0
  fi
  hb_age=$(( now_epoch - hb_epoch ))
  if (( hb_age >= HEARTBEAT_LOSS_SEC )); then
    TRIGGER_REASON="heartbeat_stale:${hb_age}s>=${HEARTBEAT_LOSS_SEC}s"
    terminate_self "${TRIGGER_REASON}" || return 1
    [[ "${DRY_RUN}" -eq 1 ]] && return 0
    return 1
  fi

  # Check 3: UTC time past NIGHTLY_BOUNDARY_AT + 10 min
  if [[ -n "${NIGHTLY_EPOCH}" ]] && (( now_epoch > NIGHTLY_EPOCH + NIGHTLY_GRACE_SEC )); then
    TRIGGER_REASON="nightly_boundary_exceeded:${now_epoch}>$(( NIGHTLY_EPOCH + NIGHTLY_GRACE_SEC ))"
    terminate_self "${TRIGGER_REASON}" || return 1
    [[ "${DRY_RUN}" -eq 1 ]] && return 0
    return 1
  fi

  if [[ "${DRY_RUN}" -eq 1 && "${RUN_ONCE}" -eq 1 ]]; then
    printf '{"triggered":false,"uptime_sec":%d,"heartbeat_age_sec":%d,"dry_run":true}\n' \
      "${uptime_sec}" "${hb_age}"
  fi
  return 1
}

log "Started (max_uptime=${MAX_UPTIME_MIN}m, hb_loss=${HEARTBEAT_LOSS_MIN}m, nightly=${NIGHTLY_BOUNDARY_AT:-unset}, dry_run=${DRY_RUN})"

while true; do
  if check_once; then
    exit 0
  fi
  if [[ "${RUN_ONCE}" -eq 1 ]]; then
    exit 0
  fi
  sleep "${POLL_SEC}"
done
