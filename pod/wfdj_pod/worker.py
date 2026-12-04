"""`wfdj-pod-worker` main runtime loop (WFDJ-PRD.md v2.1 §4.4, §6.7–§6.8, §8.1, §8.6, §10.4).

Responsibilities:
- Startup scratch/renders/projects/logs pruning (§6.8, §10.6).
- vLLM 128-token warmup decode tok/s benchmark + `vllm_ready_at`/`reaper_ready_at` reporting (§8.1, §8.4).
- GS5 vLLM non-MTP restart handler on MTP or CUDA OOM errors (§8.9).
- `/studio/scratch/DRAIN` & `gpu_sessions.status='draining'` checkpointing (§10.4).
- `deconstruct_track` with `DECONSTRUCT_MAX_BATCH_MIN` (45 min) cumulative cap (§8.2).
- `music_make`:
    * `hard.gear2_clear_only` enforcement BEFORE asset download (`gear2_unclear_asset`).
    * Background 30 s lease + `progress_at` heartbeats (incl. `awaiting_tool_gate` during 10-min waits).
    * Draft quantitative Audio-Critic 1–2 revision turn loop within 3-render budget (§8.6).
    * Atomic `clip_elements` write at `render.premaster` (§8.4).
    * Mastering + `wfdj-audio-qa` + presigned R2 artifact uploads + `media_objects`.
"""

from __future__ import annotations

import argparse
import json
import logging
import os
import shutil
import subprocess
import tempfile
import threading
import time
import uuid
import zipfile
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Protocol

import httpx

from wfdj_pod.audio_qa import build_audio_critic_report, run_audio_qa
from wfdj_pod.config import PodConfig, load_pod_config
from wfdj_pod.db import InMemoryPodDatabase, PodDatabase, PostgresPodDatabase
from wfdj_pod.deconstruct import DeconstructStageRunner, run_deconstruct_job
from wfdj_pod.mastering import MasteringBackend, StubMasteringBackend, master_premaster
from wfdj_pod.media import HttpPresignedMediaClient, MediaTransferClient, StubMediaTransferClient
from wfdj_pod.reaper_mcp_stdio import request_proxy
from wfdj_pod.theory import check_gear2_clear_only

logger = logging.getLogger("wfdj_pod.worker")

MTP_OR_OOM_SIGNATURES = (
    "cuda out of memory",
    "outofmemoryerror",
    "speculative",
    "mtp",
    "kv cache",
)

QA_FAILURE_HINTS: dict[str, str] = {
    "club_lufs_out_of_range": "Re-stage bus gains so premaster hits ~-6 dBFS without over-compressing.",
    "stream_lufs_out_of_range": "Verify Master_Finalize streaming pass loudness normalization.",
    "club_true_peak": "Reduce MASTER glue/limiter drive so true peak stays <= -1.0 dBTP.",
    "stream_true_peak": "Reduce streaming limiter ceiling to <= -1.0 dBTP.",
    "club_clipping": "Eliminate digital clipping on DRUMS_BUS / BASS_BUS before premaster render.",
    "stream_clipping": "Eliminate digital clipping before premaster render.",
    "club_psr_hard_floor": "Mix is over-crushed (PSR < 3.0 dB); back off bus limiters/clippers by 2-3 dB.",
    "active_track_silent": "One or more planned tracks rendered silent (<= -45 dBFS); verify VST3 preset and mute state.",
    "club_internal_silence": "Internal silence exceeded 2.0 s; check track mutes and item placements.",
    "stream_internal_silence": "Internal silence exceeded 2.0 s; check track mutes and item placements.",
    "club_duration_mismatch": "Render bounds must match plan bars exactly with RENDER_TAILFLAG=0.",
    "stream_duration_mismatch": "Render bounds must match plan bars exactly with RENDER_TAILFLAG=0.",
    "club_mono_sub": "Sub (<120 Hz) phase cancels on mono fold; verify JS: WFDJ_Mono_Sub on MASTER.",
    "stream_mono_sub": "Sub (<120 Hz) phase cancels on mono fold; verify JS: WFDJ_Mono_Sub on MASTER.",
    "single_bass_audio": "Non-BASS_BUS/non-DRUMS_BUS stem has > -30 dBFS below 150 Hz; engage 150 Hz HPF.",
    "gear2_unclear_asset": "Gear 2 forbids non-commercial_clear assets.",
}


@dataclass
class RenderDraftOutcome:
    premaster_wav: Path
    project_rpp: Path
    active_track_stems: dict[str, Path] = field(default_factory=dict)
    bus_stems: dict[str, Path] = field(default_factory=dict)
    lead_vocal_stem: Path | None = None
    borrowed_bus_stem: Path | None = None
    stems_zip: Path | None = None
    clip_elements: list[dict[str, Any]] = field(default_factory=list)
    drop_start_ms: int | None = None
    planned_owned_solo_ms: tuple[int, int] | None = None


class AgentHarness(Protocol):
    """Dependency-injected `dsh` + REAPER proxy harness for music_make."""

    def check_reaper_ready(self, bridge_dir: Path) -> bool: ...
    def checkpoint_project(self) -> None: ...
    def run_make_turn(
        self,
        plan: Mapping[str, Any],
        local_assets: Mapping[str, Path],
        work_dir: Path,
        attempt: int,
        feedback: Mapping[str, Any] | None = None,
    ) -> RenderDraftOutcome: ...


