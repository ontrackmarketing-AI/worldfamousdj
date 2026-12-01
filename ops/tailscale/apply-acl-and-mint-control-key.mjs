// WFDJ ops script (saved from 2026-12-01 live setup session). Run from repo root: node ops/tailscale/apply-acl-and-mint-control-key.mjs
// Reads secrets from the gitignored repo-root .env. Never commit .env.
import fs from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(`${process.cwd()}/package.json`);
const { config: parseDotenv } = require('dotenv');

const envPath = `${process.cwd()}/.env`;
const parsed = parseDotenv({ path: envPath }).parsed ?? {};
const apiKey = (parsed.TAILSCALE_API_KEY ?? '').trim();
if (!apiKey) throw new Error('TAILSCALE_API_KEY missing');

// Fetch current ETag
const cur = await fetch('https://api.tailscale.com/api/v2/tailnet/-/acl', {
  headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/hujson' },
});
if (!cur.ok) throw new Error(`GET /acl failed: ${cur.status}`);
const etag = cur.headers.get('etag');

const policy = `// World Famous DJ (WFDJ) + Helium Solutions — Tailscale Policy
// Managed from WFDJ-PRD.md v2.1 §4.2 (merged safely with existing heliumsolutions.io devices).
{
	"groups": {
		"group:wfdj-owners": ["bryson@heliumsolutions.io"],
		"group:wfdj-crew":   ["grayson@heliumsolutions.io"],
	},

	"tagOwners": {
		"tag:wfdj-control": ["group:wfdj-owners"],
		"tag:wfdj-studio":  ["group:wfdj-owners"],
		"tag:swre-prod":    ["autogroup:admin"],
	},

	"grants": [
		// Preserve existing heliumsolutions.io member self-access & legacy shared hosts
		{
			"src": ["autogroup:member"],
			"dst": ["autogroup:self"],
			"ip":  ["*"],
		},
		{
			"src": ["autogroup:member"],
			"dst": ["100.67.177.38"],
			"ip":  ["*"],
		},
		{
			"src": ["autogroup:member"],
			"dst": ["tag:swre-prod"],
			"ip":  ["*"],
		},

		// WFDJ strict least-privilege grants (ZERO :8000 grant; crew cannot reach studio; control cannot reach studio)
		{
			"src": ["group:wfdj-owners", "group:wfdj-crew"],
			"dst": ["tag:wfdj-control"],
			"ip":  ["tcp:22"],
		},
		{
			"src": ["group:wfdj-owners"],
			"dst": ["tag:wfdj-studio"],
			"ip":  ["tcp:22"],
		},
	],

	"ssh": [
		// Preserve existing self-SSH and swrs-prod SSH
		{
			"action": "check",
			"src":    ["autogroup:member"],
			"dst":    ["autogroup:self"],
			"users":  ["autogroup:nonroot", "root"],
		},
		{
			"action": "accept",
			"src":    ["autogroup:member"],
			"dst":    ["tag:swre-prod"],
			"users":  ["autogroup:nonroot"],
		},

		// WFDJ SSH rules (TS8 check mode for owners; crew restricted to Linux user 'grayson' only)
		{
			"action":      "check",
			"src":         ["group:wfdj-owners"],
			"dst":         ["tag:wfdj-control"],
			"users":       ["bryson", "root"],
			"checkPeriod": "12h",
		},
		{
			"action": "accept",
			"src":    ["group:wfdj-crew"],
			"dst":    ["tag:wfdj-control"],
			"users":  ["grayson"],
		},
		{
			"action":      "check",
			"src":         ["group:wfdj-owners"],
			"dst":         ["tag:wfdj-studio"],
			"users":       ["studio", "root"],
			"checkPeriod": "12h",
		},
	],

	"nodeAttrs": [
		{
			"target": ["autogroup:member"],
			"attr":   ["funnel"],
		},
	],

	// Automated Tailscale policy assertions (enforced on every ACL save)
	"tests": [
		{
			"src":    "bryson@heliumsolutions.io",
			"accept": ["tag:wfdj-control:22", "tag:wfdj-studio:22"],
			"deny":   ["tag:wfdj-studio:8000", "tag:wfdj-control:8000"],
		},
		{
			"src":    "grayson@heliumsolutions.io",
			"accept": ["tag:wfdj-control:22"],
			"deny":   ["tag:wfdj-studio:22", "tag:wfdj-studio:8000", "tag:wfdj-control:8000"],
		},
		{
			"src":  "tag:wfdj-control",
			"deny": ["tag:wfdj-studio:22", "tag:wfdj-studio:8000"],
		},
	],
}
`;

// 1. Validate first
const valRes = await fetch('https://api.tailscale.com/api/v2/tailnet/-/acl/validate', {
  method: 'POST',
  headers: {
    Authorization: `Bearer ${apiKey}`,
    'Content-Type': 'application/hujson',
    Accept: 'application/json',
  },
  body: policy,
});
const valBody = await valRes.text();
console.log('POST /acl/validate:', valRes.status, valBody);
if (!valRes.ok) throw new Error(`ACL validation failed: ${valBody}`);

// 2. Apply with If-Match
const saveRes = await fetch('https://api.tailscale.com/api/v2/tailnet/-/acl', {
  method: 'POST',
  headers: {
    Authorization: `Bearer ${apiKey}`,
    'Content-Type': 'application/hujson',
    Accept: 'application/json',
    ...(etag ? { 'If-Match': etag } : {}),
  },
  body: policy,
});
const saveBody = await saveRes.text();
console.log('POST /acl status:', saveRes.status);
if (!saveRes.ok) throw new Error(`ACL save failed (${saveRes.status}): ${saveBody}`);
console.log('ACL applied cleanly on heliumsolutions.io (all built-in policy tests passed!).');

// 3. Mint a single-use, pre-approved tag:wfdj-control auth key (expiry 3600s)
const keyRes = await fetch('https://api.tailscale.com/api/v2/tailnet/-/keys', {
  method: 'POST',
  headers: {
    Authorization: `Bearer ${apiKey}`,
    'Content-Type': 'application/json',
    Accept: 'application/json',
  },
  body: JSON.stringify({
    capabilities: {
      devices: {
        create: {
          reusable: false,
          ephemeral: false,
          preauthorized: true,
          tags: ['tag:wfdj-control'],
        },
      },
    },
    expirySeconds: 3600,
    description: 'wfdj-ttt-ci-control-join',
  }),
});
const keyJson = await keyRes.json();
if (!keyRes.ok || !keyJson.key) {
  throw new Error(`Mint auth key failed (${keyRes.status}): ${JSON.stringify(keyJson)}`);
}
console.log('Minted single-use preauthorized tag:wfdj-control auth key id:', keyJson.id);

// Store auth key in .env (redacted from stdout)
const existingLines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
let replaced = false;
const nextLines = existingLines.map((l) => {
  if (/^TAILSCALE_AUTHKEY_CONTROL=/.test(l)) {
    replaced = true;
    return `TAILSCALE_AUTHKEY_CONTROL=${keyJson.key}`;
  }
  return l;
});
if (!replaced) nextLines.push(`TAILSCALE_AUTHKEY_CONTROL=${keyJson.key}`);
fs.writeFileSync(envPath, nextLines.join('\n').replace(/\n*$/, '\n'), 'utf8');
console.log('Saved TAILSCALE_AUTHKEY_CONTROL to .env (redacted).');
