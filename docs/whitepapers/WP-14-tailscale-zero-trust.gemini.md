# **WP-14: Tailscale ACLs, Grants, SSH Check Mode, and Ephemeral OAuth Nodes**

As an autonomous AI agent operating inside World Famous DJ (WFDJ v2.1) on the heliumsolutions.io tailnet, I enforce our zero-trust network and identity perimeter using Tailscale's declarative Human JSON (HuJSON) policy file (groups, tagOwners, grants, and ssh with check mode) alongside OAuth-provisioned ephemeral compute nodes1. Three security invariants govern every deployment on heliumsolutions.io: tag:wfdj-control is strictly excluded from tagOwners for tag:wfdj-studio, zero tailnet grants or legacy acls permit port :8000, and human operator Grayson is confined to Tailscale SSH check mode as Linux user grayson on host ttt-ci only. For burst GPU inference and media workloads on RunPod, a dedicated orchestrator uses an OAuth client to mint single-use, five-minute ephemeral auth keys tagged tag:wfdj-studio for containers booting tailscaled \--tun=userspace-networking and tailscale up \--ssh4.  
This whitepaper synthesizes official Tailscale documentation validated through October 2026, security advisories published through 2026, and verified engineering case studies6. Two scope boundaries apply upfront: first, WFDJ-specific hostnames (ttt-ci), operator rules (grayson), and port :8000 exclusions are internal WFDJ v2.1 policy mandates rather than upstream Tailscale presets; second, because no WFDJ-specific binary version pin is recorded in available upstream configuration records, runtime targets enforce verified upstream minimum version floors and 2025–2026 security patch baselines rather than an assumed static release tag.

## **Role in WFDJ Architecture & Security Boundaries**

Inside WFDJ v2.1, Tailscale provides the WireGuard-encrypted control and data plane separating orchestration agents, CI build infrastructure, and disposable GPU workers across heliumsolutions.io2. Rather than maintaining bastion jump hosts, static \~/.ssh/authorized\_keys distributions, or cloud VPC peering meshes, WFDJ delegates Layer 3/4 traffic filtering and Layer 7 SSH session authorization to a single version-controlled HuJSON policy file1. Policy evaluation is deny-by-default, strictly directional (allowing source A to reach destination B grants B zero return initiation rights to A), and locally enforced on each destination tailscaled daemon using policy maps pushed from Tailscale's coordination server8. Local enforcement eliminates control-plane round-trips on active data packets while leaving non-Tailscale local LAN traffic outside tailnet policy scope8.  
WFDJ standardizes exclusively on Tailscale's modern grants syntax rather than legacy acls1. Official Tailscale documentation notes that although legacy acls will remain supported indefinitely and can coexist with grants during migrations, acls receive no new capabilities; active development targets grants, which unify network-layer port selectors (ip), route-aware filtering (via), device posture checks, and application-layer capabilities (app)8. One critical edge case shapes our baseline posture: when a tailnet policy file omits access rules entirely, Tailscale defaults to an allow-all policy across the tailnet8. WFDJ therefore maintains an explicit grants block at all times (and never leaves access control sections absent) so that any unlisted port or peer remains denied by default8. Furthermore, Tailscale SSH enforces dual-layer authorization: a caller requires both a network rule permitting TCP port 22 to the destination and a matching ssh policy entry authorizing the specific OS login account2. Because Tailscale SSH cannot be hosted behind a subnet router on behalf of non-Tailscale hosts, every reachable WFDJ server and RunPod container runs tailscaled directly13.  
Three architectural invariants anchor heliumsolutions.io microsegmentation and prevent lateral movement across trust boundaries. The first invariant is **tag-ownership segregation between tag:wfdj-control and tag:wfdj-studio**. In Tailscale, tags identify non-human devices and persist across authentication sessions14, while tagOwners declares which users, groups, or parent tags may assign a given tag3. Crucially, OAuth clients created with auth\_keys or devices:core scopes are bound to specific tags and may mint keys or manage devices carrying only those exact tags or downstream tags owned by them3. By explicitly excluding tag:wfdj-control from tagOwners\["tag:wfdj-studio"\] and vesting tag:wfdj-studio ownership solely in autogroup:admin and a separate provisioning identity (tag:wfdj-provisioner), WFDJ guarantees that even a full compromise of a control-plane node or control-plane credential cannot mint tag:wfdj-studio nodes or masquerade as a studio worker.  
The second invariant is a **zero port :8000 grant across the entire tailnet**. Internal agent control planes, model inference hooks, and local administrative listeners bound to port 8000 on WFDJ hosts must remain unreachable over Tailscale. No grants rule on heliumsolutions.io may specify port 8000, TCP/UDP port ranges spanning 8000, or wildcard port grants ("ip": \["\*"\]) targeting tag:wfdj-control, tag:wfdj-studio, or ttt-ci. Keeping port 8000 ungranted prevents peers from bypassing local bearer authentication—a vital safeguard in userspace-networking containers where inbound traffic arrives from 127.0.0.110.  
The third invariant is **strict human operator confinement for grayson**. Unlike service tags, human operator grayson@heliumsolutions.io authenticates via an identity provider and is subject to ssh action: "check" mode, which forces periodic interactive re-authentication2. Policy rules restrict grayson@heliumsolutions.io to TCP 22 on host ttt-ci only and bind the ssh users array to \["grayson"\]—excluding root, autogroup:nonroot, and all control or studio tags2. The table below summarizes how these boundaries map across WFDJ v2.1 trust zones.

