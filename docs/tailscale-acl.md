> [!NOTE]
> Superseded on conflicts by WFDJ-PRD.md v2.1 and docs/impl-plan.md.

# Tailscale ACL / grants — WFDJ network access (locked)

**Locked:** All infra SSH and private service reachability go through the **Tailscale tailnet**. Host `ufw`/firewall is a second layer; **Tailscale policy is the ACL source of truth** for who can talk to what.

**Policy style:** Prefer Tailscale **grants** (+ `ssh` block). Legacy `acls` array still works but grants are the documented path here.

Companion: [`access-and-cli-profiles.md`](access-and-cli-profiles.md), [`ttt-ci-bootstrap.md`](ttt-ci-bootstrap.md), [`runpod-ops.md`](runpod-ops.md), [`impl-plan.md`](impl-plan.md).

---

## 0. What “ACL through Tailscale” means

| Layer | Job |
| --- | --- |
| **Tailscale policy file** (admin console / GitOps) | Who may connect to which tagged host on which ports; Tailscale SSH users |
| **Host ufw** | Deny public `22`/app ports from the internet; allow Tailscale interface (`tailscale0`) |
| **Linux users / file perms** | After you’re on the box — `wfdj`/`bryson`/`grayson`/`studio` (access doc) |
| **Slack membership** | Human product UX — **not** a network ACL |

Grayson’s happy path is **Slack only**. Tailscale access for him is for Claude/Codex remotes and rare debug — not required for `/music`.

---

## 1. Devices & tags

| Device | MagicDNS / hostname | Tag(s) | Notes |
| --- | --- | --- | --- |
| Control plane VPS | `ttt-ci` (also seen as `ci-runner`) | `tag:wfdj-control` | Always on; bot/worker/watchdog |
| Music GPU pod | `wfdj-music` (when joined) | `tag:wfdj-studio` | On-demand; join Tailscale at pod start via auth key |
| Bryson laptop/phone | user-owned | *(no server tag)* | Autogroup: members / `group:wfdj-owners` |
| Grayson laptop/phone | user-owned | *(no server tag)* | `group:wfdj-crew` |
| Optional `bryson-pc` | peer | `tag:wfdj-peer` (optional) | Light peer only — not primary music host |

**Tag ownership:** only Bryson (and later a CI identity) may apply server tags via auth keys.

```jsonc
// fragment — tagOwners
"tagOwners": {
  "tag:wfdj-control": ["group:wfdj-owners"],
  "tag:wfdj-studio":  ["group:wfdj-owners"],
  "tag:wfdj-peer":    ["group:wfdj-owners"]
}
```

**Auth keys (1Password):**

| Key name | Tags | Used by | Expiry |
| --- | --- | --- | --- |
| `TAILSCALE_AUTHKEY_CONTROL` | `tag:wfdj-control` | Re-image ttt-ci | reusable, short rotate |
| `TAILSCALE_AUTHKEY_STUDIO` | `tag:wfdj-studio` | RunPod start script | **ephemeral** preferred; one pod = one node |

Never put reusable owner keys on the pod image in git.

---

## 2. Groups (humans)

| Group | Members | Intent |
| --- | --- | --- |
| `group:wfdj-owners` | Bryson | Deploy, secrets, tag ownership, root-ish SSH with check |
| `group:wfdj-crew` | Grayson (+ Bryson if useful) | SSH as self to control for Claude/Codex; **no** studio SSH by default |

Map Tailscale logins to these groups in the admin console (or SCIM later — not MVP).

---

## 3. Ports we actually need

| Port | Service | Where | Who needs it |
| --- | --- | --- | --- |
| `22/tcp` | SSH (or Tailscale SSH) | `tag:wfdj-control` | owners + crew |
| `22/tcp` | SSH | `tag:wfdj-studio` | **owners only** (break-glass) |
| `8000/tcp` | vLLM OpenAI API | `tag:wfdj-studio` | **only** `tag:wfdj-control` (music proxy / health) |
| `*`(bridge) | REAPER MCP/bridge if TCP | `tag:wfdj-studio` | **only** control → studio; prefer localhost on pod |
| ICMP | ping/debug | control + studio | owners + crew → control; owners → studio |

**Explicit non-goals on the tailnet:**

- No public exposure of Slack webhook ports (Socket Mode = outbound).  
- Neon / Drive / RunPod cloud API stay on **HTTPS internet** from hosts — not Tailscale-only (SaaS).  
- Grayson does **not** get `8000` to the studio (prevents bypassing Slack/queue and Jev gates).

---

## 4. Locked grants policy (canonical sketch)

Paste into Tailscale admin → Access controls (adjust emails/groups to real logins). Comments are for humans; strip if the editor rejects them.

```json
{
  "tagOwners": {
    "tag:wfdj-control": ["group:wfdj-owners"],
    "tag:wfdj-studio": ["group:wfdj-owners"],
    "tag:wfdj-peer": ["group:wfdj-owners"]
  },
  "groups": {
    "group:wfdj-owners": ["bryson@example.com"],
    "group:wfdj-crew": ["grayson@example.com", "bryson@example.com"]
  },
  "grants": [
    {
      "src": ["group:wfdj-crew"],
      "dst": ["tag:wfdj-control"],
      "ip": ["22", "icmp"]
    },
    {
      "src": ["group:wfdj-owners"],
      "dst": ["tag:wfdj-control"],
      "ip": ["22", "icmp"]
    },
    {
      "src": ["group:wfdj-owners"],
      "dst": ["tag:wfdj-studio"],
      "ip": ["22", "icmp"]
    },
    {
      "src": ["tag:wfdj-control"],
      "dst": ["tag:wfdj-studio"],
      "ip": ["8000", "icmp"]
    },
    {
      "src": ["tag:wfdj-studio"],
      "dst": ["tag:wfdj-control"],
      "ip": ["icmp"]
    }
  ],
  "ssh": [
    {
      "action": "check",
      "src": ["group:wfdj-owners"],
      "dst": ["tag:wfdj-control"],
      "users": ["bryson", "root"],
      "checkPeriod": "12h"
    },
    {
      "action": "accept",
      "src": ["group:wfdj-crew"],
      "dst": ["tag:wfdj-control"],
      "users": ["grayson", "bryson"]
    },
    {
      "action": "check",
      "src": ["group:wfdj-owners"],
      "dst": ["tag:wfdj-studio"],
      "users": ["studio", "root"],
      "checkPeriod": "8h"
    }
  ]
}
```

