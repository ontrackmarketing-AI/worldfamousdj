#!/usr/bin/env bash
# World Famous DJ (WFDJ) — Idempotent Ubuntu LTS Control-Plane Bootstrap (ttt-ci)
# Reference: WFDJ-PRD.md v2.1 §4.2, §4.3, §10.1, §10.2, §12.1 (CP1–CP4).
#
# Run as root from a checked-out repo on ttt-ci:
#   sudo bash ops/bootstrap.sh

set -euo pipefail

if [[ "${EUID}" -ne 0 ]]; then
  echo "ERROR: ops/bootstrap.sh must be run as root" >&2
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

echo "=== [1/9] Installing base packages (Ubuntu LTS) ==="
export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y --no-install-recommends \
  ca-certificates \
  curl \
  gnupg \
  lsb-release \
  git \
  jq \
  tmux \
  chrony \
  ufw \
  logrotate \
  ffmpeg \
  libass9 \
  fonts-dejavu-core \
  age

# Install postgresql-client-18 from official PGDG repo to match Neon Postgres 18 (for nightly pg_dump)
if ! command -v pg_dump >/dev/null 2>&1 || [[ "$(pg_dump --version | grep -oE '[0-9]+' | head -n1)" -lt 18 ]]; then
  install -d -m 0755 /usr/share/postgresql-common/pgdg
  curl -fsSL https://www.postgresql.org/media/keys/ACCC4CF8.asc \
    -o /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc
  echo "deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] https://apt.postgresql.org/pub/repos/apt $(lsb_release -cs)-pgdg main" \
    > /etc/apt/sources.list.d/pgdg.list
  apt-get update -y
  apt-get install -y --no-install-recommends postgresql-client-18
fi

# Verify ffmpeg includes libass support for WhisperX kinetic captions
if ! ffmpeg -hide_banner -filters 2>/dev/null | grep -qE '\bass\b'; then
  echo "WARNING: installed ffmpeg does not report the 'ass' (libass) filter!" >&2
fi

echo "=== [2/9] Installing Node 20 LTS ==="
if ! command -v node >/dev/null 2>&1 || [[ "$(node -v | cut -d. -f1)" != "v20" && "$(node -v | cut -d. -f1)" != "v22" && "$(node -v | cut -d. -f1)" != "v24" ]]; then
  install -d -m 0755 /etc/apt/keyrings
  curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key \
    | gpg --dearmor --yes -o /etc/apt/keyrings/nodesource.gpg
  echo "deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_20.x nodistro main" \
    > /etc/apt/sources.list.d/nodesource.list
  apt-get update -y
  apt-get install -y nodejs
fi

echo "=== [3/9] Installing Tailscale & 1Password CLI (>= 2.41) ==="
if ! command -v tailscale >/dev/null 2>&1; then
  curl -fsSL https://tailscale.com/install.sh | sh
fi

if ! command -v op >/dev/null 2>&1; then
  install -d -m 0755 /usr/share/keyrings
  curl -fsSL https://downloads.1password.com/linux/keys/1password.asc \
    | gpg --dearmor --yes -o /usr/share/keyrings/1password-archive-keyring.gpg
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/1password-archive-keyring.gpg] https://downloads.1password.com/linux/debian/$(dpkg --print-architecture) stable main" \
    > /etc/apt/sources.list.d/1password.list
  mkdir -p /etc/debsig/policies/AC2D62742012EA22/ /usr/share/debsig/keyrings/AC2D62742012EA22
  curl -fsSL https://downloads.1password.com/linux/debian/debsig/1password.pol \
    -o /etc/debsig/policies/AC2D62742012EA22/1password.pol
  curl -fsSL https://downloads.1password.com/linux/keys/1password.asc \
    | gpg --dearmor --yes -o /usr/share/debsig/keyrings/AC2D62742012EA22/debsig.gpg
  apt-get update -y
  apt-get install -y 1password-cli
fi

echo "=== [4/9] Creating groups and dedicated service UIDs (Amendment #7) ==="
getent group wfdj-deploy >/dev/null || groupadd --system wfdj-deploy
getent group wfdj-media  >/dev/null || groupadd --system wfdj-media

for svc_user in wfdj-bot wfdj-worker wfdj-watchdog; do
  if ! id -u "${svc_user}" >/dev/null 2>&1; then
    useradd --system --no-create-home --home-dir /nonexistent \
      --shell /usr/sbin/nologin --gid wfdj-media "${svc_user}"
  else
    usermod -g wfdj-media -s /usr/sbin/nologin "${svc_user}"
  fi
done

# Ensure bryson is in wfdj-deploy ONLY (NEVER in wfdj-media or any service group)
if id -u bryson >/dev/null 2>&1; then
  usermod -aG wfdj-deploy bryson
  gpasswd -d bryson wfdj-media 2>/dev/null || true
fi

# Ensure grayson has NO sudo and NO wfdj service groups
if id -u grayson >/dev/null 2>&1; then
  gpasswd -d grayson sudo 2>/dev/null || true
  gpasswd -d grayson wfdj-deploy 2>/dev/null || true
  gpasswd -d grayson wfdj-media 2>/dev/null || true
fi

echo "=== [5/9] Creating WFDJ directory layout ==="
install -d -m 2775 -o root -g wfdj-deploy /opt/wfdj
install -d -m 2775 -o root -g wfdj-deploy /opt/wfdj/releases
install -d -m 0750 -o root -g root /etc/wfdj
install -d -m 0700 -o root -g root /root/.config/op

