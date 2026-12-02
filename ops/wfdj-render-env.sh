#!/usr/bin/env bash
# /usr/local/sbin/wfdj-render-env
# Installed statically as 0755 root:root (OUTSIDE /opt/wfdj/releases) by ops/bootstrap.sh.
# Renders four least-privilege 0600 root:root env files from 1Password (either vault
# `worldfamousdj` [default] or 1Password Environment `WorldFamousDJ`) using a headless
# read-only service account token in /root/.config/op/token.
#
# Usage:
#   sudo /usr/local/sbin/wfdj-render-env          # render /etc/wfdj/{bot,worker,watchdog,alert}.env
#   sudo /usr/local/sbin/wfdj-render-env --check  # dry-run: report SET vs MISSING variable names only
#
# Reference: WFDJ-PRD.md v2.1 §4.3 & §18 (Amendment #2 & #7).
# Requires 1Password CLI >= 2.41 when using WFDJ_OP_SOURCE=environment.

set -euo pipefail
umask 077

if [[ "${EUID}" -ne 0 ]]; then
  echo "ERROR: wfdj-render-env must run as root" >&2
  exit 1
fi

CHECK_ONLY=0
if [[ "${1:-}" == "--check" ]]; then
  CHECK_ONLY=1
fi

readonly OP_TOKEN_FILE="/root/.config/op/token"
readonly ENV_DIR="/etc/wfdj"
readonly OP_SOURCE="${WFDJ_OP_SOURCE:-vault}"
readonly OP_VAULT="${WFDJ_OP_VAULT:-worldfamousdj}"
readonly OP_ENVIRONMENT="${WFDJ_OP_ENVIRONMENT:-WorldFamousDJ}"
readonly MIN_OP_MAJOR=2
readonly MIN_OP_MINOR=41

if ! command -v op >/dev/null 2>&1; then
  echo "ERROR: 1Password CLI (op) is not installed" >&2
  exit 1
fi

# Verify op version >= 2.41 when using 1Password Environments
if [[ "${OP_SOURCE}" == "environment" ]]; then
  OP_VERSION="$(op --version | tr -d '[:space:]')"
  IFS='.' read -r OP_MAJ OP_MIN _ <<< "${OP_VERSION}"
  if (( OP_MAJ < MIN_OP_MAJOR || (OP_MAJ == MIN_OP_MAJOR && OP_MIN < MIN_OP_MINOR) )); then
    echo "ERROR: 1Password CLI >= ${MIN_OP_MAJOR}.${MIN_OP_MINOR} required (found ${OP_VERSION})" >&2
    exit 1
  fi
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