### Rules encoded above

1. **Crew → control:** SSH + ping only (Claude remotes).  
2. **Owners → control:** same + root with **check** mode.  
3. **Owners → studio:** break-glass SSH as `studio`/`root` with check — **crew denied**.  
4. **Control → studio:** **vLLM `:8000`** (+ ping) for health_gate / `music_agent_proxy`.  
5. **Studio → control:** ping only (no SSH back, no scraping bot ports).  
6. **No grant** for crew → studio (including `:8000`).

If REAPER bridge must be remote later, add an **explicit** grant control→studio on that port only — never `*:*` to studio.

---

## 5. Host firewall (ufw) — second layer

On **ttt-ci** and the **pod image**:

```bash
# Conceptual — exact iface may be tailscale0
ufw default deny incoming
ufw default allow outgoing
ufw allow in on tailscale0
# Optional: Hostinger console/SSH break-glass from a fixed IP only — document if kept
ufw enable
```

- Prefer **Tailscale SSH** so port 22 need not be open on the public NIC.  
- If public `22` must remain for rescue, restrict to provider console IP or keep disabled and use provider VNC/serial.

---

## 6. Pod join / leave lifecycle

```
/music start
  → RunPod creates pod
  → cloud-init/start script: tailscale up --authkey=$TAILSCALE_AUTHKEY_STUDIO --hostname=wfdj-music --advertise-tags=tag:wfdj-studio
  → ttt-ci health_gate: curl http://wfdj-music:8000/v1/models  (over Tailscale)
  → Slack “studio ON”

/music stop | idle | hard cap
  → stop workloads
  → tailscale logout / node removed (ephemeral key ideal)
  → RunPod stop/terminate
```

| Env (1Password → template / `/etc/wfdj/env`) | Purpose |
| --- | --- |
| `TAILSCALE_AUTHKEY_STUDIO` | Pod join (ephemeral) |
| `TAILSCALE_HOSTNAME_VPS=ttt-ci` | Docs / scripts |
| `TAILSCALE_HOSTNAME_GPU_POD=wfdj-music` | MagicDNS target for proxy |
| `QWEN_BASE_URL=http://wfdj-music:8000/v1` | When pod up (Tailscale DNS) |

Fallback if Tailscale join fails: RunPod **proxy URL** over HTTPS (less ideal; still no public SSH). Policy still denies crew→studio on TS; proxy URL must stay **server-side** in `wfdj` env only.

---

## 7. Who can do what (network view)

| Actor | → ttt-ci SSH | → studio SSH | → studio :8000 | Start/stop GPU |
| --- | --- | --- | --- | --- |
| Bryson (owners) | ✓ (check for root) | ✓ break-glass | via SSH tunnel only if needed; prefer bot | Slack or bot |
| Grayson (crew) | ✓ as `grayson` | ✗ | ✗ | **Slack `/music` only** |
| `tag:wfdj-control` (`wfdj` services) | n/a | ✗ | ✓ | RunPod API HTTPS |
| Random internet | ✗ | ✗ | ✗ | ✗ |
| Claude on ttt-ci | local | ✗ (unless human break-glass) | only if process runs as control and grant allows | via queue/bot |

---

## 8. Acceptance (Tailscale)

| ID | Criterion |
| --- | --- |
| T1 | Policy committed/applied; default-deny — unlisted paths fail |
| T2 | Grayson cannot Tailscale-SSH to `tag:wfdj-studio` |
| T3 | Grayson cannot open `wfdj-music:8000` from his device |
| T4 | From ttt-ci, `curl` to `wfdj-music:8000/v1/models` works when pod up |
| T5 | Public internet cannot SSH to ttt-ci (or only documented break-glass) |
| T6 | Studio auth key is tagged `tag:wfdj-studio` only; not owner-untagged |
| T7 | Idle stop removes/ephemeral-expires studio node |
| T8 | `ssh` check mode required for `root` on control and studio |

---

## 9. Ops runbook

| Change | Steps |
| --- | --- |
| Add human | Add login → group → they install Tailscale → test SSH to `ttt-ci` only |
| Remove human | Remove from groups; revoke devices; rotate any shared keys they saw |
| Rotate studio auth key | New ephemeral key in 1P → update RunPod template/env → next `/music start` |
| Policy edit | Edit grants in admin (or GitOps); test T2–T4 before merge to “done” |
| Pod won’t join TS | Check key expiry/tags; fall back to RunPod HTTPS URL in `wfdj` only; alert `#wfdj-ops` |

---

## 10. Anti-patterns

- `autogroup:members` → `*:*` on servers  
- Giving Grayson `tag:wfdj-studio` SSH “for convenience”  
- Advertising studio `:8000` to the whole tailnet  
- Reusable unconstrained auth keys baked into the public image  
- Relying on ufw alone without Tailscale grants  
- Using Tailscale ACL as a substitute for Linux file ACLs / Neon roles (still required)
