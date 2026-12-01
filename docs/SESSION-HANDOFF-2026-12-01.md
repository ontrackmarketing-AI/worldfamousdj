# Session Handoff — 2026-12-01 (Live Infra + New-Computer Setup)

Everything in this repo is committed to `github.com/ontrackmarketing-AI/worldfamousdj` (`main`).
**Secrets are NOT in git** (by design). Move them via 1Password `WorldFamousDJ` before working on another machine.

---

## 1. What was done this session

| Area | Status | Where |
| --- | --- | --- |
| PRD v2.1 gap audit + upgrades (R2, bass-music depth, 3-UID pod, separate service UIDs, lane-bounded worker, MVP CI) | Done | [`WFDJ-PRD.md`](../WFDJ-PRD.md), [`docs/prd-audit/10-gap-analysis-v2.1.md`](prd-audit/10-gap-analysis-v2.1.md), [`docs/prd-audit/09-open-questions.md`](prd-audit/09-open-questions.md) |
| 8-wave implementation plan | Done | [`docs/impl-plan.md`](impl-plan.md) |
| Waves 0–8 code (built by parallel agents, then cross-wave integration review) | Done, offline-verified | `src/`, `pod/`, `migrations/`, `contracts/`, `ops/`, `tests/`, `docs/agent-manual/` |
| Neon production DB | **Live** — migrated `0001`–`0018`, roles created, live acceptance tests passed | §2 below |
| Tailscale `heliumsolutions.io` ACL | **Live** — WFDJ grants/SSH merged with existing Helium rules | §3 below |
| `ttt-ci` joined `heliumsolutions.io` as `tag:wfdj-control` | **Live** | §3 below |
| Cloudflare R2, Slack app, RunPod, 1Password service account, `ttt-ci` bootstrap/deploy | **Not started** | Next steps §5 |

### Offline verification at time of commit
- `npm run typecheck` / `npm run build`: pass
- `npm test`: 130/130 (31 suites)
- `python -m unittest discover -s pod/tests -v`: 39/39 (incl. 41/41 TS↔Py theory parity, F-016 security)
- `python pod/tests/golden.py --mock-bridge`: 8/8 (GP1–GP6, Workflow B, C)

---

## 2. Neon (live)

| Field | Value |
| --- | --- |
| Org | `org-gentle-block-31136072` (bryson@heliumsolutions.io) |
| Project | `worldfamousdj` — `blue-math-52865342` |
| Region | `aws-us-east-2` (Ohio) |
| Branch | `production` (`br-restless-bonus-beane3bg`) |
| Postgres | **18.7**, `pgvector` 0.8.7, `pgcrypto` 1.4, `pg_trgm` 1.6 |
| Compute | min 0.25 CU / max 2 CU |
| Schema | 71 tables, `schema_migrations` = 18 rows, 4 bass-music `genre_cards`, 20 `rules` |
| Roles | `neondb_owner` (owner/migrations), `wfdj_app`, `wfdj_music`, `wfdj_readonly` (all NOINHERIT, NOCREATEDB, NOCREATEROLE, NOBYPASSRLS) |

**Live acceptance tests passed** on an ephemeral branch forked from `production` (then deleted): AC7, AC11, AC12, AC13, AC14, B1, B8, A-16 (`hnsw.iterative_scan` + 200-job concurrent `SKIP LOCKED` over the pooler, 0 double claims). Script: [`ops/neon/verify-live.mjs`](../ops/neon/verify-live.mjs).

**Still on Neon Free tier.** Before `ttt-ci` goes live: upgrade to **Launch**, raise history retention 6 h → **7 days**, confirm scale-to-zero **off**.

`ops/bootstrap.sh` now pins **`postgresql-client-18`** (PGDG) so nightly `pg_dump` matches the server.

> Do **not** re-run [`ops/neon/bootstrap-roles.mjs`](../ops/neon/bootstrap-roles.mjs) casually — it rotates the live role passwords.

---

## 3. Tailscale (live)

| Field | Value |
| --- | --- |
| Tailnet | `heliumsolutions.io` (`tail96c7b7.ts.net`) |
| Users | `bryson@heliumsolutions.io` (owner), `grayson@heliumsolutions.io` (network-admin) |
| `ttt-ci` | `ttt-ci.tail96c7b7.ts.net` — **`100.97.192.61`**, tag `tag:wfdj-control`, Tailscale SSH enabled, authorized |
| Plan note | Free/Personal plan: custom `checkPeriod` other than 12h is not allowed, so studio SSH check is **12h** (PRD said 8h) |