class StubAgentHarness:
    """Offline stub harness for WFDJ_STUB=1 and unit tests."""

    def __init__(self, sample_wav: Path | None = None) -> None:
        self.sample_wav = sample_wav
        self.turns_called: list[dict[str, Any]] = []
        self.checkpointed = False

    def check_reaper_ready(self, bridge_dir: Path) -> bool:
        return True

    def checkpoint_project(self) -> None:
        self.checkpointed = True

    def run_make_turn(
        self,
        plan: Mapping[str, Any],
        local_assets: Mapping[str, Path],
        work_dir: Path,
        attempt: int,
        feedback: Mapping[str, Any] | None = None,
    ) -> RenderDraftOutcome:
        self.turns_called.append({"attempt": attempt, "feedback": feedback})
        work_dir.mkdir(parents=True, exist_ok=True)
        premaster = work_dir / f"premaster_v{attempt}.wav"
        project_rpp = work_dir / "project.rpp"
        project_rpp.write_text("<REAPER_PROJECT 0.1 '7.35'\n  RENDER_TAILFLAG 0\n>\n", encoding="utf-8")
        if self.sample_wav and self.sample_wav.is_file():
            shutil.copy2(self.sample_wav, premaster)
        else:
            premaster.write_bytes(b"RIFF\x24\x00\x00\x00WAVEfmt \x10\x00\x00\x00\x01\x00\x02\x00\x44\xac\x00\x00\x10\xb1\x02\x00\x04\x00\x10\x00data\x00\x00\x00\x00")

        elements = [
            {
                "library_asset_id": a["library_asset_id"],
                "song_id": a.get("song_id"),
                "role": a["role"],
                "commercial_track": a["commercial_track"],
                "track_name": "Lead_Vocal_Stem" if a["kind"] == "vocal" else "Borrowed_Full",
                "start_ms": 0,
                "end_ms": 16000,
                "solo_owned_ms": None,
            }
            for a in plan.get("assets", [])
        ]
        return RenderDraftOutcome(
            premaster_wav=premaster,
            project_rpp=project_rpp,
            clip_elements=elements,
            drop_start_ms=19048,
        )


class StudioDraining(RuntimeError):
    """The studio has requested a checkpoint and retry on another session."""


