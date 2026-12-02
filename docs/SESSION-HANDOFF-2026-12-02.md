# World Famous DJ (WFDJ) — Session Handoff & Resume State (2026-12-02)

**Repo:** `https://github.com/ontrackmarketing-AI/worldfamousdj` (`main`)
**Live Control Plane:** `ttt-ci` (`100.97.192.61` on `heliumsolutions.io` Tailscale, `ufw` Tailscale-only, Tailscale SSH check mode `12h`)
**1Password Vault:** `worldfamousdj` (read-only SA `wfdj-ttt-ci` installed at `/root/.config/op/token` `0600 root:root` on `ttt-ci`)

---

## 1. Current Milestone Status (Verified Live)

| Wave | Status | Ground-Truth State |
| --- | --- | --- |
| **Wave 0 — Repo & MVP CI** | **DONE** | GitHub Actions CI **4/4 GREEN** (`Node 20` 133/133, `Postgres 16 + pgvector` 0001–0018 & RLS, `Python 3.12` 39/39 + `ruff` 0 errors, `Security F-016`). |
| **Wave 1 — Neon DB** | **95% DONE** | Project `worldfamousdj` (`blue-math-52865342`, `aws-us-east-2`), Postgres 18.7 + `pgvector 0.8.7`, all 18 migrations applied, 3 least-privilege roles live. Still on **Neon Free** (good for ~16 days of 24/7 polling; upgrade to Launch for 7-day PITR before ~Dec 16). |
| **Wave 2 — Control Plane** | **LIVE** | Release `0564a06` deployed to `/opt/wfdj/app`. All 3 services (`wfdj-bot`, `wfdj-worker`, `wfdj-watchdog`) **`active`** with fresh heartbeats in Neon. `/ops health` verified live in `#wfdj-ops`. Healthchecks.io `wfdj-watchdog` (`2 min` / `5 min`, Email + `#wfdj-alerts`) live. First `age`-encrypted DB backup landed at `r2://wfdj-private/backups/2026-12-02/wfdj-2026-12-02.dump.age`. |
| **Wave 3 — MVP-Alpha** | **LIVE** | Scoped `GEMINI_API_KEY` (`wfdj-worker-gemini` on GCP `worldfamousdj`, restricted to `generativelanguage.googleapis.com`) live — **14/14** `embed_entity` jobs succeeded (**63/63** 1536-dim vectors in Neon `pgvector`). Live Slack smoke verified: `/review add` → `#wfdj-grades` 10-field rubric `Accept` → `library_assets` (`commercial_track='research_only'`, `gpu_sessions=0`) → `Get lossless upload link` (delegated from R2-free `wfdj-bot` to `wfdj-worker`) → 44.1 kHz WAV uploaded to R2 presigned URL → `Uploaded to R2` → `hydrate_track` stored `r2://wfdj-media/media/masters/003505db-8c41-47c2-96fb-268da60fd646/52c1d96518aa.wav` + queued pending `deconstruct_track` (`gpu_sessions=0`). |
| **Knowledge Base & Whitepapers** | **IN PROGRESS** | Built 50 structured Deep Research prompts: **32 Music & Audio KB prompts** (`docs/knowledge-base/MASTER-TAXONOMY-AND-PROMPTS.md`) + **18 System/Software/Plugin Whitepaper prompts** (`docs/whitepapers/SYSTEM-WHITEPAPERS-PROMPTS.md`) + **≤ 5-page non-genre-specific review brief** for Bryson's music-degree friend (`docs/knowledge-base/MUSIC-THEORY-AND-SOUND-REVIEW-BRIEF.md`). |
| **Wave 4 — RunPod GPU Lifecycle** | **NEXT** | Code & tests built and green in CI. RunPod API key saved in 1Password `wfdj-runpod`, Tailscale OAuth client mapped automatically in `wfdj-render-env.sh`. Needs: `$60` prepaid credit (auto-reload OFF), RTX PRO 6000 Network Volume + Datacenter ID, Pod Template ID, then live billing-safety proofs. |

---

