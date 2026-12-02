#!/usr/bin/env bash
# /usr/local/sbin/wfdj-render-env
# Installed statically as 0755 root:root (OUTSIDE /opt/wfdj/releases) by ops/bootstrap.sh.
# Renders four least-privilege 0600 root:root env files from 1Password Environment
# `WorldFamousDJ` using a headless service account token in /root/.config/op/token.
#
# Reference: WFDJ-PRD.md v2.1 §4.3 & §18 (Amendment #2 & #7).
# Requires 1Password CLI >= 2.41 (uses `op run --environment`, NOT deprecated `op environment read`).

set -euo pipefail
umask 077

if [[ "${EUID}" -ne 0 ]]; then
  echo "ERROR: wfdj-render-env must run as root" >&2
  exit 1
fi

readonly OP_TOKEN_FILE="/root/.config/op/token"
readonly ENV_DIR="/etc/wfdj"
readonly OP_ENVIRONMENT="${WFDJ_OP_ENVIRONMENT:-WorldFamousDJ}"
readonly MIN_OP_MAJOR=2
readonly MIN_OP_MINOR=41

if ! command -v op >/dev/null 2>&1; then
  echo "ERROR: 1Password CLI (op) is not installed" >&2
  exit 1
fi

# Verify op version >= 2.41
OP_VERSION="$(op --version | tr -d '[:space:]')"
IFS='.' read -r OP_MAJ OP_MIN _ <<< "${OP_VERSION}"
if (( OP_MAJ < MIN_OP_MAJOR || (OP_MAJ == MIN_OP_MAJOR && OP_MIN < MIN_OP_MINOR) )); then
  echo "ERROR: 1Password CLI >= ${MIN_OP_MAJOR}.${MIN_OP_MINOR} required (found ${OP_VERSION})" >&2
  exit 1
fi

if [[ ! -f "${OP_TOKEN_FILE}" ]]; then
  echo "ERROR: Missing 1Password service account token at ${OP_TOKEN_FILE}" >&2
  exit 1
fi

TOKEN_PERMS="$(stat -c '%a %u:%g' "${OP_TOKEN_FILE}")"
if [[ "${TOKEN_PERMS}" != "600 0:0" ]]; then
  echo "ERROR: ${OP_TOKEN_FILE} must be 0600 root:root (found ${TOKEN_PERMS})" >&2
  exit 1
fi

OP_SERVICE_ACCOUNT_TOKEN="$(tr -d '\r\n' < "${OP_TOKEN_FILE}")"
if [[ -z "${OP_SERVICE_ACCOUNT_TOKEN}" ]]; then
  echo "ERROR: ${OP_TOKEN_FILE} is empty" >&2
  exit 1
fi
export OP_SERVICE_ACCOUNT_TOKEN

install -d -m 0750 -o root -g root "${ENV_DIR}"

TMP_DIR="$(mktemp -d "${ENV_DIR}/.render.XXXXXX")"
cleanup() {
  rm -rf "${TMP_DIR}"
}
trap cleanup EXIT

