#!/usr/bin/env bash
# Offline Linux UID/guard fixture. Requires a local python:3.11-slim image and Docker.
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
docker run -i --rm --network none -v "$root/pod:/fixture:ro" python:3.11-slim bash -se <<'SCRIPT'
set -euo pipefail
groupadd -g 10001 wfdjsvc
useradd -u 10001 -g 10001 wfdjsvc
groupadd -g 10003 studio
useradd -u 10003 -g 10003 studio
mkdir -p /run/wfdj
chown root:wfdjsvc /run/wfdj
chmod 0750 /run/wfdj
install -d -o wfdjsvc -g wfdjsvc -m 0700 /run/wfdj/heartbeat
printf secret > /run/wfdj/guard.env
chmod 0600 /run/wfdj/guard.env
su -s /bin/bash wfdjsvc -c 'python3 -c "import runpy; from pathlib import Path; runpy.run_path(\"/fixture/wfdj_pod/db.py\")[\"touch_neon_heartbeat_file\"](Path(\"/run/wfdj/heartbeat/last_neon_heartbeat\"), 12345)"'
test "$(stat -c '%u:%g:%a' /run/wfdj/heartbeat/last_neon_heartbeat)" = '10001:10001:600'
test "$(cat /run/wfdj/heartbeat/last_neon_heartbeat)" = 12345
if su -s /bin/bash studio -c 'cat /run/wfdj/heartbeat/last_neon_heartbeat' 2>/dev/null; then exit 1; fi
if su -s /bin/bash wfdjsvc -c 'cat /run/wfdj/guard.env' 2>/dev/null; then exit 1; fi
echo 'UID heartbeat write and secret isolation: PASS'
# A guard restart must use the pod session start, not host uptime or guard start.
printf 'RUNPOD_POD_ID=test\nPOD_SESSION_STARTED_AT_EPOCH=100\n' > /tmp/guard-time.env
printf '15100\n' > /tmp/fresh-hb
out=$(bash /fixture/tools/wfdj-pod-guard.sh --guard-env /tmp/guard-time.env --heartbeat-file /tmp/fresh-hb --dry-run --once --now-epoch 15100)
[[ "$out" == *'uptime_exceeded:15000s>=15000s'* ]]
echo 'Pod lifetime ceiling after guard restart: PASS'
mkdir -p /tmp/bin
cat > /tmp/bin/runpodctl <<'STUB'
#!/bin/sh
echo attempt >> /tmp/attempts
exit 1
STUB
chmod 755 /tmp/bin/runpodctl
export PATH="/tmp/bin:$PATH"
printf 'RUNPOD_POD_ID=test\n' > /tmp/guard.env
timeout 3 bash /fixture/tools/wfdj-pod-guard.sh --guard-env /tmp/guard.env --heartbeat-file /tmp/missing --poll-sec 1 || test "$?" = 124
n=$(wc -l < /tmp/attempts)
test "$n" -ge 2
echo "Failed termination command retry: PASS ($n attempts)"
cat > /tmp/bin/runpodctl <<'STUB'
#!/bin/sh
echo attempt >> /tmp/success-attempts
date +%s > /tmp/recovered-hb
exit 0
STUB
chmod 755 /tmp/bin/runpodctl
timeout 3 bash /fixture/tools/wfdj-pod-guard.sh --guard-env /tmp/guard.env --heartbeat-file /tmp/recovered-hb --poll-sec 1 || test "$?" = 124
n=$(wc -l < /tmp/success-attempts)
test "$n" -ge 2
echo "Successful CLI with recovered heartbeat still retries: PASS ($n attempts)"
SCRIPT
