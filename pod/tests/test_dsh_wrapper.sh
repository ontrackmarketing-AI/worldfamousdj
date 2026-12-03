#!/usr/bin/env bash
# Network-free UID and fixed-argv test; does not start the real DSH binary.
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
docker run -i --rm --network none -v "$root/pod:/fixture:ro" python:3.11-slim bash -se <<'SCRIPT'
set -euo pipefail
groupadd -g 10001 wfdjsvc; useradd -u 10001 -g 10001 wfdjsvc
groupadd -g 10002 reaperd; useradd -u 10002 -g 10002 reaperd
groupadd -g 10003 studio; useradd -u 10003 -g 10003 studio
groupadd -g 10004 wfdj-render
usermod -aG wfdj-render wfdjsvc; usermod -aG wfdj-render reaperd
mkdir -p /run/wfdj-studio /etc/wfdj/dsh-headless /tmp/renders /home/studio
cp -a /fixture/assets/dsh-headless/. /etc/wfdj/dsh-headless/
cp /fixture/assets/dsh-candidate.patch.yml /etc/wfdj/dsh-candidate.patch.yml
chown -R root:root /etc/wfdj; chmod -R a+rX,go-w /etc/wfdj
printf 'VLLM_API_KEY=fixture-key\n' > /run/wfdj-studio/vllm.env
chown studio:studio /run/wfdj-studio/vllm.env; chmod 0600 /run/wfdj-studio/vllm.env
chown root:wfdj-render /tmp/renders; chmod 2770 /tmp/renders
su -s /bin/bash wfdjsvc -c 'printf artifact > /tmp/renders/artifact'
su -s /bin/bash reaperd -c 'test "$(cat /tmp/renders/artifact)" = artifact'
if su -s /bin/bash studio -c 'cat /tmp/renders/artifact' 2>/dev/null; then exit 1; fi
cp /fixture/tools/wfdj-dsh /usr/local/bin/wfdj-dsh
chmod 0755 /usr/local/bin/wfdj-dsh
cat > /usr/bin/dsh <<'FAKE'
#!/bin/bash
set -euo pipefail
[[ "$*" == 'headless --patch /etc/wfdj/dsh-candidate.patch.yml --json -' ]]
[[ "$PWD" == "$DSH_HOME" && "$DSH_HOME" == /tmp/wfdj-dsh.* ]]
[[ "$(readlink "$DSH_HOME/profiles/headless/package.json")" == /etc/wfdj/dsh-headless/package.json ]]
[[ "$(readlink "$DSH_HOME/profiles/headless/cordis.patch.yml")" == /etc/wfdj/dsh-headless/cordis.patch.yml ]]
[[ -w "$DSH_HOME/profiles/headless/cordis.yml" ]]
[[ "$VLLM_API_KEY" == fixture-key ]]
read -r prompt
[[ "$prompt" == 'fixture prompt' ]]
printf 'fixed wrapper argv, workspace, prompt and secret environment: PASS\n'
FAKE
chmod 0755 /usr/bin/dsh
if printf 'fixture prompt\n' | su -s /bin/bash studio -c /usr/local/bin/wfdj-dsh >/dev/null 2>&1; then
  echo 'unverified profile unexpectedly started' >&2; exit 1
fi
touch /etc/wfdj/dsh-profile-verified
chmod 0444 /etc/wfdj/dsh-profile-verified
printf 'fixture prompt\n' | su -s /bin/bash studio -c /usr/local/bin/wfdj-dsh
if su -s /bin/bash studio -c '/usr/local/bin/wfdj-dsh extra' >/dev/null 2>&1; then exit 1; fi
if compgen -G '/tmp/wfdj-dsh.*' > /dev/null; then echo 'session directory leaked' >&2; exit 1; fi
echo 'render group isolation and zero-argument rejection: PASS'
SCRIPT