# Execute a subshell inside `op run --environment` so secrets stay in memory and are
# partitioned strictly into each service's own 0600 root:root env file.
op run --no-masking --environment "${OP_ENVIRONMENT}" -- bash -euo pipefail -c '
  TMP_DIR="$1"
  umask 077

  write_env_file() {
    local target="$1"
    shift
    local missing=()
    : > "${target}"
    chmod 0600 "${target}"
    for spec in "$@"; do
      local required=1
      local var_name="${spec}"
      if [[ "${spec}" == *"?" ]]; then
        required=0
        var_name="${spec%?}"
      fi
      local val="${!var_name:-}"
      if [[ -z "${val}" ]]; then
        if (( required == 1 )); then
          missing+=("${var_name}")
        fi
        continue
      fi
      # Quote safely for systemd EnvironmentFile
      local escaped="${val//\\/\\\\}"
      escaped="${escaped//\"/\\\"}"
      printf "%s=\"%s\"\n" "${var_name}" "${escaped}" >> "${target}"
    done
    if (( ${#missing[@]} > 0 )); then
      echo "ERROR: Missing required variables for $(basename "${target}"): ${missing[*]}" >&2
      exit 1
    fi
  }

  # 1. /etc/wfdj/bot.env (wfdj-bot — NO RunPod/R2/Gemini/Gateway secrets)
  write_env_file "${TMP_DIR}/bot.env" \
    DATABASE_URL \
    SLACK_BOT_TOKEN \
    SLACK_APP_TOKEN \
    SLACK_SIGNING_SECRET? \
    SLACK_TEAM_ID \
    SLACK_CHANNEL_INGEST \
    SLACK_CHANNEL_GRADES \
    SLACK_CHANNEL_GEN \
    SLACK_CHANNEL_STATS \
    SLACK_CHANNEL_OPS \
    SLACK_CHANNEL_BRAIN \
    SLACK_USER_BRYSON \
    SLACK_USER_GRAYSON \
    ALLOW_COLLAB_PUBLISH_APPROVE? \
    HYDRATION_MAX_BYTES? \
    NIGHTLY_STOP_LOCAL_TIME? \
    NIGHTLY_DRAIN_MINUTES? \
    BUDGET_DAILY_USD? \
    BUDGET_MONTHLY_USD? \
    BUDGET_WARN_PCT? \
    RUNPOD_IDLE_MINUTES? \
    RUNPOD_IDLE_WARN_MINUTES? \
    RUNPOD_HARD_CAP_MINUTES? \
    RUNPOD_EXTEND_MINUTES? \
    RUNPOD_EXTEND_MAX? \
    TZ? \
    LOG_LEVEL?

  # 2. /etc/wfdj/worker.env (wfdj-worker)
  write_env_file "${TMP_DIR}/worker.env" \
    DATABASE_URL \
    DATABASE_URL_APP_DIRECT \
    DATABASE_URL_MUSIC \
    SLACK_BOT_TOKEN \
    SLACK_TEAM_ID? \
    SLACK_CHANNEL_INGEST \
    SLACK_CHANNEL_GRADES \
    SLACK_CHANNEL_GEN \
    SLACK_CHANNEL_STATS \
    SLACK_CHANNEL_OPS \
    SLACK_CHANNEL_BRAIN \
    SLACK_USER_BRYSON \
    SLACK_USER_GRAYSON \
    MEDIA_STORE_DRIVER? \
    R2_ACCOUNT_ID \
    R2_BUCKET_MEDIA? \
    R2_BUCKET_PRIVATE? \
    R2_ACCESS_KEY_ID \
    R2_SECRET_ACCESS_KEY \
    GDRIVE_SHARED_DRIVE_ID? \
    GDRIVE_PRIVATE_DRIVE_ID? \
    GOOGLE_APPLICATION_CREDENTIALS? \
    BACKUP_AGE_PUBLIC_KEY \
    VIDEO_SAFE_ZONE_BOX? \
    LOCAL_MEDIA_ROOT? \
    CACHE_ROOT? \
    CACHE_SLACK_FILES_TTL_DAYS? \
    CACHE_EXPORTS_TTL_DAYS? \
    CACHE_HTTP_TTL_DAYS? \
    CACHE_VIDEO_TTL_DAYS? \
    CACHE_MAX_GB? \
    DISK_FREE_MIN_PCT? \
    HYDRATION_MAX_BYTES? \
    TAILSCALE_OAUTH_CLIENT_ID? \
    TAILSCALE_OAUTH_CLIENT_SECRET? \
    RUNPOD_API_KEY \
    RUNPOD_API_BASE? \
    RUNPOD_TEMPLATE_ID \
    RUNPOD_NETWORK_VOLUME_ID \
    RUNPOD_DATACENTER_ID \
    RUNPOD_REGISTRY_AUTH_ID? \
    RUNPOD_GPU_TYPE? \
    RUNPOD_GPU_FALLBACKS? \
    RUNPOD_FALLBACK_HOURLY_RATES_USD? \
    RUNPOD_CLOUD? \
    RUNPOD_HOURLY_RATE_USD? \
    RUNPOD_IDLE_MINUTES? \
    RUNPOD_IDLE_WARN_MINUTES? \
    RUNPOD_HARD_CAP_MINUTES? \
    RUNPOD_PROVISION_TIMEOUT_SEC? \
    RUNPOD_HEALTH_TIMEOUT_SEC? \
    RUNPOD_STOCK_RETRY_MAX? \
    RUNPOD_STOCK_BACKOFF_SEC? \
    RUNPOD_POD_PREFIX? \
    NIGHTLY_STOP_LOCAL_TIME? \
    NIGHTLY_DRAIN_MINUTES? \
    BUDGET_DAILY_USD? \
    BUDGET_MONTHLY_USD? \
    BUDGET_WARN_PCT? \
    SOUNDCLOUD_CLIENT_ID? \
    SOUNDCLOUD_CLIENT_SECRET? \
    SOUNDCLOUD_REDIRECT_URI? \
    SOUNDCLOUD_REVIEW_PLAYLIST_ID? \
    TIKTOK_CLIENT_KEY? \
    TIKTOK_CLIENT_SECRET? \
    TIKTOK_REDIRECT_URI? \
    WFDJ_TOKEN_ENC_KEY \
    WFDJ_TOKEN_ENC_KEY_PREV? \
    GEMINI_API_KEY? \
    VERTEX_PROJECT_ID? \
    VERTEX_LOCATION? \
    VERTEX_SA_JSON_B64? \
    GOOGLE_EMBEDDING_MODEL? \
    GOOGLE_EMBEDDING_DIM? \
    GEMINI_OCR_MODEL? \
    RAG_AUDIO_LEG? \
    RAG_K? \
    RAG_KEEP? \
    RAG_EF_SEARCH? \
    NEON_AI_GATEWAY_TOKEN \
    NEON_AI_GATEWAY_BASE_URL \
    NEON_AI_GATEWAY_CHAT_BASE_URL? \
    JEV_PATH? \
    JEV_MODEL? \
    JEV_ENABLED? \
    JEV_MIN_RELEVANCE? \
    JEV_ANSWERABLE_MIN? \
    JEV_RERANK_CANDIDATES? \
    JEV_GATE_ALLOW_MIN? \
    JEV_TIMEOUT_MS? \
    EXPLORE_RATE? \
    MAKE_MAX_PENDING? \
    LESSON_MODEL? \
    ANTHROPIC_API_KEY? \
    OPENAI_API_KEY? \
    SCALEDOWN_API_KEY? \
    CDM_COMPRESS_ENABLED? \
    CDM_EXTRACT_ENABLED? \
    GATEWAY_CREDIT_WARN_USD? \
    SOUND_INGEST_WARN_DAYS? \
    SOUND_BUFFER_TARGET? \
    SOUND_BUFFER_MIN? \
    STRIKE_PAUSE_COUNT? \
    STRIKE_WINDOW_DAYS? \
    WORKER_ID? \
    WORKER_POLL_MS? \
    WORKER_LEASE_TTL_SEC? \
    TZ? \
    LOG_LEVEL?

  # 3. /etc/wfdj/watchdog.env (wfdj-watchdog)
  write_env_file "${TMP_DIR}/watchdog.env" \
    DATABASE_URL \
    SLACK_BOT_TOKEN \
    SLACK_CHANNEL_OPS \
    SLACK_CHANNEL_BRAIN \
    SLACK_USER_BRYSON \
    SLACK_ALERT_WEBHOOK_URL \
    RUNPOD_API_KEY \
    RUNPOD_API_BASE? \
    RUNPOD_HOURLY_RATE_USD? \
    RUNPOD_IDLE_MINUTES? \
    RUNPOD_IDLE_WARN_MINUTES? \
    RUNPOD_HARD_CAP_MINUTES? \
    RUNPOD_EXTEND_MINUTES? \
    RUNPOD_EXTEND_MAX? \
    RUNPOD_PROVISION_TIMEOUT_SEC? \
    RUNPOD_HEALTH_TIMEOUT_SEC? \
    RUNPOD_RECONCILE_SEC? \
    RUNPOD_ORPHAN_GRACE_SEC? \
    RUNPOD_STOP_VERIFY_SEC? \
    RUNPOD_POD_PREFIX? \
    NIGHTLY_STOP_LOCAL_TIME? \
    NIGHTLY_DRAIN_MINUTES? \
    BUDGET_DAILY_USD? \
    BUDGET_MONTHLY_USD? \
    BUDGET_WARN_PCT? \
    HEALTHCHECK_PING_URL \
    SOUNDCLOUD_POLL_SECONDS? \
    GATEWAY_CREDIT_WARN_USD? \
    SOUND_INGEST_WARN_DAYS? \
    SOUND_BUFFER_TARGET? \
    SOUND_BUFFER_MIN? \
    CACHE_ROOT? \
    CACHE_MAX_GB? \
    DISK_FREE_MIN_PCT? \
    WORKER_LEASE_TTL_SEC? \
    TZ? \
    LOG_LEVEL?

  # 4. /etc/wfdj/alert.env (wfdj-alert@%n.service — webhook URL ONLY)
  write_env_file "${TMP_DIR}/alert.env" \
    SLACK_ALERT_WEBHOOK_URL
' _ "${TMP_DIR}"

# Atomically install rendered env files as 0600 root:root
for f in bot.env worker.env watchdog.env alert.env; do
  chown root:root "${TMP_DIR}/${f}"
  chmod 0600 "${TMP_DIR}/${f}"
  mv -f "${TMP_DIR}/${f}" "${ENV_DIR}/${f}"
done

# Marker file at legacy ADR path so old scripts/runbooks fail loudly (no secrets here)
cat > "${ENV_DIR}/env" <<'EOF'
# WFDJ secrets are split into per-service 0600 root:root files:
#   /etc/wfdj/bot.env
#   /etc/wfdj/worker.env
#   /etc/wfdj/watchdog.env
#   /etc/wfdj/alert.env
# Rendered exclusively by /usr/local/sbin/wfdj-render-env (WFDJ-PRD.md §4.3).
EOF
chown root:root "${ENV_DIR}/env"
chmod 0644 "${ENV_DIR}/env"

echo "wfdj-render-env: rendered bot.env, worker.env, watchdog.env, alert.env (0600 root:root)"