- Applied policy (WFDJ rules merged with existing Helium devices: self-access, `ai-harness-pilot`, `tag:swre-prod`, funnel attr) is the inline policy in [`ops/tailscale/apply-acl-and-mint-control-key.mjs`](../ops/tailscale/apply-acl-and-mint-control-key.mjs). Built-in ACL `tests` enforce: no `:8000` anywhere, Grayson cannot reach `tag:wfdj-studio`, control cannot reach studio.
- Pre-change ACL backup: [`ops/tailscale/backups/heliumsolutions-acl-before-wfdj-2026-12-01.hujson`](../ops/tailscale/backups/heliumsolutions-acl-before-wfdj-2026-12-01.hujson).
- WFDJ-only reference policy: [`ops/tailscale-policy.hujson`](../ops/tailscale-policy.hujson).

**Important side effects**
- `ttt-ci` **left the `swrecovery.com` tailnet**. Its old address `100.106.212.33` is dead. The old SSH aliases `ci-runner` / `ci-fast` in `~/.ssh/config` point at the old tailnet IP.
- Remove the stale `ttt-ci` device from the **swrecovery.com** admin console.
- Public SSH fallback still works: `root@217.21.78.59` (alias `ci-runner-public`) — keep until Tailscale SSH to `ttt-ci` is verified from your devices, then lock down per PRD §4.2 (`ufw` tailscale0-only).

**Not yet verified (pending):** Tailscale SSH from Bryson's / Grayson's devices to `ttt-ci` (TS1–TS8). Your devices must be logged into the **heliumsolutions.io** profile (`tailscale switch bryson@heliumsolutions.io`).

---

## 4. Setting up your other computer

1. **Clone:** `git clone https://github.com/ontrackmarketing-AI/worldfamousdj.git && cd worldfamousdj`
2. **Toolchain:** Node 20+ (tested on 24), Python 3.11+ (tested 3.14), `npm install`, optional `pip install -e pod` (+ `numpy scipy httpx` for full audio QA).
3. **Secrets → `.env` (gitignored)** — copy from 1Password `WorldFamousDJ` (save them there from the original machine first if you haven't):
   - `DATABASE_URL` (wfdj_app, pooled), `DATABASE_URL_APP_DIRECT` (wfdj_app, direct), `DATABASE_URL_DIRECT` (neondb_owner, direct), `DATABASE_URL_MUSIC` (wfdj_music, pooled), `DATABASE_URL_READONLY` (wfdj_readonly, pooled)
   - Everything else: start from [`.env.example`](../.env.example).
   - Do **not** carry over `TAILSCALE_API_KEY` / `TAILSCALE_AUTHKEY_CONTROL` — the API key was short-lived and the auth key was single-use (already consumed). Revoke the API key in the Tailscale admin console if it hasn't expired.
4. **Neon CLI (optional):** `npm i -g neon@latest`, then authenticate with an API key (browser OAuth hit a CSRF cookie error on the first machine):
   `'napi_...' | neon profile create DEFAULT --api-key -` → `neon link --org-id org-gentle-block-31136072 --project-id blue-math-52865342 --branch production`
5. **Tailscale:** log the new machine into `heliumsolutions.io`, then `ssh bryson@ttt-ci` (Tailscale SSH, check mode).
6. **Sanity check:** `npm run typecheck && npm test && npm run db:migrate -- --status` (should show 18 applied, 0 pending).

---

## 5. Next steps (in order)

1. Verify Tailscale SSH (Bryson → `bryson@ttt-ci`, Grayson → `grayson@ttt-ci` only) and remove stale swrecovery `ttt-ci` device.
2. Create a Tailscale **OAuth client** (`auth_keys` write, tag `tag:wfdj-studio`) for RunPod pod keys → `TAILSCALE_OAUTH_CLIENT_ID/_SECRET`.
3. **Cloudflare R2:** buckets `wfdj-media` + `wfdj-private` (private, ENAM/Automatic), scoped token `wfdj-control-r2` → `R2_*` vars.
4. **Slack app** (Socket Mode, 6 channels + `#wfdj-alerts`), **1Password service account**, **Gemini API key**, healthchecks.io.
5. Upgrade Neon to **Launch** (7-day history).
6. On `ttt-ci`: `sudo bash ops/bootstrap.sh` → `ops/deploy.sh` (MVP-Alpha, Waves 2–3).
7. Wave 0.5 live spikes: `SP-TIKTOK` (submit 5 hand-made sound edits on DistroKid, TikTok/IG-only), `SP-R2`, `SP-RUNPOD`, `SP-JEV` (Cloudflare Workers AI is a viable Jev provider), `SP-QWEN`, `SP-REAPER`.

### Decisions made this session (beyond the PRD)
- Keep **Neon** for Postgres; **do not** use Neon AI Gateway / Neon MCP / Neon Functions / Neon object storage. Use **Cloudflare** for R2 and (likely) AI Gateway / Workers AI for Jev.
- A Cloudflare Worker is **not** used as a DB proxy; it may be used later for public OAuth callbacks (`T6`) and an external RunPod kill-switch.
