#!/usr/bin/env bash
# World Famous DJ (WFDJ v2.1) — Pod Root Bootstrap Entrypoint (§4.4 6-step sequence)
# Runs as PID 1 (under tini) as root, isolates secrets into per-UID env files, scrubs PID 1 env,
# joins Tailscale (userspace-networking + --ssh), atomically syncs read-only assets, and starts
# 3-UID supervisord + root wfdj-pod-guard.

set -euo pipefail
umask 0077

log() {
  printf '[wfdj-entrypoint] %s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >&2
}

POD_SESSION_STARTED_AT_EPOCH="${POD_SESSION_STARTED_AT_EPOCH:-$(date -u +%s)}"
SESSION_ID="${WFDJ_SESSION_ID:-$(cat /proc/sys/kernel/random/uuid)}"
TRIAL_JOB_ID="${WFDJ_TRIAL_JOB_ID:-}"
TRIAL_ID_INVALID=0
if [[ -n $TRIAL_JOB_ID && ! $TRIAL_JOB_ID =~ ^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$ ]]; then
  TRIAL_ID_INVALID=1
  TRIAL_JOB_ID=""
fi
TAILSCALE_HOSTNAME="${TAILSCALE_HOSTNAME_GPU_POD:-wfdj-music}"
GUARD_PID=""
TAILSCALED_PID=""

cleanup() {
  log "Shutdown signal received; cleaning up..."
  if [[ -n "${GUARD_PID}" ]] && kill -0 "${GUARD_PID}" 2>/dev/null; then
    kill -TERM "${GUARD_PID}" 2>/dev/null || true
  fi
  if command -v tailscale >/dev/null 2>&1; then
    tailscale --socket=/run/tailscale/tailscaled.sock logout 2>/dev/null || true
  fi
  if [[ -n "${TAILSCALED_PID}" ]] && kill -0 "${TAILSCALED_PID}" 2>/dev/null; then
    kill -TERM "${TAILSCALED_PID}" 2>/dev/null || true
  fi
}
trap cleanup EXIT INT TERM

# ---------------------------------------------------------------------------
# Step 1: Isolate secrets into 0600 env files per trust boundary (§4.4 step 1)
# ---------------------------------------------------------------------------
log "Step 1/6: Writing isolated env files under /run/wfdj and /run/wfdj-studio"

mkdir -p /run/wfdj /run/wfdj-proxy /run/wfdj-studio /run/tailscale
chown root:wfdjsvc /run/wfdj
chmod 0750 /run/wfdj
chown wfdjsvc:studio /run/wfdj-proxy
chmod 0750 /run/wfdj-proxy
chown root:studio /run/wfdj-studio
chmod 0750 /run/wfdj-studio
chmod 0700 /run/tailscale

