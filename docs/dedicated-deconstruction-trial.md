# Dedicated deconstruction trial

This entry point prepares or starts exactly one separately approved trial. It does not grant approval. The procedural master must first be uploaded through the normal hydration path, with its source event and master media row recorded. The approved SHA-256 for this trial is `3d9a56da7ada30bc51a9033d7f39d529c2b5eeb16da24be08ec52948cae0d1e5`. A different master requires a new reviewed change and approval.

Use the deployed release directory and its normal protected worker environment. Do not use stub mode. The deployed `.wfdj-release` must identify the same full commit as the image preflight. The R2 master is retrieved and hashed during preview and again before provisioning; signed URLs and credentials are not printed. This check does not replace the separate audio decode and duration proof.

The operator supplies an absolute-path evidence manifest, with hashes of the exact reviewed evidence files. All times are UTC ISO-8601 strings ending in `Z`. Replace every placeholder with observed evidence; do not manufacture a pass record. The CLI checks the hash and fields but cannot authenticate the origin of operator-supplied files or independently read the approval conversation. A reviewer must check the underlying approval, template observation, catalog response, stock and image-preflight records before an authorized launch.

Manifest shape:

```json
{
  "version": 1,
  "job_id": "<pending deconstruct job UUID>",
  "source_event_id": "<matching slack_file source event UUID>",
  "source_file_id": "<matching source event payload.file_id>",
  "approved_master_sha256": "3d9a56da7ada30bc51a9033d7f39d529c2b5eeb16da24be08ec52948cae0d1e5",
  "approval_reference": "<reference to Bryson's recorded one-trial approval>",
  "artifact_path": "/absolute/path/trial-artifact.json",
  "artifact_sha256": "<sha256 of the exact artifact file>"
}
```

The artifact is a JSON object with these fields. Each `*_log` is `{ "path": "/absolute/path/file", "sha256": "<64 lowercase hex characters>" }` and its hash is checked. `image_log` must contain `PASS`, the full release SHA and the exact image digest. `raw_template_log` must contain the template ID and digest; `raw_quote_log` must contain the exact SKU, datacenter and `2.69`. Retain the original provider observations and use the normalized JSON files below to record the fields an operator extracted from them.

```json
{
  "autopay_log": {"path":"/absolute/path/autopay.json", "sha256":"<sha256>"},
  "release_sha": "<40 lowercase hex commit>",
  "image_digest": "sha256:<64 lowercase hex>",
  "image_ref": "ghcr.io/ontrackmarketing-ai/wfdj-pro6000-qwen-dsh@sha256:<same digest>",
  "image_bytes": 42780704256,
  "disk_gb": "<separately approved integer GB>",
  "disk_hourly_usd": "<separately approved numeric hourly price>",
  "image_preflight_passed": true,
  "image_preflight_at": "<UTC timestamp>",
  "template_id": "<configured template ID>",
  "template_image_digest": "sha256:<same image digest>",
  "template_checked_at": "<UTC timestamp>",
  "datacenter_id": "<configured datacenter ID>",
  "network_volume_id": "<approved existing network volume ID>",
  "gpu_type": "NVIDIA RTX PRO 6000 Blackwell Server Edition",
  "cloud": "SECURE",
  "hourly_usd": 2.69,
  "stock_available": true,
  "quote_at": "<UTC timestamp>",
  "max_minutes": 30,
  "image_log": {"path":"/absolute/path/image-preflight.log","sha256":"<hash>"},
  "template_log": {"path":"/absolute/path/template-observation.json","sha256":"<hash>"},
  "quote_log": {"path":"/absolute/path/quote-observation.json","sha256":"<hash>"},
  "approval_log": {"path":"/absolute/path/approval-record.json","sha256":"<hash>"},
  "raw_template_log": {"path":"/absolute/path/raw-template.log","sha256":"<hash>"},
  "raw_quote_log": {"path":"/absolute/path/raw-catalog.log","sha256":"<hash>"}
}
```

The normalized template observation contains exactly `template_id`, `image_digest`, `image_ref`, `disk_gb`, `network_volume_id`, `datacenter_id`, and `observed_at`; values must match the artifact. The normalized quote contains exactly `gpu_type`, `cloud`, `datacenter_id`, `hourly_usd`, `stock_available`, `disk_gb`, `disk_hourly_usd`, and `observed_at`; values must match the artifact. The approval record contains exactly `approved_by` (`Bryson`), `approved_master_sha256`, `gpu_type`, `max_minutes` (30), `session_count` (1), `disk_gb`, `disk_hourly_usd`, `network_volume_id`, `reference` (the manifest reference), and `approved_at`. Template and quote observations expire after ten minutes; image preflight expires after 24 hours. No rule here accepts a future timestamp. Disk size and price require separately recorded approval; the GPU rate alone does not approve disk spend. The image override is digest-addressed and the disk must have at least 10 GB headroom.

From the verified release directory, run the read-only preview first:

```bash
npx tsx scripts/start-dedicated-trial.ts --evidence /absolute/path/manifest.json
```

The preview checks the bound database records, source event, artifact hashes and remote master bytes and prints only safe identifiers. It does not query RunPod and cannot establish current provider inventory. After the separately authorized launch decision, the explicit `--execute` form additionally requires an empty RunPod inventory and repeats the preflight before invoking `ensureGpuSession`:

```bash
npx tsx scripts/start-dedicated-trial.ts --evidence /absolute/path/manifest.json --execute
```

The session records the target, source event, master hash and a hash of the approval reference. Its pod may claim that job once only, while its deadline is still open and the source/master records still match; the signer checks again before issuing transfer URLs. The session deadline and pod guard are at most 30 minutes. Definitive stockout without a created pod may be retried; an uncertain create retains the reservation for name-based reconciliation. The controller requires the returned image, disk, SKU, GPU count, cloud, datacenter, compute rate and empty ports to match before it opens the durable worker gate. Missing or mismatched provider data leaves that gate closed and triggers termination; termination remains pending until the watchdog verifies it. Do not issue another launch while the first outcome is uncertain.

The auto-pay record is a separately observed JSON object with `auto_pay_enabled: false`, UTC `observed_at`, nonempty `observer` and `source`. It expires after two minutes and records the operator's observation. Execution also checks the provider's one-hour prepaid minimum for compute and ephemeral disk. Account separately for network-volume storage. Teardown starts five minutes before the configured cap, at minute 25 for a 30-minute trial. Monitor provider absence and reconcile any delayed termination.

The reviewed template is a design reference only: the trial create request omits `templateId` and supplies the immutable image, disk, GPU, networking, mounts, and empty command explicitly. Verify the effective request against the reviewed template and the actual returned provider configuration before release. A missing command or networking field fails closed.