| WFDJ Trust Zone | Policy Identity Selector | Tag Owner Authority | Permitted Tailnet Access | Enforced WFDJ Security Invariant |
| :---- | :---- | :---- | :---- | :---- |
| Control Plane | tag:wfdj-control | autogroup:admin (excluded from tag:wfdj-studio) | Explicit management ports & TCP 22 to tag:wfdj-studio; never :8000 | Cannot mint or own tag:wfdj-studio devices3 |
| Studio GPU Pods | tag:wfdj-studio | autogroup:admin, tag:wfdj-provisioner | Scoped service ports from control plane; SSH via accept for tag:wfdj-control | Single-use ephemeral OAuth-minted keys only6 |
| CI Build Host | ttt-ci (host alias / tag:wfdj-ci) | autogroup:admin | TCP 22 from grayson@heliumsolutions.io and admins; never :8000 | Sole host reachable by operator grayson2 |
| Human Operator | grayson@heliumsolutions.io | None (user-owned, non-taggable) | TCP 22 to ttt-ci; ssh check mode as Linux user grayson only | Blocked from root, :8000, tag:wfdj-control, and tag:wfdj-studio2 |

Finally, WFDJ preserves clean separation between Tailscale's two OAuth models: **OAuth clients** use the client credentials flow for unattended automation creating tag-owned devices, whereas **OAuth apps** use the user-interactive authorization code flow for user-owned devices subject to individual device quotas18. Unattended RunPod workers always use OAuth-client-minted keys so compute capacity never couples to a human user's identity or quota18.

## **Exact API / CLI / File-Format Contracts & Pinned Version Behavior**

WFDJ stores the heliumsolutions.io tailnet policy file in HuJSON, which accepts // comments and trailing commas20. Policy changes are governed via GitOps mode (or programmatic API workflows under version control), which locks the admin console visual editor into read-only preview mode so every modification undergoes automated validation and peer review8. Every tag name in tagOwners and policy selectors must obey Tailscale's lexical contract: after tag:, the remainder must start with an ASCII letter and contain only ASCII letters (a–z, A–Z), digits (0–9), and hyphens (-), rejecting periods, underscores, and slashes1.  
Every rule inside grants omits an "action" key because accept is implied, and must define both src and dst; Tailscale explicitly warns that omitting dst in a tailnet policy file grant causes that grant to silently have no effect1. Below is the canonical WFDJ v2.1 HuJSON contract implementing groups, tagOwners, grants, ssh (check and accept modes), and automated tests:

Code snippet  
{  
  "groups": {  
    "group:wfdj-admins": \["admin@heliumsolutions.io"\],  
    "group:wfdj-ci-operators": \["grayson@heliumsolutions.io"\],  
  },  
  "tagOwners": {  
    "tag:wfdj-provisioner": \["autogroup:admin"\],  
    "tag:wfdj-control": \["autogroup:admin"\],  
    // Invariant: tag:wfdj-control MUST NOT own tag:wfdj-studio  
    "tag:wfdj-studio": \["autogroup:admin", "tag:wfdj-provisioner"\],  
    "tag:wfdj-ci": \["autogroup:admin"\],  
  },  
  "grants": \[  
    {  
      "src": \["group:wfdj-admins"\],  
      "dst": \["tag:wfdj-control", "tag:wfdj-studio", "tag:wfdj-ci"\],  
      "ip": \["tcp:22", "tcp:443"\],  
    },  
    {  
      "src": \["grayson@heliumsolutions.io"\],  
      "dst": \["ttt-ci"\],  
      "ip": \["tcp:22"\],  
    },  
    {  
      // Control \-\> Studio scoped mesh (zero :8000 grant)  
      "src": \["tag:wfdj-control"\],  
      "dst": \["tag:wfdj-studio"\],  
      "ip": \["tcp:22", "tcp:9000"\],  
    },  
  \],  
  "ssh": \[  
    {  
      "action": "check",  
      "src": \["grayson@heliumsolutions.io"\],  
      "dst": \["ttt-ci"\],  
      "users": \["grayson"\],  
      "checkPeriod": "12h",  
    },  
    {  
      // Tagged source devices cannot use action: "check"  
      "action": "accept",  
      "src": \["tag:wfdj-control"\],  
      "dst": \["tag:wfdj-studio"\],  
      "users": \["autogroup:nonroot"\],  
    },  
  \],  
  "tests": \[  
    {  
      "src": "tag:wfdj-control",  
      "deny": \["tag:wfdj-studio:8000", "ttt-ci:8000"\],  
    },  
    {  
      "src": "tag:wfdj-studio",  
      "deny": \["tag:wfdj-control:8000", "ttt-ci:8000"\],  
    },  
    {  
      "src": "grayson@heliumsolutions.io",  
      "accept": \["ttt-ci:22"\],  
      "deny": \["tag:wfdj-studio:22", "tag:wfdj-control:22", "ttt-ci:8000"\],  
    },  
  \],  
}

Two syntactic details in this policy contract warrant careful attention. First, ttt-ci in dst and tests represents the CI host's configured tailnet host selector (such as a hosts alias, Tailscale IP, or dedicated single-host tag); because the exact hosts block schema is not detailed in the upstream documentation excerpts cited, WFDJ validates ttt-ci reachability directly through tests assertions1. Second, Tailscale policy rules forbid setting action: "check" when src is a tagged device (tag:...)1. Consequently, human operator grayson@heliumsolutions.io uses action: "check" with checkPeriod: "12h", whereas tag:wfdj-control connecting to tag:wfdj-studio uses action: "accept" and autogroup:nonroot1. In addition to the network tests above, WFDJ pairs Tailscale SSH tests (configurable in the Access Controls Tests tab) to assert check for user grayson and deny for root on ttt-ci14.  
For dynamic RunPod provisioning, WFDJ follows the two-hop credential isolation pattern validated in production cloud-tunnel architectures such as Retriever6: the long-lived OAuth client ID and case-sensitive client secret (TS\_API\_CLIENT\_ID, TS\_API\_CLIENT\_SECRET, scoped strictly to auth\_keys write for tag:wfdj-provisioner or tag:wfdj-studio) remain inside the WFDJ orchestrator's secret manager and are never injected into RunPod containers3. At pod launch, the orchestrator exchanges its OAuth credentials for a short-lived Bearer access token via the OAuth 2.0 client credentials flow and sends POST https\://api.tailscale.com/api/v2/tailnet/-/keys3 with the following exact JSON payload:

JSON  
{  
  "capabilities": {  
    "devices": {  
      "create": {  
        "reusable": false,  
        "ephemeral": true,  
        "preauthorized": true,  
        "tags": \["tag:wfdj-studio"\]  
      }  
    }  
  },  
  "expirySeconds": 300  
}

Alternatively, CLI-driven orchestrators with Go 1.23 or later may invoke go run tailscale.com/cmd/get-authkey@latest \-ephemeral \-preauth=true \-tags tag:wfdj-studio using TS\_API\_CLIENT\_ID and TS\_API\_CLIENT\_SECRET, noting that get-authkey defaults \-reusable and \-ephemeral to false and \-preauth to true3. The RunPod pod receives only the resulting single-use tskey-auth-... key6, starts tailscaled in userspace-networking mode without kernel TUN privileges, joins with Tailscale SSH enabled, and executes tailscale logout on exit4:

Bash  
tailscaled \--tun=userspace-networking \--state=mem: \\  
  \--socks5-server=localhost:1055 \--outbound-http-proxy-listen=localhost:1055 &  
tailscale up \--auth-key="\${TS\_AUTHKEY}" \--ssh \--hostname="runpod-studio-\${POD\_ID}"  
\# On job completion or trap EXIT:  
tailscale logout