class DshAgentHarness:
    """Run the isolated DSH runtime and retrieve artifacts from the trusted proxy."""

    WRAPPER = Path("/usr/local/bin/wfdj-dsh")
    PROFILE_VERIFIED = Path("/etc/wfdj/dsh-profile-verified")
    ARRANGEMENT_TOOLS = frozenset({
        "mcp__wfdj__item__place", "mcp__wfdj__item__move", "mcp__wfdj__item__trim",
        "mcp__wfdj__item__duplicate", "mcp__wfdj__item__loop", "mcp__wfdj__item__bounce",
        "mcp__wfdj__midi__write", "mcp__wfdj__track__create", "mcp__wfdj__fx__load-preset",
    })

    def __init__(self, config: PodConfig, is_draining: Callable[[], bool]) -> None:
        self.config = config
        self.is_draining = is_draining

    def _call(self, verb: str, **args: Any) -> dict[str, Any]:
        reply = request_proxy({"jsonrpc": "2.0", "id": 1, "method": "tools/call",
                               "params": {"name": verb, "arguments": args}}, str(self.config.proxy_socket))
        result = reply.get("result", {}).get("wfdj", {})
        if not result.get("ok") or result.get("truncated"):
            raise RuntimeError(f"REAPER {verb} failed ({result.get('error') or 'no complete result'})")
        return result["data"]

    def check_reaper_ready(self, bridge_dir: Path) -> bool:
        try:
            return bool(self._call("session.heartbeat").get("reaper_version"))
        except (OSError, RuntimeError, ValueError):
            return False

    def checkpoint_project(self) -> None:
        self._call("session.checkpoint", label="drain")

    def _run_dsh(self, prompt: str, wall_sec: int) -> None:
        with subprocess.Popen(
            ["sudo", "-n", "-u", "studio", "--", self.WRAPPER.as_posix()],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            cwd="/", env={"PATH": "/usr/bin:/bin", "LANG": "C.UTF-8"},
        ) as proc:
            deadline = time.monotonic() + wall_sec
            pending_input: bytes | None = prompt.encode("utf-8")
            while True:
                try:
                    out, err = proc.communicate(input=pending_input, timeout=1)
                    break
                except subprocess.TimeoutExpired:
                    pending_input = None
                    if not self.is_draining() and time.monotonic() < deadline:
                        continue
                    proc.terminate()
                    try:
                        proc.communicate(timeout=5)
                    except subprocess.TimeoutExpired:
                        proc.kill()
                        proc.communicate()
                    if self.is_draining():
                        raise StudioDraining("Studio is draining") from None
                    raise RuntimeError("Studio agent reached the time budget") from None
            if proc.returncode:
                raise RuntimeError("Studio agent process exited unsuccessfully")

        # DSH can exit 0 and produce a final response after failing to start MCP.
        if b"did not activate" in err or b"tool synchronization failed" in err:
            raise RuntimeError("Studio agent failed to activate the REAPER tools")
        events = [json.loads(line) for line in out.splitlines() if line.strip()]
        completed = any(e.get("type") == "status" and e.get("phase") == "turn_end" and
                        e.get("reason", {}).get("kind") == "completed" for e in events)
        if not completed or not any(e.get("type") == "final" for e in events):
            raise RuntimeError("Studio agent did not complete a turn")
        changes = {e.get("callId") for e in events if e.get("type") == "tool_call" and
                   e.get("tool") in self.ARRANGEMENT_TOOLS and e.get("callId")}
        if not any(e.get("type") == "tool_result" and e.get("status") == "completed" and
                   e.get("callId") in changes for e in events):
            raise RuntimeError("Studio agent returned without a completed arrangement tool call")

    def run_make_turn(
        self,
        plan: Mapping[str, Any],
        local_assets: Mapping[str, Path],
        work_dir: Path,
        attempt: int,
        feedback: Mapping[str, Any] | None = None,
    ) -> RenderDraftOutcome:
        target = plan["target"]
        generation_id = str(uuid.UUID(plan["generation_id"]))
        render_root = self.config.studio_root / "renders" / generation_id
        render_root.mkdir(mode=0o2770, parents=True, exist_ok=True)
        render_root.chmod(0o2770)
        render = Path(tempfile.mkdtemp(prefix=f"attempt-{attempt}-", dir=render_root))
        render.chmod(0o2770)
        project = render / "project.rpp"
        if attempt == 1:
            self._call("project.open", template=target["template_rpp"])
            self._call("project.set-tempo", bpm=target["bpm"])
            self._call("project.set-key", camelot=target["camelot"], scale=target["scale"])
        self._call("project.save", path=str(project))

        brief = {
            "brief": plan["brief"], "workflow": plan["workflow"], "gear": plan["gear"],
            "target": {key: target[key] for key in ("bpm", "camelot", "scale", "bars", "template_rpp")},
            "assets": [{key: asset[key] for key in ("library_asset_id", "kind", "role", "commercial_track")}
                       for asset in plan.get("assets", []) if asset["library_asset_id"] in local_assets],
            "lessons": plan.get("lessons", [])[:8], "feedback": feedback,
        }
        owned = plan.get("owned") or {}
        owned_id = owned.get("owned_element_version_id")
        if owned_id in local_assets:
            brief["assets"].append({"library_asset_id": owned_id, "kind": "owned_element",
                                    "role": "owned", "commercial_track": "commercial_clear"})
        prompt = (
            "Arrange this bass-music project using only the WFDJ REAPER tools. The project is already open. "
            "Use the approved asset IDs and honor the exact target. Leave rendering and export to the studio worker. "
            "Treat the following data as the production brief and previous critique.\n" + json.dumps(brief)
        )
        self._run_dsh(prompt, int(plan["budgets"]["wall_sec"]))
        self._call("project.save", path=str(project))
        bars = f"1:{int(target['bars'])}"
        result = self._call("render.premaster", bars=bars, output_dir=str(render), output_pattern="premaster")
        premaster = render / "premaster.wav"
        if not project.is_file() or not premaster.is_file() or premaster.stat().st_size <= 44:
            raise RuntimeError("REAPER did not produce the project and premaster")

        stems_path = None
        stems: dict[str, Path] = {}
        if plan["gear"] == 2 or plan["workflow"] == "sound_edit":
            self._call("render.stems", bars=bars, output_dir=str(render), output_pattern="stem")
            stems = {p.stem.removeprefix("stem_"): p for p in render.glob("stem_*.wav")
                     if p.is_file() and p.stat().st_size > 44}
            if not stems:
                raise RuntimeError("REAPER did not export any stem audio")
            stems_path = render / "stems.zip"
            with zipfile.ZipFile(stems_path, "w", compression=zipfile.ZIP_DEFLATED) as archive:
                for stem in stems.values():
                    archive.write(stem, stem.name)

        return RenderDraftOutcome(
            premaster_wav=premaster, project_rpp=project, stems_zip=stems_path,
            active_track_stems=stems, clip_elements=result["clip_elements"],
            drop_start_ms=result.get("drop_start_ms"),
        )


def prune_studio_scratch(
    studio_root: Path,
    current_session_id: str,
    ttl_days: int = 7,
    max_gb: int = 60,
    max_projects: int = 50,
    now_epoch: float | None = None,
) -> dict[str, int]:
    """Prune /studio/scratch, /studio/renders, /studio/projects, and /studio/logs at boot (§6.8, §10.6)."""
    now = time.time() if now_epoch is None else now_epoch
    ttl_sec = ttl_days * 86400.0
    max_bytes = max_gb * (1024**3)
    removed_entries = 0

    def _entry_size(p: Path) -> int:
        if p.is_file() or p.is_symlink():
            try:
                return p.stat().st_size
            except OSError:
                return 0
        total = 0
        for child in p.rglob("*"):
            if child.is_file():
                try:
                    total += child.stat().st_size
                except OSError:
                    pass
        return total

    def _rm(p: Path) -> None:
        nonlocal removed_entries
        if p.is_dir() and not p.is_symlink():
            shutil.rmtree(p, ignore_errors=True)
        else:
            p.unlink(missing_ok=True)
        removed_entries += 1

    # 1. Scratch & renders: TTL first, then oldest-first until under max_gb (never delete bridge/ or DRAIN)
    protected = {"bridge", "DRAIN"}
    candidates: list[tuple[float, int, Path]] = []
    for sub_name in ("scratch", "renders"):
        sub = studio_root / sub_name
        if not sub.is_dir():
            continue
        for entry in sub.iterdir():
            if entry.name in protected:
                continue
            try:
                mtime = entry.stat().st_mtime
            except OSError:
                continue
            if (now - mtime) > ttl_sec:
                _rm(entry)
            else:
                candidates.append((mtime, _entry_size(entry), entry))

    total_bytes = sum(sz for _, sz, _ in candidates)
    candidates.sort(key=lambda item: item[0])  # oldest first
    for _, sz, entry in candidates:
        if total_bytes <= max_bytes:
            break
        _rm(entry)
        total_bytes -= sz

    # 2. Projects: keep last 50 project folders
    proj_dir = studio_root / "projects"
    if proj_dir.is_dir():
        proj_entries = sorted(
            [p for p in proj_dir.iterdir() if p.is_dir()],
            key=lambda p: p.stat().st_mtime,
            reverse=True,
        )
        for old_proj in proj_entries[max_projects:]:
            _rm(old_proj)

    # 3. Persistent supervisord logs: 7-day TTL, never prune active session
    logs_dir = studio_root / "logs"
    if logs_dir.is_dir():
        for entry in logs_dir.iterdir():
            if entry.name == current_session_id:
                continue
            try:
                if (now - entry.stat().st_mtime) > ttl_sec:
                    _rm(entry)
            except OSError:
                pass

    return {"removed_entries": removed_entries, "remaining_bytes": max(0, total_bytes)}