install -d -m 2770 -o root -g wfdj-media /var/lib/wfdj
install -d -m 2770 -o root -g wfdj-media /var/lib/wfdj/media
install -d -m 2770 -o root -g wfdj-media /var/cache/wfdj
install -d -m 2770 -o root -g wfdj-media /var/cache/wfdj/slack-files
install -d -m 2770 -o root -g wfdj-media /var/cache/wfdj/exports
install -d -m 2770 -o root -g wfdj-media /var/cache/wfdj/http
install -d -m 2770 -o root -g wfdj-media /var/cache/wfdj/video
install -d -m 2770 -o root -g wfdj-media /var/log/wfdj
install -d -m 2775 -o root -g wfdj-deploy /var/lock/wfdj

echo "=== [6/9] Installing static /usr/local/sbin/wfdj-render-env & pinned sudoers ==="
install -m 0755 -o root -g root "${SCRIPT_DIR}/wfdj-render-env.sh" /usr/local/sbin/wfdj-render-env

SUDOERS_TMP="$(mktemp)"
cat > "${SUDOERS_TMP}" <<'EOF'
# WFDJ pinned deploy privileges for bryson (WFDJ-PRD.md §4.3 & §12.2).
# No wildcards, no shell escapes, no script execution from /opt/wfdj/releases.
Defaults:bryson !requiretty, secure_path="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
bryson ALL=(root) NOPASSWD: /usr/local/sbin/wfdj-render-env
bryson ALL=(root) NOPASSWD: /usr/bin/systemctl restart wfdj-bot wfdj-worker wfdj-watchdog
bryson ALL=(root) NOPASSWD: /usr/bin/systemctl restart wfdj-bot
bryson ALL=(root) NOPASSWD: /usr/bin/systemctl restart wfdj-worker
bryson ALL=(root) NOPASSWD: /usr/bin/systemctl restart wfdj-watchdog
bryson ALL=(root) NOPASSWD: /usr/bin/systemctl status wfdj-bot wfdj-worker wfdj-watchdog
bryson ALL=(root) NOPASSWD: /usr/bin/systemctl status wfdj-bot
bryson ALL=(root) NOPASSWD: /usr/bin/systemctl status wfdj-worker
bryson ALL=(root) NOPASSWD: /usr/bin/systemctl status wfdj-watchdog
EOF
visudo -cf "${SUDOERS_TMP}"
install -m 0440 -o root -g root "${SUDOERS_TMP}" /etc/sudoers.d/wfdj-deploy
rm -f "${SUDOERS_TMP}"

echo "=== [7/9] Installing systemd slice, service units, and user-slice limits ==="
install -m 0644 -o root -g root "${SCRIPT_DIR}/systemd/wfdj.slice" /etc/systemd/system/wfdj.slice
install -m 0644 -o root -g root "${SCRIPT_DIR}/systemd/wfdj-bot.service" /etc/systemd/system/wfdj-bot.service
install -m 0644 -o root -g root "${SCRIPT_DIR}/systemd/wfdj-worker.service" /etc/systemd/system/wfdj-worker.service
install -m 0644 -o root -g root "${SCRIPT_DIR}/systemd/wfdj-watchdog.service" /etc/systemd/system/wfdj-watchdog.service
install -m 0644 -o root -g root "${SCRIPT_DIR}/systemd/wfdj-alert@.service" /etc/systemd/system/wfdj-alert@.service

for human_user in bryson grayson; do
  if id -u "${human_user}" >/dev/null 2>&1; then
    uid="$(id -u "${human_user}")"
    dropin_dir="/etc/systemd/system/user-${uid}.slice.d"
    install -d -m 0755 -o root -g root "${dropin_dir}"
    install -m 0644 -o root -g root "${SCRIPT_DIR}/systemd/user-slice-limits.conf" "${dropin_dir}/limits.conf"
  fi
done

# Cap journald to 1 GB / 30 days (§12.1)
install -d -m 0755 /etc/systemd/journald.conf.d
cat > /etc/systemd/journald.conf.d/wfdj.conf <<'EOF'
[Journal]
SystemMaxUse=1G
MaxRetentionSec=30day
EOF
systemctl restart systemd-journald
systemctl daemon-reload
systemctl enable wfdj-bot.service wfdj-worker.service wfdj-watchdog.service

echo "=== [8/9] Configuring time sync (chrony), SSH hardening, and ufw firewall ==="
systemctl enable --now chrony

install -d -m 0755 /etc/ssh/sshd_config.d
cat > /etc/ssh/sshd_config.d/99-wfdj-hardening.conf <<'EOF'
PasswordAuthentication no
KbdInteractiveAuthentication no
ChallengeResponseAuthentication no
PermitRootLogin prohibit-password
EOF
sshd -t && systemctl reload ssh 2>/dev/null || systemctl reload sshd 2>/dev/null || true

ufw --force default deny incoming
ufw --force default allow outgoing
ufw allow in on tailscale0 comment 'Tailscale mesh only (WFDJ-PRD §4.2)'
ufw --force enable

echo "=== [9/9] Bootstrap complete ==="
echo "Next steps (as root / bryson):"
echo "  1. Place 1Password Service Account token in /root/.config/op/token (chmod 0600)."
echo "  2. Join Tailscale: tailscale up --hostname=ttt-ci --advertise-tags=tag:wfdj-control --ssh"
echo "  3. Run: sudo /usr/local/sbin/wfdj-render-env"
echo "  4. Deploy first release as bryson: ops/deploy.sh <git-tag>"