RENDER_BODY='
  TMP_DIR="$1"
  CHECK_ONLY="$2"
  umask 077

  ANY_MISSING=0

  write_env_file() {
    local target="$1"
    shift
    local missing=()
    local present_count=0
    local total_req=0
    : > "${target}"
    chmod 0600 "${target}"
    for spec in "$@"; do
      local required=1
      local var_name="${spec}"
      if [[ "${spec}" == *"?" ]]; then
        required=0
        var_name="${spec%?}"
      else
        total_req=$((total_req + 1))
      fi
      local val="${!var_name:-}"
      if [[ -z "${val}" ]]; then
        if (( required == 1 )); then
          missing+=("${var_name}")
        fi
        continue
      fi
      present_count=$((present_count + 1))
      if (( CHECK_ONLY == 0 )); then
        # Quote safely for systemd EnvironmentFile
        local escaped="${val//\\/\\\\}"
        escaped="${escaped//\"/\\\"}"
        printf "%s=\"%s\"\n" "${var_name}" "${escaped}" >> "${target}"
      fi
    done
    if (( CHECK_ONLY == 1 )); then
      echo "$(basename "${target}"): ${present_count} vars set, ${#missing[@]}/${total_req} required missing"
      if (( ${#missing[@]} > 0 )); then
        echo "  MISSING: ${missing[*]}"
        ANY_MISSING=1
      fi
      return 0
    fi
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
    RUNPOD_TEMPLATE_ID? \
    RUNPOD_NETWORK_VOLUME_ID? \
    RUNPOD_DATACENTER_ID? \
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

  if (( CHECK_ONLY == 1 )); then
    exit "${ANY_MISSING}"
  fi
'

# Execute the render body with secrets injected strictly in memory (never written to
# intermediate files or command-line args).
if [[ "${OP_SOURCE}" == "environment" ]]; then
  op run --no-masking --environment "${OP_ENVIRONMENT}" -- \
    bash -euo pipefail -c "${RENDER_BODY}" _ "${TMP_DIR}" "${CHECK_ONLY}"
elif [[ "${OP_SOURCE}" == "vault" ]]; then
  if ! command -v python3 >/dev/null 2>&1; then
    echo "ERROR: python3 is required when WFDJ_OP_SOURCE=vault" >&2
    exit 1
  fi
  RENDER_BODY_ENV="${RENDER_BODY}" python3 - "${OP_VAULT}" "${TMP_DIR}" "${CHECK_ONLY}" <<'PYEOF'
import json
import os
import re
import subprocess
import sys

vault, tmp_dir, check_only = sys.argv[1], sys.argv[2], sys.argv[3]
render_body = os.environ["RENDER_BODY_ENV"]

items_raw = subprocess.check_output(
    ["op", "item", "list", "--vault", vault, "--format", "json"],
    text=True,
)
items = json.loads(items_raw)

# Normalized label aliases for legacy/human-named 1Password fields (e.g. wfdj-control-r2)
LABEL_ALIASES = {
    "r2 account id": "R2_ACCOUNT_ID",
    "access key id": "R2_ACCESS_KEY_ID",
    "secret access key": "R2_SECRET_ACCESS_KEY",
}
ENV_VAR_RE = re.compile(r"^[A-Z][A-Z0-9_]+$")

child_env = {
    "PATH": os.environ.get("PATH", "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"),
    "HOME": os.environ.get("HOME", "/root"),
    "LANG": os.environ.get("LANG", "C.UTF-8"),
}

for item in items:
    item_id = item.get("id")
    if not item_id:
        continue
    detail_raw = subprocess.check_output(
        ["op", "item", "get", item_id, "--vault", vault, "--format", "json"],
        text=True,
    )
    detail = json.loads(detail_raw)
    item_title_norm = re.sub(r"\s+", " ", str(detail.get("title") or "")).strip().lower()
    is_tailscale_oauth = ("tailscale" in item_title_norm and "oauth" in item_title_norm)
    for field in detail.get("fields", []):
        val = field.get("value")
        if val is None or val == "":
            continue
        label = str(field.get("label") or "").strip()
        fid = str(field.get("id") or "").strip()
        norm_label = re.sub(r"\s+", " ", label).lower()
        target_var = None
        if ENV_VAR_RE.match(label):
            target_var = label
        elif ENV_VAR_RE.match(fid):
            target_var = fid
        elif norm_label in LABEL_ALIASES:
            target_var = LABEL_ALIASES[norm_label]
        elif is_tailscale_oauth and norm_label == "username":
            target_var = "TAILSCALE_OAUTH_CLIENT_ID"
        elif is_tailscale_oauth and norm_label == "password":
            target_var = "TAILSCALE_OAUTH_CLIENT_SECRET"
        if target_var:
            child_env[target_var] = str(val)

proc = subprocess.run(
    ["bash", "-euo", "pipefail", "-c", render_body, "_", tmp_dir, check_only],
    env=child_env,
)
sys.exit(proc.returncode)
PYEOF
else
  echo "ERROR: Unsupported WFDJ_OP_SOURCE=${OP_SOURCE} (expected vault or environment)" >&2
  exit 1
fi

if (( CHECK_ONLY == 1 )); then
  exit 0
fi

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