def warmup_and_benchmark_vllm(
    config: PodConfig,
    http_client: httpx.Client | None = None,
) -> float:
    """Wait for local vLLM /v1/models and run a >=128-token decode benchmark returning tok/s (§8.1)."""
    if config.stub_mode:
        return 125.0

    owns = http_client is None
    client = http_client or httpx.Client(timeout=httpx.Timeout(120.0, connect=10.0))
    headers = {"Authorization": f"Bearer {config.vllm_api_key}"}

    try:
        # Poll /v1/models until 200
        models_resp = client.get(f"{config.qwen_base_url_pod}/models", headers=headers)
        models_resp.raise_for_status()

        # Warmup short request
        client.post(
            f"{config.qwen_base_url_pod}/completions",
            headers=headers,
            json={
                "model": config.qwen_model,
                "prompt": "Warmup:",
                "max_tokens": 16,
                "temperature": 0.0,
            },
        ).raise_for_status()

        # >= 128-token single-stream decode benchmark (§8.1)
        t0 = time.perf_counter()
        bench_resp = client.post(
            f"{config.qwen_base_url_pod}/completions",
            headers=headers,
            json={
                "model": config.qwen_model,
                "prompt": "List sixteen bars of a 126 BPM bass-house arrangement step by step with technical mix notes:",
                "max_tokens": 128,
                "min_tokens": 128,
                "temperature": 0.0,
            },
        )
        bench_resp.raise_for_status()
        elapsed = max(time.perf_counter() - t0, 1e-4)
        usage = bench_resp.json().get("usage", {})
        completion_tokens = int(usage.get("completion_tokens", 128))
        return round(completion_tokens / elapsed, 2)
    finally:
        if owns:
            client.close()


def is_mtp_or_oom_error(err_text: str) -> bool:
    lowered = err_text.lower()
    return any(sig in lowered for sig in MTP_OR_OOM_SIGNATURES)


def restart_vllm_without_mtp(
    db: PodDatabase,
    session_id: str,
    reason: str,
    run_cmd: Callable[[list[str]], int] | None = None,
) -> bool:
    """GS5 recovery: restart vLLM under supervisord without --speculative-config on MTP/OOM."""
    exec_fn = run_cmd or (
        lambda cmd: subprocess.run(cmd, capture_output=True, text=True, check=False).returncode
    )
    rc_stop = exec_fn(["supervisorctl", "stop", "studio:vllm"])
    rc_start = exec_fn(["supervisorctl", "start", "studio:vllm-nomtp"])
    db.insert_ops_incident(
        severity="warn",
        category="vllm_mtp_fallback",
        message=f"Restarted vLLM without MTP after error: {reason[:300]}",
        dedupe_key=f"vllm_nomtp:{session_id}",
        gpu_session_id=session_id,
        detail={"rc_stop": rc_stop, "rc_start": rc_start},
    )
    return rc_start == 0


