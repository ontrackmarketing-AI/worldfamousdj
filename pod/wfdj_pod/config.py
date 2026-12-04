"""Strict configuration loader for WFDJ pod services (WFDJ-PRD.md v2.1 §18)."""

from __future__ import annotations

import os
import uuid
from collections.abc import Mapping
from pathlib import Path
from typing import Any

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

DEFAULT_STUB_SESSION_ID = "00000000-0000-4000-8000-000000000001"


class PodConfig(BaseModel):
    """Validated runtime configuration for wfdj-pod-worker and pod tools."""

    model_config = ConfigDict(extra="ignore", frozen=True)

    stub_mode: bool = False
    database_url_music: str = ""
    wfdj_session_id: str = ""
    trial_target_job_id: str | None = None
    vllm_api_key: str = ""
    qwen_base_url_pod: str = "http://127.0.0.1:8000/v1"
    qwen_model: str = "Qwen/Qwen3.8-27B-FP8"
    qwen_max_model_len: int = Field(default=262144, ge=4096)
    qwen_gpu_memory_utilization: float = Field(default=0.80, gt=0.1, le=0.98)
    qwen_mtp_tokens: int = Field(default=3, ge=0, le=8)

    deconstruct_max_batch_min: int = Field(default=45, ge=1, le=240)
    studio_scratch_max_gb: int = Field(default=60, ge=1, le=500)
    studio_scratch_ttl_days: int = Field(default=7, ge=1, le=90)
    studio_root: Path = Path("/studio")
    heartbeat_file: Path = Path("/run/wfdj/heartbeat/last_neon_heartbeat")
    drain_file: Path = Path("/studio/scratch/DRAIN")
    bridge_dir: Path = Path("/studio/scratch/bridge")
    proxy_socket: Path = Path("/run/wfdj-proxy/mcp.sock")
    versions_lock_path: Path = Path("/opt/studio/versions.lock")

    worker_id: str = ""
    worker_poll_ms: int = Field(default=2000, ge=100, le=60000)
    worker_lease_ttl_sec: int = Field(default=120, ge=30, le=900)
    log_level: str = "info"
    tz: str = "America/Chicago"

    @field_validator("qwen_base_url_pod")
    @classmethod
    def _validate_vllm_url(cls, value: str) -> str:
        cleaned = value.strip().rstrip("/")
        if not (cleaned.startswith("http://127.0.0.1:") or cleaned.startswith("http://localhost:")):
            raise ValueError(
                "QWEN_BASE_URL_POD must bind to localhost/127.0.0.1 only (WFDJ-PRD §4.4)"
            )
        return cleaned

    @field_validator("trial_target_job_id")
    @classmethod
    def _validate_trial_target(cls, value: str | None) -> str | None:
        return str(uuid.UUID(value)) if value else None

    @model_validator(mode="after")
    def _validate_required_non_stub(self) -> PodConfig:
        session_id = self.wfdj_session_id.strip()
        if not session_id:
            if self.stub_mode:
                object.__setattr__(self, "wfdj_session_id", DEFAULT_STUB_SESSION_ID)
            else:
                raise ValueError("WFDJ_SESSION_ID is required when WFDJ_STUB != 1")

        if not self.stub_mode:
            if not self.database_url_music.strip():
                raise ValueError("DATABASE_URL_MUSIC is required when WFDJ_STUB != 1")
            if not self.vllm_api_key.strip():
                raise ValueError("VLLM_API_KEY is required when WFDJ_STUB != 1")

        if not self.worker_id.strip():
            sid = self.wfdj_session_id or DEFAULT_STUB_SESSION_ID
            object.__setattr__(self, "worker_id", f"pod-{sid[:8]}")
        return self

    def redacted_dict(self) -> dict[str, Any]:
        """Return safe config dictionary with secrets redacted for structured logs."""
        data = self.model_dump(mode="json")
        if data.get("database_url_music"):
            data["database_url_music"] = "***REDACTED***"
        if data.get("vllm_api_key"):
            data["vllm_api_key"] = "***REDACTED***"
        return data


def _parse_bool(raw: str | None) -> bool:
    if raw is None:
        return False
    return raw.strip().lower() in {"1", "true", "yes", "on"}


def load_pod_config(env: Mapping[str, str] | None = None) -> PodConfig:
    """Load and validate PodConfig from environment variables (strictly rejects missing secrets)."""
    source = os.environ if env is None else env
    stub_mode = _parse_bool(source.get("WFDJ_STUB"))
    studio_root = Path(source.get("STUDIO_ROOT", "/studio"))

    return PodConfig(
        stub_mode=stub_mode,
        database_url_music=source.get("DATABASE_URL_MUSIC", ""),
        wfdj_session_id=source.get("WFDJ_SESSION_ID", ""),
        trial_target_job_id=source.get("WFDJ_TRIAL_JOB_ID") or None,
        vllm_api_key=source.get("VLLM_API_KEY", ""),
        qwen_base_url_pod=source.get("QWEN_BASE_URL_POD", "http://127.0.0.1:8000/v1"),
        qwen_model=source.get("QWEN_MODEL", "Qwen/Qwen3.8-27B-FP8"),
        qwen_max_model_len=int(source.get("QWEN_MAX_MODEL_LEN", "262144")),
        qwen_gpu_memory_utilization=float(source.get("QWEN_GPU_MEMORY_UTILIZATION", "0.80")),
        qwen_mtp_tokens=int(source.get("QWEN_MTP_TOKENS", "3")),
        deconstruct_max_batch_min=int(source.get("DECONSTRUCT_MAX_BATCH_MIN", "45")),
        studio_scratch_max_gb=int(source.get("STUDIO_SCRATCH_MAX_GB", "60")),
        studio_scratch_ttl_days=int(source.get("STUDIO_SCRATCH_TTL_DAYS", "7")),
        studio_root=studio_root,
        heartbeat_file=Path(source.get("WFDJ_HEARTBEAT_FILE", "/run/wfdj/heartbeat/last_neon_heartbeat")),
        drain_file=Path(source.get("WFDJ_DRAIN_FILE", str(studio_root / "scratch" / "DRAIN"))),
        bridge_dir=Path(source.get("WFDJ_BRIDGE_DIR", str(studio_root / "scratch" / "bridge"))),
        proxy_socket=Path(source.get("WFDJ_PROXY_SOCKET", "/run/wfdj-proxy/mcp.sock")),
        versions_lock_path=Path(source.get("WFDJ_VERSIONS_LOCK", "/opt/studio/versions.lock")),
        worker_id=source.get("WORKER_ID", ""),
        worker_poll_ms=int(source.get("WORKER_POLL_MS", "2000")),
        worker_lease_ttl_sec=int(source.get("WORKER_LEASE_TTL_SEC", "120")),
        log_level=source.get("LOG_LEVEL", "info"),
        tz=source.get("TZ", "America/Chicago"),
    )


def parse_versions_lock(path: Path | None = None) -> dict[str, str]:
    """Parse pod/versions.lock key=value pins for qa_report.versions and diagnostics."""
    candidates: list[Path] = []
    if path is not None:
        candidates.append(path)
    candidates.extend(
        [
            Path("/opt/studio/versions.lock"),
            Path(__file__).resolve().parent.parent / "versions.lock",
        ]
    )
    for candidate in candidates:
        if candidate.is_file():
            result: dict[str, str] = {}
            for raw_line in candidate.read_text(encoding="utf-8").splitlines():
                line = raw_line.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                key, value = line.split("=", 1)
                result[key.strip()] = value.strip().strip('"').strip("'")
            return result
    return {}