# 1a. Service env for wfdjsvc (0600 wfdjsvc:wfdjsvc)
cat <<EOF > /run/wfdj/svc.env
DATABASE_URL_MUSIC=${DATABASE_URL_MUSIC:-}
WFDJ_SESSION_ID=${SESSION_ID}
WFDJ_TRIAL_JOB_ID=${TRIAL_JOB_ID}
VLLM_API_KEY=${VLLM_API_KEY:-}
QWEN_BASE_URL_POD=${QWEN_BASE_URL_POD:-http://127.0.0.1:8000/v1}
DECONSTRUCT_MAX_BATCH_MIN=${DECONSTRUCT_MAX_BATCH_MIN:-45}
STUDIO_SCRATCH_MAX_GB=${STUDIO_SCRATCH_MAX_GB:-60}
STUDIO_SCRATCH_TTL_DAYS=${STUDIO_SCRATCH_TTL_DAYS:-7}
WORKER_ID=${WORKER_ID:-pod-${SESSION_ID:0:8}}
WORKER_POLL_MS=${WORKER_POLL_MS:-2000}
WORKER_LEASE_TTL_SEC=${WORKER_LEASE_TTL_SEC:-120}
LOG_LEVEL=${LOG_LEVEL:-info}
TZ=${TZ:-America/Chicago}
EOF
chown wfdjsvc:wfdjsvc /run/wfdj/svc.env
chmod 0600 /run/wfdj/svc.env

# 1b. Root-only Layer-4 billing guard env (0600 root:root)
RUNPOD_SELF_TOKEN="${RUNPOD_SECRET_TOKEN:-${RUNPOD_API_KEY:-}}"
cat <<EOF > /run/wfdj/guard.env
RUNPOD_POD_ID=${RUNPOD_POD_ID:-}
RUNPOD_API_KEY=${RUNPOD_SELF_TOKEN}
NIGHTLY_BOUNDARY_AT=${NIGHTLY_BOUNDARY_AT:-}
POD_SESSION_STARTED_AT_EPOCH=${POD_SESSION_STARTED_AT_EPOCH}
POD_GUARD_MAX_UPTIME_MIN=${POD_GUARD_MAX_UPTIME_MIN:-250}
POD_GUARD_HEARTBEAT_LOSS_MIN=${POD_GUARD_HEARTBEAT_LOSS_MIN:-15}
EOF
chown root:root /run/wfdj/guard.env
chmod 0600 /run/wfdj/guard.env

# 1c. Studio-only vLLM runtime env (isolated outside /run/wfdj so studio has zero access to /run/wfdj)
cat <<EOF > /run/wfdj-studio/vllm.env
VLLM_API_KEY=${VLLM_API_KEY:-}
QWEN_MODEL=${QWEN_MODEL:-Qwen/Qwen3.8-27B-FP8}
QWEN_MODEL_REVISION=${QWEN_MODEL_REVISION:-c3a462cc3d38cf351f3b26cbd763469eeb74ef81}
QWEN_MAX_MODEL_LEN=${QWEN_MAX_MODEL_LEN:-262144}
QWEN_GPU_MEMORY_UTILIZATION=${QWEN_GPU_MEMORY_UTILIZATION:-0.80}
QWEN_MTP_TOKENS=${QWEN_MTP_TOKENS:-3}
HF_HOME=${HF_HOME:-/workspace/hf}
VLLM_CACHE_ROOT=${VLLM_CACHE_ROOT:-/workspace/cache/vllm}
TORCHINDUCTOR_CACHE_DIR=${TORCHINDUCTOR_CACHE_DIR:-/workspace/cache/inductor}
EOF
chown studio:studio /run/wfdj-studio/vllm.env
chmod 0600 /run/wfdj-studio/vllm.env

# 1d. Root-only temp file for single-use Tailscale auth key
TS_KEY_FILE=""
if [[ -n "${TAILSCALE_AUTHKEY_STUDIO:-}" ]]; then
  TS_KEY_FILE="/run/wfdj/tailscale.authkey"
  printf '%s' "${TAILSCALE_AUTHKEY_STUDIO}" > "${TS_KEY_FILE}"
  chown root:root "${TS_KEY_FILE}"
  chmod 0600 "${TS_KEY_FILE}"
fi

# Seed initial heartbeat timestamp so wfdj-pod-guard grants startup window
install -d -o wfdjsvc -g wfdjsvc -m 0700 /run/wfdj/heartbeat
date +%s > /run/wfdj/heartbeat/last_neon_heartbeat
chown wfdjsvc:wfdjsvc /run/wfdj/heartbeat/last_neon_heartbeat
chmod 0600 /run/wfdj/heartbeat/last_neon_heartbeat

# ---------------------------------------------------------------------------
# Step 2: Scrub EVERY secret from PID 1 environment (§4.4 step 2)
# ---------------------------------------------------------------------------
log "Step 2/6: Unsetting all secrets from PID 1 environment"
unset DATABASE_URL_MUSIC DATABASE_URL DATABASE_URL_DIRECT DATABASE_URL_APP_DIRECT \
      VLLM_API_KEY TAILSCALE_AUTHKEY_STUDIO RUNPOD_API_KEY RUNPOD_SECRET_TOKEN \
      HF_TOKEN R2_ACCESS_KEY_ID R2_SECRET_ACCESS_KEY GDRIVE_POD_SA_JSON \
      GEMINI_API_KEY NEON_AI_GATEWAY_TOKEN ANTHROPIC_API_KEY OPENAI_API_KEY \
      SLACK_BOT_TOKEN SLACK_APP_TOKEN WFDJ_TOKEN_ENC_KEY RUNPOD_SELF_TOKEN

export WFDJ_SESSION_ID="${SESSION_ID}"

# ---------------------------------------------------------------------------
# Step 3: Start tailscaled (userspace-networking) + tailscale up --ssh (§4.4 step 3)
# ---------------------------------------------------------------------------
log "Step 3/6: Starting Tailscale (userspace-networking + --ssh)"
if [[ -n "${TS_KEY_FILE}" ]] && command -v tailscaled >/dev/null 2>&1; then
  tailscaled \
    --tun=userspace-networking \
    --state=/run/tailscale/tailscaled.state \
    --socket=/run/tailscale/tailscaled.sock \
    >/var/log/tailscaled.log 2>&1 &
  TAILSCALED_PID=$!

  for _ in $(seq 1 30); do
    if [[ -S /run/tailscale/tailscaled.sock ]]; then
      break
    fi
    sleep 0.5
  done

  tailscale --socket=/run/tailscale/tailscaled.sock up \
    --ssh \
    --hostname="${TAILSCALE_HOSTNAME}" \
    --authkey="file:${TS_KEY_FILE}" \
    --accept-routes=false
  rm -f "${TS_KEY_FILE}"
  log "Tailscale connected as ${TAILSCALE_HOSTNAME}; authkey file deleted"
else
  rm -f "${TS_KEY_FILE:-/dev/null}" 2>/dev/null || true
  log "Tailscale authkey not provided or tailscaled unavailable; skipping Tailscale join"
fi

# ---------------------------------------------------------------------------
# Step 4: Atomic sync of read-only image assets & directory permissions (§4.4 step 4)
# ---------------------------------------------------------------------------
log "Step 4/6: Syncing /opt/studio read-only assets into /workspace/studio"
if [[ ! -x /opt/REAPER/reaper ]]; then
  log "Installing the private, digest-pinned REAPER archive"
  reaper_archive_sha="$(bash -c 'source /opt/studio/versions.lock; printf %s "$REAPER_SHA256"')"
  bash /opt/wfdj/tools/install-private-reaper.sh /workspace/private-vendor/reaper-linux.tar.xz "$reaper_archive_sha"
  unset reaper_archive_sha
fi
if [[ -n "${WFDJ_VITAL_ARCHIVE_SHA256:-}" ]]; then
  log "Installing the private, digest-pinned Vital bundle"
  vital_module_sha="$(bash -c 'source /opt/studio/versions.lock; printf %s "$VITAL_SHA256"')"
  /opt/wfdj/venv/bin/python /opt/wfdj/tools/install_private_vital.py \
    /workspace/private-vendor/Vital.vst3.tar.gz "${WFDJ_VITAL_ARCHIVE_SHA256}" /usr/local/lib/vst3/Vital.vst3 "${vital_module_sha}"
  unset vital_module_sha
else
  log "Private Vital bundle not configured; generation qualification remains incomplete"
fi
unset WFDJ_VITAL_ARCHIVE_SHA256
mkdir -p \
  /workspace/hf \
  /workspace/cache/vllm \
  /workspace/cache/inductor \
  /workspace/licences \
  /workspace/studio/templates \
  /workspace/studio/samples \
  /workspace/studio/manuals \
  /workspace/studio/projects \
  /workspace/studio/renders \
  /workspace/studio/scratch \
  /workspace/studio/scratch/bridge/req \
  /workspace/studio/scratch/bridge/res \
  "/workspace/studio/logs/${SESSION_ID}"

# Canonical /studio symlink to network volume
if [[ ! -L /studio ]]; then
  rm -rf /studio
  ln -s /workspace/studio /studio
fi

# Atomic rsync of templates, samples, manuals only if versions.lock hash differs
LOCK_HASH="$(sha256sum /opt/studio/versions.lock | awk '{print $1}')"
SYNCED_HASH_FILE="/workspace/studio/.versions.lock.sha256"
CURRENT_HASH="$(cat "${SYNCED_HASH_FILE}" 2>/dev/null || true)"

if [[ "${LOCK_HASH}" != "${CURRENT_HASH}" ]]; then
  log "versions.lock hash changed (${CURRENT_HASH:-none} -> ${LOCK_HASH}); syncing read-only assets"
  for asset_dir in templates samples manuals; do
    if [[ -d "/opt/studio/${asset_dir}" ]]; then
      preserve_private=()
      if [[ "${asset_dir}" == "samples" ]]; then
        preserve_private=(--exclude=/presets/)
      fi
      rsync -a --delete "${preserve_private[@]}" "/opt/studio/${asset_dir}/" "/workspace/studio/${asset_dir}/"
    fi
  done
  chown -R root:reaperd /workspace/studio/templates /workspace/studio/samples /workspace/studio/manuals
  find /workspace/studio/templates /workspace/studio/samples /workspace/studio/manuals -type d -exec chmod 0755 {} +
  find /workspace/studio/templates /workspace/studio/samples /workspace/studio/manuals -type f -exec chmod 0644 {} +
  printf '%s\n' "${LOCK_HASH}" > "${SYNCED_HASH_FILE}.tmp"
  chmod 0644 "${SYNCED_HASH_FILE}.tmp"
  mv -f "${SYNCED_HASH_FILE}.tmp" "${SYNCED_HASH_FILE}"
else
  log "versions.lock hash unchanged (${LOCK_HASH}); skipping asset rsync"
fi

# REAPER license & read-only Lua/JSFX links for reaperd
if [[ -f /workspace/licences/reaper-license.rk ]]; then
  chown root:reaperd /workspace/licences/reaper-license.rk
  chmod 0440 /workspace/licences/reaper-license.rk
  ln -sf /workspace/licences/reaper-license.rk /home/reaperd/.config/REAPER/reaper-license.rk
fi

if [[ -d /opt/studio/lua ]]; then
  rsync -a --delete /opt/studio/lua/ /home/reaperd/.config/REAPER/Scripts/wfdj/
  chown -R root:reaperd /home/reaperd/.config/REAPER/Scripts/wfdj
  chmod -R a+rX,go-w /home/reaperd/.config/REAPER/Scripts/wfdj
fi

if [[ -d /opt/studio/jsfx ]]; then
  rsync -a --delete /opt/studio/jsfx/ /home/reaperd/.config/REAPER/Effects/WFDJ/
  chown -R root:reaperd /home/reaperd/.config/REAPER/Effects/WFDJ
  chmod -R a+rX,go-w /home/reaperd/.config/REAPER/Effects/WFDJ
fi

# Working dir permissions
chown -R studio:studio /workspace/cache /workspace/hf 2>/dev/null || true
chmod 0755 /workspace/studio /workspace/studio/logs "/workspace/studio/logs/${SESSION_ID}"
chown root:wfdjsvc /workspace/studio/projects /workspace/studio/scratch
chmod 0775 /workspace/studio/projects /workspace/studio/scratch
chown root:wfdj-render /workspace/studio/renders
chmod 2770 /workspace/studio/renders

# Lock /studio/scratch/bridge strictly to wfdjsvc:reaperd (0770) — studio CANNOT read it (§4.4)
chown -R wfdjsvc:reaperd /workspace/studio/scratch/bridge
chmod 0770 /workspace/studio/scratch/bridge /workspace/studio/scratch/bridge/req /workspace/studio/scratch/bridge/res

# ---------------------------------------------------------------------------
# Step 5 & 6: Launch root wfdj-pod-guard (Layer 4) and 3-UID supervisord (§4.4)
# ---------------------------------------------------------------------------
log "Step 5/6: Launching root wfdj-pod-guard (Layer-4 billing guard)"
/usr/local/sbin/wfdj-pod-guard.sh --guard-env /run/wfdj/guard.env \
  >>"/workspace/studio/logs/${SESSION_ID}/pod-guard.log" 2>&1 &
GUARD_PID=$!

# Start the billing guard first. If scope verification fails, no studio service
# starts; the guard and host watchdog remain active to terminate the idle pod.
WFDJ_VLLM_AUTOSTART=""
# The controller verifies the actual provider allocation after create. Keep
# the worker stopped while that independent gate is still closed.
if [[ $TRIAL_ID_INVALID -eq 0 ]]; then
  for ((scope_attempt=0; scope_attempt<30; scope_attempt++)); do
    if WFDJ_VLLM_AUTOSTART="$(/opt/wfdj/venv/bin/python /opt/wfdj/tools/verify_session_scope.py "$SESSION_ID" "$TRIAL_JOB_ID")" \
        && [[ $WFDJ_VLLM_AUTOSTART == true || $WFDJ_VLLM_AUTOSTART == false ]]; then
      break
    fi
    WFDJ_VLLM_AUTOSTART=""
    sleep 2
  done
fi
if [[ -z $WFDJ_VLLM_AUTOSTART ]]; then
  log "ERROR: GPU session scope could not be verified; leaving guard active"
  wait "$GUARD_PID"
  exit 1
fi
export WFDJ_VLLM_AUTOSTART

log "Step 6/6: Starting 3-UID supervisord (wfdjsvc, reaperd, studio)"
/usr/bin/supervisord -n -c /etc/supervisor/conf.d/wfdj-supervisord.conf &
SUPERVISOR_PID=$!

wait "${SUPERVISOR_PID}"