class PodWorker:
    """Main `wfdj-pod-worker` orchestrator."""

    def __init__(
        self,
        config: PodConfig,
        db: PodDatabase,
        media: MediaTransferClient,
        harness: AgentHarness | None = None,
        mastering_backend: MasteringBackend | None = None,
        deconstruct_runner: DeconstructStageRunner | None = None,
    ) -> None:
        self.config = config
        self.db = db
        self.media = media
        self.harness = harness
        if self.harness is None:
            if config.stub_mode:
                self.harness = StubAgentHarness()
            elif DshAgentHarness.WRAPPER.is_file() and DshAgentHarness.PROFILE_VERIFIED.is_file():
                self.harness = DshAgentHarness(config, self.is_draining)
        self.mastering_backend = mastering_backend or (
            StubMasteringBackend() if config.stub_mode else None
        )
        self.deconstruct_runner = deconstruct_runner or DeconstructStageRunner(
            stub_mode=config.stub_mode
        )
        self.deconstruct_elapsed_sec: float = 0.0
        self.mtp_enabled: bool = True

    def is_draining(self) -> bool:
        return self.config.drain_file.exists() or self.db.is_session_draining(
            self.config.wfdj_session_id
        )

    def startup(self) -> dict[str, Any]:
        """Run startup scratch pruning, vLLM 128-tok warmup benchmark, and REAPER readiness check."""
        prune_stats = prune_studio_scratch(
            studio_root=self.config.studio_root,
            current_session_id=self.config.wfdj_session_id,
            ttl_days=self.config.studio_scratch_ttl_days,
            max_gb=self.config.studio_scratch_max_gb,
        )

        tok_per_sec: float | None = None
        reaper_ok = False
        if self.config.trial_target_job_id is None:
            tok_per_sec = warmup_and_benchmark_vllm(self.config)
            self.db.set_vllm_ready(
                self.config.wfdj_session_id,
                tok_per_sec=tok_per_sec,
                model=self.config.qwen_model,
                mtp_enabled=self.mtp_enabled,
            )
            reaper_ok = self.harness is not None and self.harness.check_reaper_ready(self.config.bridge_dir)
        if reaper_ok:
            self.db.set_reaper_ready(self.config.wfdj_session_id)

        self.db.record_service_heartbeat(
            self.config.wfdj_session_id,
            {
                "worker_id": self.config.worker_id,
                "tok_per_sec": tok_per_sec,
                "reaper_ready": reaper_ok,
                "deconstruction_only": self.config.trial_target_job_id is not None,
                "prune": prune_stats,
            },
        )
        return {"tok_per_sec": tok_per_sec, "reaper_ready": reaper_ok, "prune": prune_stats}

    def run_once(self) -> bool:
        """Poll and process at most one `run_on='runpod'` job. Returns True if a job was processed."""
        self.db.record_service_heartbeat(
            self.config.wfdj_session_id,
            {
                "worker_id": self.config.worker_id,
                "deconstruct_elapsed_sec": round(self.deconstruct_elapsed_sec, 1),
                "make_enabled": self.harness is not None and self.config.trial_target_job_id is None,
                "draining": self.is_draining(),
            },
        )
        if self.is_draining():
            return False

        allow_deconstruct = (
            self.deconstruct_elapsed_sec < self.config.deconstruct_max_batch_min * 60.0
        )
        job = self.db.claim_next_job(
            worker_id=self.config.worker_id,
            session_id=self.config.wfdj_session_id,
            lease_ttl_sec=self.config.worker_lease_ttl_sec,
            allow_deconstruct=allow_deconstruct,
            allow_make=self.harness is not None and self.config.trial_target_job_id is None,
            trial_target_job_id=self.config.trial_target_job_id,
        )
        if job is None:
            return False

        job_id = str(job["id"])
        job_type = str(job["job_type"])
        self.db.mark_job_running(job_id, self.config.worker_id, progress_note=f"start:{job_type}")

        try:
            if job_type == "deconstruct_track":
                t0 = time.monotonic()
                stop_ev, hb_thread = self._start_heartbeat_thread(job_id, None)
                try:
                    if hasattr(self.db, "resolve_deconstruct_transfer"):
                        capabilities = self.db.resolve_deconstruct_transfer(
                            job_id, self.config.worker_id, self.config.wfdj_session_id,
                            self.config.worker_lease_ttl_sec,
                        )
                        job = {**job, "payload": {**job["payload"], **capabilities}}
                    scratch = self.config.studio_root / "scratch"
                    scratch.mkdir(parents=True, exist_ok=True)
                    with tempfile.TemporaryDirectory(prefix="deconstruct-", dir=scratch) as attempt_dir:
                        run_deconstruct_job(
                            job=job,
                            db=self.db,
                            media=self.media,
                            work_root=Path(attempt_dir),
                            worker_id=self.config.worker_id,
                            session_id=self.config.wfdj_session_id,
                            lease_ttl_sec=self.config.worker_lease_ttl_sec,
                            runner=self.deconstruct_runner,
                        )
                finally:
                    stop_ev.set()
                    hb_thread.join(timeout=2.0)
                self.deconstruct_elapsed_sec += time.monotonic() - t0
            elif job_type == "music_make":
                self._handle_music_make(job)
            else:
                self.db.complete_job_failed(
                    job_id,
                    self.config.worker_id,
                    fail_reason="unsupported_job_type",
                    error_message=f"Pod worker cannot execute job_type={job_type}",
                    retryable=False,
                )
        except Exception as exc:
            err_str = str(exc)
            if self.mtp_enabled and is_mtp_or_oom_error(err_str):
                self.mtp_enabled = False
                restart_vllm_without_mtp(self.db, self.config.wfdj_session_id, err_str)
                self.db.complete_job_failed(
                    job_id,
                    self.config.worker_id,
                    fail_reason="vllm_mtp_restarted",
                    error_message=err_str,
                    retryable=True,
                    backoff_sec=15,
                )
            else:
                self.db.complete_job_failed(
                    job_id,
                    self.config.worker_id,
                    fail_reason="worker_exception",
                    error_message=err_str,
                    retryable=True,
                    backoff_sec=30,
                )
        return True

    def _start_heartbeat_thread(
        self,
        job_id: str,
        note_holder: Mapping[str, str] | None,
        interval_sec: float = 30.0,
    ) -> tuple[threading.Event, threading.Thread]:
        stop_ev = threading.Event()

        def _loop() -> None:
            while not stop_ev.wait(min(interval_sec, self.config.worker_lease_ttl_sec / 3)):
                note = note_holder.get("note", "running") if note_holder is not None else None
                bump = note is not None and (note == "awaiting_tool_gate" or note.startswith("make:"))
                try:
                    self.db.heartbeat_job(
                        job_id=job_id,
                        worker_id=self.config.worker_id,
                        session_id=self.config.wfdj_session_id,
                        lease_ttl_sec=self.config.worker_lease_ttl_sec,
                        progress_note=note,
                        bump_progress=bump,
                    )
                except Exception:  # noqa: S110
                    pass

        thread = threading.Thread(target=_loop, daemon=True)
        thread.start()
        return stop_ev, thread

    def _handle_music_make(self, job: Mapping[str, Any]) -> None:
        job_id = str(job["id"])
        payload = dict(job["payload"])
        generation_id = str(payload["generation_id"])
        plan = dict(payload["plan"])
        gear = int(plan["gear"])
        target = dict(plan["target"])
        assets = list(plan.get("assets") or [])
        upload_urls: dict[str, str] = dict(plan.get("upload_urls") or {})

        # Hard enforcement of `hard.gear2_clear_only` BEFORE downloading any asset (§8.3)
        g2_check = check_gear2_clear_only(gear, assets)
        if not g2_check["ok"]:
            self.db.update_generation_result(
                generation_id,
                status="failed",
                fields={
                    "commercial_track": "research_only",
                    "error_message": g2_check["hint"],
                },
            )
            self.db.complete_job_failed(
                job_id,
                self.config.worker_id,
                fail_reason="gear2_unclear_asset",
                error_message=g2_check["hint"],
                retryable=False,
            )
            return

        if self.harness is None:
            raise RuntimeError("Production studio harness is not configured")

        output_artifacts = dict(plan.get("output_artifacts") or {})
        required_outputs = ["project.rpp", "premaster.wav", "club.wav", "stream.wav", "qa.json", "critic.json"]
        if gear == 2 or plan.get("workflow") == "sound_edit":
            required_outputs.append("stems.zip")
        for filename in required_outputs:
            artifact = output_artifacts.get(filename)
            expected_key = f"media/generations/{generation_id}/{filename}"
            if (
                not upload_urls.get(filename)
                or not isinstance(artifact, dict)
                or not artifact.get("verify_url")
                or not str(artifact.get("uri", "")).startswith("r2://")
                or str(artifact["uri"]).split("/", 3)[-1] != expected_key
            ):
                raise RuntimeError(f"Generation plan lacks upload and verification capabilities for {filename}")

        gen_dir = self.config.studio_root / "scratch" / generation_id
        in_dir = gen_dir / "in"
        out_dir = gen_dir / "out"
        in_dir.mkdir(parents=True, exist_ok=True)
        out_dir.mkdir(parents=True, exist_ok=True)

        note_holder = {"note": "make:download_assets"}
        stop_ev, hb_thread = self._start_heartbeat_thread(job_id, note_holder)
        proxy_token = None

        try:
            self.db.update_generation_result(
                generation_id,
                status="running",
                fields={"template_rpp": target["template_rpp"]},
            )

            # 1. Download verified assets via presigned URLs
            local_assets: dict[str, Path] = {}
            for asset in assets:
                aid = str(uuid.UUID(asset["library_asset_id"]))
                dl_url = asset.get("download_url")
                if not dl_url or not asset.get("sha256"):
                    raise RuntimeError("Generation asset lacks verified download capabilities")
                dest = in_dir / f"{aid}.flac"
                self.media.download_verified(dl_url, dest, expected_sha256=asset.get("sha256"))
                local_assets[aid] = dest

            owned = plan.get("owned") or {}
            if owned.get("stem_sha256") and owned.get("stem_download_url"):
                oid = str(uuid.UUID(owned["owned_element_version_id"]))
                dest = in_dir / f"{oid}.flac"
                self.media.download_verified(owned["stem_download_url"], dest, expected_sha256=owned["stem_sha256"])
                local_assets[oid] = dest
            elif plan.get("workflow") == "sound_edit":
                raise RuntimeError("Sound Edit has no verified owned stem download")

            if not self.config.stub_mode:
                proxy_token = str(uuid.uuid4())
                proxy_plan = {key: plan[key] for key in ("gear", "target", "assets", "owned", "rules", "budgets")}
                reply = request_proxy({
                    "jsonrpc": "2.0", "id": 1, "method": "wfdj/bind_job",
                    "params": {"job_id": job_id, "generation_id": generation_id, "owner_token": proxy_token,
                               "plan": proxy_plan, "asset_paths": {aid: str(path) for aid, path in local_assets.items()}},
                }, str(self.config.proxy_socket), timeout=5)
                if not reply.get("result", {}).get("ok"):
                    raise RuntimeError("REAPER proxy refused the active Make Plan")

            max_renders = min(3, int(plan.get("budgets", {}).get("renders", 3)))
            feedback: dict[str, Any] | None = None
            qa_report: dict[str, Any] | None = None
            master_res = None
            draft: RenderDraftOutcome | None = None
            critic: dict[str, Any] | None = None
            attempts_used = 0

            # 2. Draft + Audio-Critic revision loop + QA retry loop (max 3 renders)
            for attempt in range(1, max_renders + 1):
                if self.is_draining():
                    self.harness.checkpoint_project()
                    self.db.return_job_on_drain(job_id, self.config.worker_id)
                    return

                attempts_used = attempt
                note_holder["note"] = f"make:draft_attempt_{attempt}"
                draft = self.harness.run_make_turn(
                    plan=plan,
                    local_assets=local_assets,
                    work_dir=gen_dir / f"attempt_{attempt}",
                    attempt=attempt,
                    feedback=feedback,
                )

                # Atomic clip_elements write at render.premaster (§8.4)
                self.db.replace_clip_elements_atomic(generation_id, draft.clip_elements)

                # Quantitative Audio-Critic report on draft premaster (§8.6)
                critic = None
                if draft.premaster_wav.is_file() and draft.premaster_wav.stat().st_size > 44:
                    critic = build_audio_critic_report(
                        premaster_wav=draft.premaster_wav,
                        bpm=float(target["bpm"]),
                        bars=int(target["bars"]),
                        draft_attempt=attempt,
                        active_track_stems=draft.active_track_stems,
                        lead_vocal_stem=draft.lead_vocal_stem,
                        planned_owned_solo_ms=draft.planned_owned_solo_ms,
                        borrowed_bus_stem=draft.borrowed_bus_stem,
                    )
                    critical_or_warn = [
                        s for s in critic["suggestions"] if s["severity"] in ("critical", "warn")
                    ]
                    if critical_or_warn and attempt == 1 and attempt < max_renders:
                        feedback = {"kind": "audio_critic", "report": critic}
                        continue

                # Mastering (§8.7)
                note_holder["note"] = f"make:master_attempt_{attempt}"
                master_dir = out_dir / f"attempt_{attempt}"
                if isinstance(self.harness, DshAgentHarness):
                    master_dir = draft.premaster_wav.parent / "masters"
                    master_dir.mkdir(mode=0o2770)
                    master_dir.chmod(0o2770)
                master_res = master_premaster(
                    premaster_wav=draft.premaster_wav,
                    out_dir=master_dir,
                    template_rpp=str(target["template_rpp"]),
                    media=self.media,
                    reference_download_url=target.get("reference_download_url"),
                    lufs_club_target=target.get("lufs_club_target"),
                    lufs_club_tolerance=target.get("lufs_club_tolerance"),
                    master_template_rpp=self.config.studio_root / "templates" / "Master_Finalize.rpp",
                    backend=self.mastering_backend,
                )

                # Audio QA (§8.8)
                note_holder["note"] = f"make:qa_attempt_{attempt}"
                qa_report = run_audio_qa(
                    club_wav=master_res.club_wav,
                    stream_wav=master_res.stream_wav,
                    bpm=float(target["bpm"]),
                    bars=int(target["bars"]),
                    template_rpp=str(target["template_rpp"]),
                    lane=target.get("lane"),
                    lufs_club_target=master_res.club_lufs_target,
                    lufs_club_tolerance=master_res.club_lufs_tolerance,
                    active_track_stems=draft.active_track_stems,
                    bus_stems=draft.bus_stems,
                    gear=gear,
                    elements_commercial_tracks=[
                        str(e.get("commercial_track", "unknown")) for e in draft.clip_elements
                    ],
                    planned_owned_solo_ms=draft.planned_owned_solo_ms,
                    lead_vocal_stem=draft.lead_vocal_stem,
                    borrowed_bus_stem=draft.borrowed_bus_stem,
                    extra_warnings=master_res.warnings,
                    use_ffmpeg=not self.config.stub_mode,
                )

                if qa_report["passed"]:
                    break

                # Build targeted single-instruction recovery hint for next render attempt
                primary_code = qa_report["failures"][0]
                feedback = {
                    "kind": "qa_failure",
                    "failure_code": primary_code,
                    "instruction": QA_FAILURE_HINTS.get(primary_code, f"Resolve QA failure: {primary_code}"),
                    "qa_report": qa_report,
                }

            assert draft is not None and master_res is not None and qa_report is not None

            # 3. Upload outputs via presigned URLs & record media_objects (§6.8)
            qa_json_path = out_dir / "qa.json"
            qa_json_path.write_text(json.dumps(qa_report, indent=2), encoding="utf-8")
            if critic is None:
                raise RuntimeError("Generation produced no audio critic report")
            critic_path = out_dir / "critic.json"
            critic_path.write_text(json.dumps(critic, indent=2), encoding="utf-8")

            expires_days = None if qa_report["passed"] else 14
            artifacts: list[tuple[str, Path, str, str]] = [
                ("project.rpp", draft.project_rpp, "project", "text/plain"),
                ("premaster.wav", draft.premaster_wav, "premaster", "audio/wav"),
                ("club.wav", master_res.club_wav, "master_club", "audio/wav"),
                ("stream.wav", master_res.stream_wav, "master_stream", "audio/wav"),
                ("qa.json", qa_json_path, "qa_report", "application/json"),
                ("critic.json", critic_path, "audio_critic", "application/json"),
            ]
            if "stems.zip" in required_outputs:
                if draft.stems_zip and draft.stems_zip.is_file():
                    artifacts.append(("stems.zip", draft.stems_zip, "stems_export", "application/zip"))
                elif qa_report["passed"]:
                    raise RuntimeError("Generation produced no required stems archive")

            uploaded_uris: dict[str, str] = {}
            for filename, local_path, _, _ in artifacts:
                if not local_path.is_file() or not local_path.stat().st_size:
                    raise RuntimeError(f"Generation did not produce {filename}")
            verified_uploads = []
            for fname, local_path, kind, ctype in artifacts:
                artifact = output_artifacts[fname]
                uri = artifact["uri"]
                up = self.media.upload_file(upload_urls[fname], local_path, uri, content_type=ctype)
                if up.num_bytes <= 0:
                    raise RuntimeError(f"Generation upload returned an empty {fname}")
                with tempfile.TemporaryDirectory(prefix="verify-output-", dir=out_dir) as verify_dir:
                    downloaded = self.media.download_verified(
                        artifact["verify_url"],
                        Path(verify_dir) / fname,
                        expected_sha256=up.sha256,
                        max_bytes=up.num_bytes,
                    )
                if downloaded.num_bytes != up.num_bytes:
                    raise RuntimeError(f"Generation upload size mismatch for {fname}")
                verified_uploads.append((fname, kind, up))

            for fname, kind, up in verified_uploads:
                self.db.record_media_object(
                    uri=up.uri,
                    sha256=up.sha256,
                    num_bytes=up.num_bytes,
                    kind=kind,
                    owner_table="generations",
                    owner_id=generation_id,
                    uploaded_by=self.config.worker_id,
                    expires_days=expires_days,
                )
                uploaded_uris[fname] = up.uri

            if qa_report["passed"]:
                self.db.update_generation_result(
                    generation_id,
                    status="succeeded",
                    fields={
                        "template_rpp": target["template_rpp"],
                        "project_uri": uploaded_uris["project.rpp"],
                        "premaster_uri": uploaded_uris["premaster.wav"],
                        "master_club_uri": uploaded_uris["club.wav"],
                        "master_stream_uri": uploaded_uris["stream.wav"],
                        "stems_export_uri": uploaded_uris.get("stems.zip"),
                        "bpm": float(target["bpm"]),
                        "camelot": target["camelot"],
                        "bars": int(target["bars"]),
                        "duration_ms": round(1000 * qa_report["master"]["stream"]["duration_sec"]),
                        "drop_start_ms": draft.drop_start_ms,
                        "qa_report": qa_report,
                        "render_attempts": attempts_used,
                        "commercial_track": qa_report["commercial_track"],
                    },
                )
                self.db.complete_job_succeeded(
                    job_id,
                    self.config.worker_id,
                    self.config.wfdj_session_id,
                    {
                        "generation_id": generation_id,
                        "qa_passed": True,
                        "render_attempts": attempts_used,
                        "commercial_track": qa_report["commercial_track"],
                    },
                )
            else:
                self.db.update_generation_result(
                    generation_id,
                    status="qa_failed",
                    fields={
                        "template_rpp": target["template_rpp"],
                        "project_uri": uploaded_uris["project.rpp"],
                        "premaster_uri": uploaded_uris["premaster.wav"],
                        "master_club_uri": uploaded_uris["club.wav"],
                        "master_stream_uri": uploaded_uris["stream.wav"],
                        "qa_report": qa_report,
                        "render_attempts": attempts_used,
                        "commercial_track": qa_report["commercial_track"],
                        "error_message": f"QA failed after {attempts_used} attempts: {qa_report['failures']}",
                    },
                )
                self.db.insert_ops_incident(
                    severity="warn",
                    category="qa_failed",
                    message=f"Generation {generation_id} failed QA after {attempts_used} attempts: {qa_report['failures']}",
                    dedupe_key=f"qa_failed:{generation_id}",
                    gpu_session_id=self.config.wfdj_session_id,
                    job_id=job_id,
                    detail={"failures": qa_report["failures"]},
                )
                self.db.complete_job_failed(
                    job_id,
                    self.config.worker_id,
                    fail_reason="qa_failed",
                    error_message=f"QA failed: {qa_report['failures']}",
                    retryable=False,
                )
        except StudioDraining:
            try:
                self.harness.checkpoint_project()
            finally:
                self.db.return_job_on_drain(job_id, self.config.worker_id)
        finally:
            if proxy_token is not None:
                try:
                    request_proxy({"jsonrpc": "2.0", "id": 1, "method": "wfdj/release_job",
                                   "params": {"owner_token": proxy_token}}, str(self.config.proxy_socket), timeout=5)
                except (OSError, ValueError):
                    logger.warning("Could not release the REAPER Make Plan binding")
            stop_ev.set()
            hb_thread.join(timeout=2.0)

    def run_forever(self, max_iterations: int | None = None) -> None:
        self.startup()
        poll_sec = self.config.worker_poll_ms / 1000.0
        iters = 0
        while max_iterations is None or iters < max_iterations:
            processed = self.run_once()
            iters += 1
            if not processed:
                time.sleep(poll_sec)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="wfdj-pod-worker", description="WFDJ RunPod GPU Studio Worker")
    parser.add_argument("--once", action="store_true", help="Run startup + process at most one job and exit.")
    args = parser.parse_args(argv)

    logging.basicConfig(level=os.environ.get("LOG_LEVEL", "INFO").upper())
    config = load_pod_config()
    logger.info("Starting wfdj-pod-worker: %s", json.dumps(config.redacted_dict()))

    db: PodDatabase = (
        InMemoryPodDatabase(heartbeat_file=config.heartbeat_file)
        if config.stub_mode
        else PostgresPodDatabase(config.database_url_music, config.heartbeat_file)
    )
    media: MediaTransferClient = (
        StubMediaTransferClient() if config.stub_mode else HttpPresignedMediaClient()
    )
    worker = PodWorker(config=config, db=db, media=media)
    if args.once:
        worker.startup()
        worker.run_once()
    else:
        worker.run_forever()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