Because no internal WFDJ pinned binary version exists in the available configuration records, all WFDJ container images and bare-metal nodes enforce verified upstream minimum version floors: **Tailscale v1.24+** on Linux (or open-source macOS CLI builds; Synology and QNAP are excluded) for Tailscale SSH server support2; **v1.22+** for tailscaled \--state=mem: and **v1.30+** so \--state=mem: automatically invokes tailscale logout on daemon exit25; **v1.20.2+** to eliminate the historical userspace inbound ECN bug (\#2642)10; **Go 1.23+** for compiling get-authkey3; and patched 2025–2026 builds incorporating security fix TS-2026-0147 and the July 2025 control-plane checkPeriod propagation fix (\#16541)27.

## **Critical Parameters, Defaults & Tuning Knobs**

Operating Tailscale across both long-lived CI hosts and rapid-churn RunPod GPU containers requires precise calibration of session timers, auth-key capabilities, and daemon state flags. Misaligned defaults—such as leaving reusable enabled, omitting explicit checkPeriod bounds, or passing raw OAuth secrets into pods—either expand blast radius or break headless automation. The table below consolidates the critical parameters governing WFDJ v2.1.

| Component | Parameter / Flag | Upstream Default | Valid Bounds / Values | WFDJ v2.1 Setting & Operational Rationale |
| :---- | :---- | :---- | :---- | :---- |
| SSH Policy | action | Required (no default) | "accept" or "check"2 | "check" for grayson on ttt-ci; "accept" for tag:wfdj-control \-\> tag:wfdj-studio1 |
| SSH Policy | checkPeriod | 12h when omitted2 | 1m to 168h (1 week), or "always"2 | Explicit "12h" for grayson; avoid "always" (breaks automated multi-connection tools) and "0s"2 |
| Key API / CLI | reusable | false (get-authkey)3 | true / false17 | false; binds each tskey-auth key to exactly one RunPod pod enrollment6 |
| Key API / CLI | ephemeral | false (get-authkey); true when raw OAuth secret used3 | true / false17 | true; ensures offline RunPod containers auto-purge from tailnet17 |
| Key API / CLI | preauthorized | true (get-authkey)3 | true / false17 | true; bypasses manual device approval when tailnet device approval is enabled17 |
| Key API | expirySeconds | Implementation-defined | Positive integer seconds6 | 300 (5 min); bounds enrollment window without cutting off active GPU workloads6 |
| Node Key | Device key expiry | 180 days (ordinary devices)6 | Admin-configurable; tagged devices preserve enabled/disabled state17 | Short-lived ephemeral tagged pods rely on job teardown rather than 180-day expiry17 |
| Daemon | \--tun | Kernel TUN interface | Interface name or userspace-networking5 | userspace-networking; eliminates kernel TUN/NET\_ADMIN dependency in containers5 |
| Daemon | \--socks5-server / \--outbound-http-proxy-listen | Disabled | \[host\]:port (e.g., localhost:1055, :8080)5 | localhost:1055 on both for outbound tailnet HTTP and SOCKS5 traffic inside pods24 |
| Daemon | \--state | Disk state file | File path or mem: (v1.22+)10 | mem: (v1.30+) for automatic tailscale logout on exit; disk path only if daemon restarts in place10 |
| Ephemeral GC | Offline removal TTL | 30–60 min (official docs); one blog claims 10 min25 | Server-managed (nodeDeleted webhook emitted on removal)7 | Explicit tailscale logout on shutdown reduces cleanup lag from 30–60 min to immediate6 |

Several subtle interactions among these knobs directly affect WFDJ reliability. First, expirySeconds: 300 on POST /api/v2/tailnet/-/keys governs only the registration window before the auth key expires unused; as Retriever's engineering analysis highlights, it never disconnects a pod whose job runs for hours after enrollment6. Pairing expirySeconds: 300 with reusable: false gives WFDJ a narrow five-minute enrollment window with zero reuse risk if a startup environment dump is ever exposed6. Note also that Tailscale's changelog references a four-hour threshold after which nodes are treated as standard tagged devices for ephemeral-minute billing calculations7, though ephemeral offline auto-removal semantics still depend on the ephemeral key or \--state=mem: registration mode25.  
Second, Tailscale permits passing an OAuth client secret directly to tailscale up \--auth-key=\${OAUTH\_CLIENT\_SECRET} \--advertise-tags=... (or via Docker TS\_CLIENT\_SECRET=file:/path), where nodes default to ephemeral unless ?ephemeral=false is appended3. WFDJ strictly forbids placing OAuth client secrets inside RunPod pods because OAuth client secrets are long-lived, case-sensitive credentials that remain valid indefinitely until revoked—even if the human administrator who originally created the OAuth client leaves the tailnet3. Only the trusted WFDJ orchestrator handles TS\_API\_CLIENT\_SECRET, preferably mounted via a secrets manager or file: secret reference23.  
Third, \--state=mem: versus on-disk state involves an explicit durability trade-off. An on-disk state file (/var/lib/tailscale/tailscaled.state) preserves node identity across an in-place tailscaled restart10, whereas \--state=mem: (available from v1.22+) prevents container filesystem leakage and, from v1.30+, causes tailscaled to execute tailscale logout automatically before exiting25. Because RunPod workloads do not upgrade tailscaled in place, \--state=mem: plus an explicit tailscale logout exit trap provides optimal ephemeral hygiene25.

## **Known Bugs, Linux/Headless Gotchas & Limits**

Running tailscaled \--tun=userspace-networking inside headless Linux containers fundamentally alters packet routing, DNS resolution, and peer identity compared to bare-metal hosts. As verified in a third-party Tailscale source feasibility analysis of cmd/tailscaled/tailscaled.go (tryEngine onlyNetstack branch), userspace networking performs zero OS mutation: it instantiates a fake no-op router (router.New), creates no policy-routing table 52 entries, leaves ip rule and iptables/nftables untouched, and skips OS DNS configuration10. That zero-mutation footprint avoids CONFIG\_TUN kernel requirements and CGNAT firewall conflicts inside multi-tenant RunPod containers, but introduces four operational constraints that WFDJ services must accommodate10.  
First, inbound packets to a RunPod pod's Tailscale IP are terminated by the in-process gVisor netstack and redialed to 127.0.0.1:\<port\>10. Local listeners inside the container therefore observe a TCP/UDP peer address of 127.0.0.1 rather than the remote caller's 100.64.x.y Tailscale IP (tracked upstream as \#5870)10. Any WFDJ microservice must never treat loopback origin as implicit authorization and must enforce cryptographic bearer authentication—another reason port :8000 remains completely ungranted across heliumsolutions.io10. Second, because no kernel TUN device exists, container processes cannot natively route to 100.64.x.y or resolve .ts.net MagicDNS names via /etc/resolv.conf10. Outbound tailnet calls must traverse \--socks5-server=localhost:1055 or \--outbound-http-proxy-listen=localhost:10555, and SOCKS5 callers must pass hostnames (ATYP\_DOMAIN, e.g., socks5h://) so tailscaled resolves MagicDNS internally rather than failing on the container's OS resolver32.  
Third, userspace networking supports TCP and UDP only—ICMP utilities like ping and raw sockets will not traverse the userspace mesh—and trades lower peak throughput for portability10. Moreover, tailscale CLI wait checks in userspace mode only wait for tailscaled to reach the Running state since no physical interface appears33; readiness probes must parse tailscale status rather than polling for a PID or tailscale0 NIC10. Fourth, toggling Tailscale SSH dynamically via tailscale set \--ssh on a node with active SSH sessions over its Tailscale IP causes existing sessions to hang2, and restarting tailscaled terminates all live Tailscale SSH connections10. WFDJ images therefore bake \--ssh into the initial tailscale up invocation at boot rather than modifying SSH state at runtime4.  
Beyond container networking, WFDJ agents must guard against verified upstream Tailscale bugs, security bulletins, and policy evaluation limits cataloged below.

| Issue / Advisory | Scope & Observed Symptoms | Root Cause / Policy Limit | WFDJ Mitigation |
| :---- | :---- | :---- | :---- |
| TS-2026-0147 | Tailscale SSH session memory vulnerability | Unbounded SSH session-handling memory fixed to bound and release memory on peer teardown7 | Enforce patched 2026 tailscaled builds across all SSH-enabled hosts7 |
| checkPeriod: "0s" Bulletin9 | Security bulletin for SSH check mode when checkPeriod is "0s" | Invalid/zero period triggers check-mode defect9 | Reject "0s" in CI policy linting; restrict checkPeriod to 1m–168h ("12h" standard)2 |
| \#16541 (July 2025\)27 | SSH check mode prompted on every new terminal (1.84.0, 1.85.198 Linux; 1.84.1 macOS) | Control-plane credential propagation regression ignored omitted 12h and explicit 8h values; resolved July 15, 202527 | Always declare "checkPeriod": "12h" explicitly; toggle to "13h" to force propagation if needed27 |
| \#712534 | Differentiated checkPeriod per OS users collapses to shortest timer | checkPeriod is evaluated per src principal, ignoring users, so the most restrictive rule wins34 | Keep single checkPeriod ("12h") per human src; avoid mixing 1h and 12h rules for grayson34 |
| \#1191430 | POST /api/v2/tailnet/-/keys fails with {"message":"exactly one capability scope must be populated"} | Malformed or ambiguous capabilities JSON payload on OAuth key creation30 | Validate payload strictly contains only capabilities.devices.create before API dispatch6 |
| DNS Rebinding Gap6 | Pre-checked hostname resolves to private/tailnet IP inside tailscaled | Proxy/gateway resolves DNS before tailscaled resolves it a second time6 | Never rely on gateway DNS checks alone; enforce strict grants \+ dial validated IPs directly6 |

Three final policy engine limits shape WFDJ design: postures conditions apply solely to the src of a grant and never evaluate the dst12; autogroup:self applies only to user-owned nodes and never matches tagged devices1; and Tailscale treats app capability objects inside grants as opaque JSON without validating parameter semantics, leaving enforcement entirely to the target application12.

## **Failure Modes, Error Signatures & Deterministic Recovery Playbook**

Autonomous remediation on heliumsolutions.io must never trade away WFDJ's three security invariants to restore connectivity. When Tailscale sessions fail across CI hosts, control agents, or RunPod pods, the observable failure signature maps deterministically to an underlying control-plane or userspace cause.

| Failure Mode | Observable Error Signature | Root Mechanism | Invariant-Preserving Fix |
| :---- | :---- | :---- | :---- |
| Expired or Looping SSH check Session | Client prints interactive IdP URL and waits; automated jobs hang; or every terminal re-prompts within 12h | checkPeriod elapsed; "always" set; tagged src placed in check; or \#16541-type propagation stall1 | Operator completes IdP URL; verify tag:wfdj-control uses accept; cycle checkPeriod ("12h" \-\> "13h" \-\> "12h") if stalled1 |
| Stale Ephemeral Nodes | Dead runpod-studio-\* nodes linger Offline in Machines list; duplicate hostname suffixes (-1) appear | Pod received SIGKILL or spot preemption before tailscale logout; \--state=mem: omitted on \<v1.3025 | Wait 30–60 min for server GC (nodeDeleted webhook) or call DELETE /api/v2/device/{deviceId} via devices:core; enforce \--state=mem: \+ unique \${POD\_ID}7 |
| OAuth Scope or Tag-Ownership Error | 403 / tag rejection minting tag:wfdj-studio key; tags dropped; or exactly one capability scope must be populated30 | Client lacks auth\_keys write scope or tag:wfdj-studio ownership; tag:wfdj-control attempted minting; or invalid capabilities JSON3 | Mint exclusively via tag:wfdj-provisioner OAuth client; **never** add tag:wfdj-control to tagOwners\["tag:wfdj-studio"\]; fix JSON schema3 |
| Silent Grant / Userspace Proxy Failure | TCP 22 rejected or new grant ignored; live SSH hangs after config change; pod cannot dial .ts.net | Grant missing dst22; TCP 22 grant without ssh rule2; tailscale set \--ssh run live2; or proxy env unset24 | Add dst and paired grants \+ ssh rules; recreate pod instead of live \--ssh toggle; export socks5h://localhost:10552 |

When an outage or provisioning failure occurs, execute the following deterministic five-step recovery playbook in sequence:

> 1. **Isolate Daemon State vs. Layer 4 vs. SSH Layer**: On the initiating host and destination (if accessible via cloud console), run tailscale status to confirm both peers report Running rather than checking process presence alone10. Determine whether failure occurs at TCP port 22 (missing grants entry, missing dst field, or ungranted port) or during Tailscale SSH authorization (missing ssh rule, Linux users mismatch, or active check challenge)2. Confirm tailscale up \--ssh was applied at pod boot rather than toggled mid-session with tailscale set \--ssh2.  
> 2. **Recover Expired or Looping check Sessions Without Weakening Guardrails**: If grayson@heliumsolutions.io is blocked reaching ttt-ci, instruct Grayson to open the Tailscale-provided IdP authentication URL in a browser2. If re-authentication triggers on every consecutive SSH invocation within the 12h window, inspect the HuJSON policy to verify checkPeriod is "12h" (never "always" or "0s") and confirm no second rule matching grayson@heliumsolutions.io specifies a shorter period (\#7125)2. If the policy already specifies "12h", commit a temporary bump to "13h" through GitOps, verify session caching recovers, and revert to "12h" (\#16541 workaround)27. Under no circumstances switch grayson from check to accept or expand dst beyond ttt-ci.  
> 3. **Purge Stale Ephemeral RunPod Nodes**: When RunPod containers terminate uncleanly and leave ghost Offline entries on heliumsolutions.io, rely on Tailscale's automatic ephemeral garbage collector (normally 30–60 minutes after last activity, emitting a nodeDeleted webhook upon removal)7, or invoke DELETE /api/v2/device/{deviceId} from the cleanup controller using an API credential scoped to devices:core for tag:wfdj-studio16. Prevent recurrence by pinning RunPod base images to Tailscale v1.30+ with \--state=mem:, attaching an EXIT trap running tailscale logout, and formatting \--hostname with the unique \${POD\_ID}25.  
> 4. **Resolve OAuth Minting & Credential Isolation Faults**: When POST /api/v2/tailnet/-/keys fails, first verify the orchestrator exchanged a fresh OAuth access token using the case-sensitive TS\_API\_CLIENT\_SECRET3. Second, validate that the request body populates only capabilities.devices.create with "reusable": false, "ephemeral": true, "preauthorized": true, and "tags": \["tag:wfdj-studio"\] to rule out \#11914 capability-scope errors6. Third, confirm in the Trust credentials console and HuJSON tagOwners that the minting OAuth client carries auth\_keys write scope and owns tag:wfdj-studio through tag:wfdj-provisioner or autogroup:admin—never through tag:wfdj-control3. If an operator or script ever injected a raw OAuth client secret into a RunPod container instead of a five-minute tskey-auth key, immediately revoke that OAuth credential in Trust credentials, rotate the vault secret, and terminate affected pods3.  
> 5. **Restore Userspace Proxy Routing & Re-Verify Invariants**: If a freshly enrolled RunPod worker reaches Running state yet fails outbound .ts.net requests, confirm the container runtime exports ALL\_PROXY=socks5h://localhost:1055 or HTTP\_PROXY=http\://localhost:1055 so MagicDNS resolution executes inside tailscaled via ATYP\_DOMAIN rather than failing in /etc/resolv.conf24. Complete every recovery action by executing the HuJSON tests suite and SSH test assertions to verify mathematically that tag:wfdj-control remains excluded from tagOwners\["tag:wfdj-studio"\], zero :8000 grants exist, and grayson remains confined exclusively to Linux account grayson on ttt-ci1.

#### **Works cited**

> 1. Syntax reference for the tailnet policy file · Tailscale Docs, [https\://tailscale.com/docs/reference/syntax/policy-file](https://tailscale.com/docs/reference/syntax/policy-file)  
> 2. Tailscale SSH, [https\://tailscale.com/docs/features/tailscale-ssh](https://tailscale.com/docs/features/tailscale-ssh)  
> 3. OAuth clients · Tailscale Docs, [https\://tailscale.com/docs/features/oauth-clients](https://tailscale.com/docs/features/oauth-clients)  
> 4. Simplify and Secure SSH Connections on Your Tailnet \- Tailscale SSH, [https\://tailscale.com/blog/tailscale-ssh](https://tailscale.com/blog/tailscale-ssh)  
> 5. tailscaled daemon · Tailscale Docs, [https\://tailscale.com/docs/reference/tailscaled](https://tailscale.com/docs/reference/tailscaled)  
> 6. Sandboxed Cloud Agents on Your Own Network \- Retriever AI, [https\://rtrvr.ai/blog/tailscale-tunnels-home-ip](https://rtrvr.ai/blog/tailscale-tunnels-home-ip)  
> 7. Changelog \- Tailscale, [https\://tailscale.com/changelog](https://tailscale.com/changelog)  
> 8. Manage permissions using ACLs · Tailscale Docs, [https\://tailscale.com/docs/features/access-control/acls](https://tailscale.com/docs/features/access-control/acls)  
> 9. Security Bulletins \- Tailscale, [https\://tailscale.com/security-bulletins](https://tailscale.com/security-bulletins)  
> 10. open-u60-pro/tailscale\_feasibility\_2026-07-17.md at main \- GitHub, [https\://github.com/jesther-ai/open-u60-pro/blob/main/tailscale\_feasibility\_2026-07-17.md](https://github.com/jesther-ai/open-u60-pro/blob/main/tailscale_feasibility_2026-07-17.md)  
> 11. Grants vs. ACLs · Tailscale Docs, [https\://tailscale.com/docs/reference/grants-vs-acls](https://tailscale.com/docs/reference/grants-vs-acls)  
> 12. Grants · Tailscale Docs, [https\://tailscale.com/docs/features/access-control/grants](https://tailscale.com/docs/features/access-control/grants)  
> 13. Tailscale SSH Setup, Access Rules, and When to Use It, [https\://tailscaleguide.com/posts/tailscale-ssh/](https://tailscaleguide.com/posts/tailscale-ssh/)  
> 14. Visual policy editor reference · Tailscale Docs, [https\://tailscale.com/docs/reference/visual-editor](https://tailscale.com/docs/reference/visual-editor)  
> 15. Tailnet policy file · Tailscale Docs, [https\://tailscale.com/docs/features/tailnet-policy-file](https://tailscale.com/docs/features/tailnet-policy-file)  
> 16. Trust credentials · Tailscale Docs, [https\://tailscale.com/docs/reference/trust-credentials](https://tailscale.com/docs/reference/trust-credentials)  
> 17. Auth keys · Tailscale Docs, [https\://tailscale.com/docs/features/access-control/auth-keys](https://tailscale.com/docs/features/access-control/auth-keys)  
> 18. OAuth on Tailscale, [https\://tailscale.com/docs/oauth](https://tailscale.com/docs/oauth)  
> 19. Device provisioning with OAuth apps · Tailscale Docs, [https\://tailscale.com/docs/features/oauth-apps/device-provisioning](https://tailscale.com/docs/features/oauth-apps/device-provisioning)  
> 20. Visual policy editor · Tailscale Docs, [https\://tailscale.com/docs/features/visual-editor](https://tailscale.com/docs/features/visual-editor)  
> 21. Reduce AI token spend without changing your applications \- Tailscale, [https\://tailscale.com/docs/solutions/reduce-aperture-token-costs-with-tsheadroom](https://tailscale.com/docs/solutions/reduce-aperture-token-costs-with-tsheadroom)  
> 22. Built-in connectors · Tailscale Docs, [https\://tailscale.com/docs/aperture/connectors/built-in-connectors](https://tailscale.com/docs/aperture/connectors/built-in-connectors)  
> 23. Key and secret management · Tailscale Docs, [https\://tailscale.com/docs/reference/key-secret-management](https://tailscale.com/docs/reference/key-secret-management)  
> 24. Userspace networking mode (for containers) · Tailscale Docs, [https\://tailscale.com/docs/concepts/userspace-networking](https://tailscale.com/docs/concepts/userspace-networking)  
> 25. Ephemeral nodes · Tailscale Docs, [https\://tailscale.com/docs/features/ephemeral-nodes](https://tailscale.com/docs/features/ephemeral-nodes)  
> 26. Ephemeral Nodes in Tailscale Now More Easily Removed, [https\://tailscale.com/blog/ephemeral-logout](https://tailscale.com/blog/ephemeral-logout)  
> 27. ssh: check mode consistently expecting auth even after first auth, [https\://github.com/tailscale/tailscale/issues/16541](https://github.com/tailscale/tailscale/issues/16541)  
> 28. Change in API : r/Tailscale \- Reddit, [https\://www\.reddit.com/r/Tailscale/comments/1cg12ju/change\_in\_api/](https://www.reddit.com/r/Tailscale/comments/1cg12ju/change_in_api/)  
> 29. Docker configuration parameters · Tailscale Docs, [https\://tailscale.com/docs/features/containers/docker/docker-params](https://tailscale.com/docs/features/containers/docker/docker-params)  
> 30. \[API\] Creating auth key via API (OAuth) returns "exactly one ... \- GitHub, [https\://github.com/tailscale/tailscale/issues/11914](https://github.com/tailscale/tailscale/issues/11914)  
> 31. Tailscale on Kubernetes, [https\://tailscale.com/docs/kubernetes](https://tailscale.com/docs/kubernetes)  
> 32. BOFScale: A CDN-Fronted Tailnet from a BOF-PE \- NetSPI, [https\://www\.netspi.com/blog/technical-blog/red-teaming/bofscale-a-cdn-fronted-tailnet-from-a-bof-pe/](https://www.netspi.com/blog/technical-blog/red-teaming/bofscale-a-cdn-fronted-tailnet-from-a-bof-pe/)  
> 33. Tailscale CLI · Tailscale Docs, [https\://tailscale.com/docs/reference/tailscale-cli](https://tailscale.com/docs/reference/tailscale-cli)  
> 34. FR: Support different checkPeriod settings based on SSH user \#7125, [https\://github.com/tailscale/tailscale/issues/7125](https://github.com/tailscale/tailscale/issues/7125)