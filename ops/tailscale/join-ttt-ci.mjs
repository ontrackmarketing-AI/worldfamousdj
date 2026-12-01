// WFDJ ops script (saved from 2026-12-01 live setup session). Run from repo root: node ops/tailscale/join-ttt-ci.mjs
// Reads secrets from the gitignored repo-root .env. Never commit .env.
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(`${process.cwd()}/package.json`);
const { config: parseDotenv } = require('dotenv');

const parsed = parseDotenv({ path: `${process.cwd()}/.env` }).parsed ?? {};
const authKey = (parsed.TAILSCALE_AUTHKEY_CONTROL ?? '').trim();
const apiKey = (parsed.TAILSCALE_API_KEY ?? '').trim();
if (!authKey || !apiKey) throw new Error('Missing TAILSCALE_AUTHKEY_CONTROL or TAILSCALE_API_KEY');

const remoteCmd = [
  'set -euo pipefail',
  'read -r TSKEY',
  'tailscale up --force-reauth --authkey="$TSKEY" --advertise-tags=tag:wfdj-control --hostname=ttt-ci --ssh --reset',
  'unset TSKEY',
  'tailscale status --json | head -c 1200',
].join('; ');

const res = spawnSync('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', 'ci-runner-public', remoteCmd], {
  input: `${authKey}\n`,
  encoding: 'utf8',
  timeout: 45000,
});

console.log('SSH exit:', res.status);
if (res.stderr) console.log('SSH stderr:', res.stderr);
if (res.stdout) console.log('SSH stdout (head):', res.stdout.slice(0, 900));
if (res.status !== 0) {
  throw new Error(`Remote tailscale up failed with exit ${res.status}`);
}

// Verify on heliumsolutions.io via Tailscale API
const devRes = await fetch('https://api.tailscale.com/api/v2/tailnet/-/devices', {
  headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
});
const devs = await devRes.json();
const wfdjNodes = (devs.devices ?? []).filter(
  (d) => d.hostname === 'ttt-ci' || (d.tags ?? []).includes('tag:wfdj-control'),
);
console.log(
  '\nVerified heliumsolutions.io WFDJ nodes:',
  JSON.stringify(
    wfdjNodes.map((d) => ({
      id: d.id,
      name: d.name,
      hostname: d.hostname,
      addresses: d.addresses,
      tags: d.tags,
      authorized: d.authorized,
      os: d.os,
    })),
    null,
    2,
  ),
);
if (wfdjNodes.length === 0) {
  throw new Error('ttt-ci did not appear in heliumsolutions.io devices!');
}
