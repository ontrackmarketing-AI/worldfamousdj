# Runbook: Move RunPod Network Volume to Another Datacenter

**Reference:** `WFDJ-PRD.md` v2.1 §10.6, §12.3, §16 (Risk #15).  
**Owner:** Bryson.

## When to Use

RunPod network volumes are pinned to a single Secure Cloud datacenter and cannot be migrated in place. Execute this runbook if the current `RUNPOD_DATACENTER_ID` experiences an RTX PRO 6000 stock-out lasting more than 24 hours (after `RUNPOD_GPU_FALLBACKS` also fail).

Expected RTO: **1–2 hours** (~40 GB public weight download; zero unique production data lives only on the volume because all finished artifacts are uploaded to Cloudflare R2 `wfdj-media`).

---

## Step-by-Step Procedure

1. **Ensure no GPU session is active:**
   - Check `/music status` in `#wfdj-gen` (or `SELECT id, status FROM gpu_sessions WHERE status IN ('starting','on','draining','stopping');`).
   - Wait for or stop any active session and verify termination.

2. **Choose the new Secure Cloud datacenter:**
   - Check current RTX PRO 6000 Blackwell Server Edition (and Workstation Edition fallback) availability in the RunPod console.
   - Note the new `RUNPOD_DATACENTER_ID`.

3. **Create a new 250 GB network volume in the target datacenter:**
   - Name: `wfdj-qwen-weights-<dc-slug>` (250 GB, Secure Cloud).
   - Record the new `RUNPOD_NETWORK_VOLUME_ID`.

4. **Seed the new volume:**
   - Follow [`ops/seed-volume.md`](seed-volume.md) verbatim against the new volume (using a `wfdj-seed-*` pod in the new datacenter).
   - Remember to copy `/workspace/licences/reaper-license.rk` (`0440 root:reaperd`) and remove any cached `HF_TOKEN`.
   - Terminate the `wfdj-seed-*` pod.

5. **Update 1Password Environment `WorldFamousDJ`:**
   - Update `RUNPOD_DATACENTER_ID` to the new datacenter ID.
   - Update `RUNPOD_NETWORK_VOLUME_ID` to the new volume ID.

6. **Render updated env files and restart worker on `ttt-ci`:**
   ```bash
   sudo /usr/local/sbin/wfdj-render-env
   sudo /usr/bin/systemctl restart wfdj-worker wfdj-watchdog
   sudo /usr/bin/systemctl status wfdj-worker wfdj-watchdog
   ```

7. **Smoke-test the new datacenter:**
   - Run `/music start` in `#wfdj-gen`.
   - Confirm `gpu_sessions` reaches `on` within `RUNPOD_HEALTH_TIMEOUT_SEC` (300 s) with `tok_per_sec` logged.
   - Run `/music stop` and verify `stop_verified_at` is set.

8. **Delete the old network volume:**
   - Once the new datacenter passes a real session, delete the old 250 GB volume in the RunPod console to stop paying the $17.50/month storage fee on the unused volume.
   - Post a one-line notice in `#wfdj-ops` recording the old/new datacenter and volume IDs.