## 2. 1Password `worldfamousdj` Vault Inventory (All Wired to `ttt-ci`)

- `wfdj-control-r2` — Cloudflare R2 (`wfdj-media`, `wfdj-private`, account `849254894e5c53c48954fad026411453`)
- `wfdj-neon` — 5 Neon Postgres URLs (`DATABASE_URL`, `DATABASE_URL_APP_DIRECT`, `DATABASE_URL_DIRECT`, `DATABASE_URL_MUSIC`, `DATABASE_URL_READONLY`)
- `wfdj-crypto` — `WFDJ_TOKEN_ENC_KEY`, `BACKUP_AGE_PUBLIC_KEY` (`age1993l6p7xmpxuhrhl2hfdl7gpjsnmg4cxpku2uhwcfd9m4th0psxsklw6g9`), `BACKUP_AGE_SECRET_KEY` (1Password only)
- `wfdj-gateway` — Neon AI Gateway token (`nak_live_25abb142...`) + base URLs *(note: `SP-JEV` caught that `gateway.neon.tech` did not resolve — verify exact Neon AI Gateway URL before Wave 6)*
- `wfdj-slack` — Full Slack Socket Mode bot creds (`T0BG31149SS`, all 6 `#wfdj-*` private channel IDs, Bryson `U0BFPKT9U2K`, Grayson `U0BG6UA4Z09`, webhook)
- `wfdj-ops` — `HEALTHCHECK_PING_URL` (`wfdj-watchdog`)
- `wfdj-runpod` — `RUNPOD_API_KEY` (balance currently `$0`; template/volume/datacenter IDs pending Wave 4)
- `wfdj-vertex` — Scoped `GEMINI_API_KEY` (`wfdj-worker-gemini` on GCP `worldfamousdj`)
- `Tailscale oAuth Cleint` — Auto-mapped to `TAILSCALE_OAUTH_CLIENT_ID` & `TAILSCALE_OAUTH_CLIENT_SECRET`

---

## 3. Exact Next Actions on Resume

1. **Deep Research Execution (Gemini Deep Research + ChatGPT Deep Research):**
   - Open `https://gemini.google.com/` and `https://chatgpt.com/` in the Antigravity browser pane and sign in to both.
   - Start with `KB-01` (from `docs/knowledge-base/MASTER-TAXONOMY-AND-PROMPTS.md`) in **both** Gemini Deep Research and ChatGPT Deep Research, then batch through `KB-01..KB-32` and `WP-01..WP-18`.
   - Extend `src/rag/sync-playbooks.ts` to scan `docs/knowledge-base/*.md` and `docs/whitepapers/*.md` (skipping `*-PROMPTS.md` and `*-REVIEW-BRIEF.md`), save completed outputs there, and run `npm run sync:playbooks` on `ttt-ci` to embed into Neon `pgvector`.
2. **Music-Degree Friend Review:**
   - Share `docs/knowledge-base/MUSIC-THEORY-AND-SOUND-REVIEW-BRIEF.md` (optionally export to PDF) and fold her feedback into the `KB-01..KB-22` prompts.
3. **Wave 4 (RunPod):**
   - Top up `$60` prepaid (auto-reload OFF), create RTX PRO 6000 Network Volume + Pod Template, save `RUNPOD_TEMPLATE_ID`, `RUNPOD_NETWORK_VOLUME_ID`, `RUNPOD_DATACENTER_ID` to `wfdj-runpod`, re-render `/etc/wfdj/*.env`, and run Wave 4 live billing-safety proofs.
4. **Minor Hygiene (2 min anytime):**
   - Delete `C:\Users\Owner\Downloads\slack bot worldfamous.txt` (all tokens are safely in 1Password).
   - Downgrade Grayson to `member` in Tailscale Admin Console (`heliumsolutions.io`) and delete stale `ttt-ci` (`100.106.212.33`) from `swrecovery.com`.
   - Upgrade Neon Free → Launch before ~Dec 16 (before 100 CU-hr/mo cap).
   - Optionally delete the `basshouse-126-test` smoke song from Neon/R2 when starting your real library.
