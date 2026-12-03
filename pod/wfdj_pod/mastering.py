"""Bass-music mastering pipeline (WFDJ-PRD.md v2.1 §8.7).

Pipeline order:
1. Download genre reference WAV from presigned R2 URL (never baked into Docker image).
   Missing reference skips step 2 and records warning `mastering_no_reference`.
2. Spectral/RMS tone match via `matchering` 2.x with `use_limiter=False, normalize=False`
   (24-bit PCM WAV).
3. Offline REAPER render of `/studio/templates/Master_Finalize.rpp` (`RENDER_TAILFLAG=0` forced):
   - Pass 1 (`club.wav`): soft-clipper engaged + LSP Limiter / ReaLimit (-1.0 dBTP) +
     REAPER RENDER_NORMALIZE to per-lane club LUFS:
       * BassHouse_126.rpp -> -7.5 LUFS-I (±1.0)
       * Dubstep_140.rpp   -> -6.5 LUFS-I (±1.0)
       * TechHouse_126.rpp -> -8.8 LUFS-I (±1.0)
       * OpenFormat_Mashup.rpp -> -8.0 LUFS-I (±1.0)
   - Pass 2 (`stream.wav`): soft-clipper bypassed, -14.0 LUFS-I, -1.0 dBTP.
"""

from __future__ import annotations

import shutil
import subprocess
from dataclasses import dataclass, field
from pathlib import Path
from typing import Protocol

from wfdj_pod.media import MediaTransferClient

LANE_CLUB_LUFS_TARGETS: dict[str, tuple[float, float]] = {
    "BassHouse_126.rpp": (-7.5, 1.0),
    "Dubstep_140.rpp": (-6.5, 1.0),
    "TechHouse_126.rpp": (-8.8, 1.0),
    "OpenFormat_Mashup.rpp": (-8.0, 1.0),
}
STREAM_LUFS_TARGET = -14.0
TRUE_PEAK_CEILING_DBTP = -1.0


@dataclass(frozen=True)
class MasteringResult:
    club_wav: Path
    stream_wav: Path
    tone_matched_wav: Path
    club_lufs_target: float
    club_lufs_tolerance: float
    stream_lufs_target: float = STREAM_LUFS_TARGET
    warnings: list[str] = field(default_factory=list)


class MasteringBackend(Protocol):
    """Dependency-injected backend for Matchering + REAPER Master_Finalize offline render."""

    def tone_match(self, premaster_wav: Path, reference_wav: Path, out_wav: Path) -> Path: ...

    def render_master_finalize(
        self,
        input_wav: Path,
        out_wav: Path,
        target_lufs: float,
        true_peak_dbtp: float,
        enable_soft_clipper: bool,
        master_template_rpp: Path,
    ) -> Path: ...


def resolve_club_lufs_target(
    template_rpp: str,
    override_target: float | None = None,
    override_tolerance: float | None = None,
) -> tuple[float, float]:
    """Resolve per-lane club LUFS-I target and tolerance from template name + optional overrides."""
    base_name = Path(template_rpp).name
    default_target, default_tol = LANE_CLUB_LUFS_TARGETS.get(base_name, (-8.0, 1.0))
    target = default_target if override_target is None else float(override_target)
    tol = default_tol if override_tolerance is None else float(override_tolerance)
    return target, tol


class ProductionMasteringBackend:
    """Real Matchering 2.x + REAPER offline Master_Finalize.rpp renderer."""

    def __init__(self, renderer: str = "/usr/local/bin/wfdj-master-reaper") -> None:
        self._renderer = renderer

    def tone_match(self, premaster_wav: Path, reference_wav: Path, out_wav: Path) -> Path:
        import matchering as mg

        out_wav.parent.mkdir(parents=True, exist_ok=True)
        mg.process(
            target=str(premaster_wav),
            reference=str(reference_wav),
            results=[
                mg.Result(
                    str(out_wav),
                    subtype="PCM_24",
                    use_limiter=False,
                    normalize=False,
                )
            ],
        )
        return out_wav

    def render_master_finalize(
        self,
        input_wav: Path,
        out_wav: Path,
        target_lufs: float,
        true_peak_dbtp: float,
        enable_soft_clipper: bool,
        master_template_rpp: Path,
    ) -> Path:
        """Render Master_Finalize.rpp offline with RENDER_TAILFLAG=0 and RENDER_NORMALIZE LUFS-I."""
        from wfdj_pod.audio_qa import read_wav

        out_wav.parent.mkdir(parents=True, exist_ok=True)
        if not master_template_rpp.is_file():
            raise FileNotFoundError(f"Master template not found: {master_template_rpp}")

        work_rpp = out_wav.with_suffix(".finalize.rpp")
        rpp_text = master_template_rpp.read_text(encoding="utf-8")
        out_wav = out_wav.resolve()
        source = str(input_wav.resolve())
        for value in (source, str(out_wav.parent), out_wav.stem):
            if any(char in value for char in ('"', "\r", "\n")):
                raise ValueError("Unsafe mastering project path")
        substitutions = {
            "WFDJ_PREMASTER_WAV": source,
            "WFDJ_PREMASTER_DURATION": f"{read_wav(input_wav).duration_sec:.9f}",
            "WFDJ_OUTPUT_DIR": str(out_wav.parent),
            "WFDJ_OUTPUT_NAME": out_wav.stem,
            "WFDJ_TARGET_LUFS": f"{target_lufs:.2f}",
            "WFDJ_TRUE_PEAK_DBTP": f"{true_peak_dbtp:.2f}",
            "WFDJ_CLIPPER_BYPASS": "0" if enable_soft_clipper else "1",
        }
        for key, value in substitutions.items():
            marker = "{{" + key + "}}"
            if marker not in rpp_text:
                raise ValueError(f"Mastering template has no {key} field")
            rpp_text = rpp_text.replace(marker, value)
        work_rpp.write_text(rpp_text, encoding="utf-8")

        proc = subprocess.run(
            ["sudo", "-n", "-u", "reaperd", "--", self._renderer],
            input=str(work_rpp.resolve()) + "\n",
            capture_output=True,
            text=True,
            timeout=180,
            check=False,
            env={"PATH": "/usr/bin:/bin", "LANG": "C.UTF-8"},
        )
        if proc.returncode != 0 or not out_wav.is_file() or out_wav.stat().st_size <= 44:
            raise RuntimeError(
                f"REAPER Master_Finalize did not produce audio (exit {proc.returncode})"
            )
        return out_wav


class StubMasteringBackend:
    """Offline stub backend for WFDJ_STUB=1 and unit tests (copies premaster cleanly)."""

    def __init__(self) -> None:
        self.calls: list[dict[str, object]] = []

    def tone_match(self, premaster_wav: Path, reference_wav: Path, out_wav: Path) -> Path:
        out_wav.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(premaster_wav, out_wav)
        self.calls.append(
            {"stage": "tone_match", "premaster": str(premaster_wav), "reference": str(reference_wav)}
        )
        return out_wav

    def render_master_finalize(
        self,
        input_wav: Path,
        out_wav: Path,
        target_lufs: float,
        true_peak_dbtp: float,
        enable_soft_clipper: bool,
        master_template_rpp: Path,
    ) -> Path:
        out_wav.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(input_wav, out_wav)
        self.calls.append(
            {
                "stage": "render_master_finalize",
                "out": str(out_wav),
                "target_lufs": target_lufs,
                "true_peak_dbtp": true_peak_dbtp,
                "enable_soft_clipper": enable_soft_clipper,
                "render_tailflag": 0,
            }
        )
        return out_wav


def master_premaster(
    premaster_wav: Path,
    out_dir: Path,
    template_rpp: str,
    media: MediaTransferClient,
    reference_download_url: str | None = None,
    reference_sha256: str | None = None,
    lufs_club_target: float | None = None,
    lufs_club_tolerance: float | None = None,
    master_template_rpp: Path = Path("/studio/templates/Master_Finalize.rpp"),
    backend: MasteringBackend | None = None,
) -> MasteringResult:
    """Run full §8.7 mastering chain producing `club.wav` and `stream.wav`."""
    out_dir.mkdir(parents=True, exist_ok=True)
    club_target, club_tol = resolve_club_lufs_target(
        template_rpp, lufs_club_target, lufs_club_tolerance
    )
    engine = backend or ProductionMasteringBackend()
    warnings: list[str] = []

    # Step 1 & 2: Reference download + Matchering (use_limiter=False)
    tone_matched = out_dir / "tone_matched.wav"
    if reference_download_url:
        ref_local = out_dir / "reference.wav"
        try:
            media.download_verified(
                reference_download_url, ref_local, expected_sha256=reference_sha256
            )
            engine.tone_match(premaster_wav, ref_local, tone_matched)
        except Exception:
            warnings.append("mastering_no_reference")
            shutil.copy2(premaster_wav, tone_matched)
    else:
        warnings.append("mastering_no_reference")
        shutil.copy2(premaster_wav, tone_matched)

    # Step 3a: Club master (soft-clipper ON, per-lane LUFS target, -1.0 dBTP)
    club_wav = out_dir / "club.wav"
    engine.render_master_finalize(
        input_wav=tone_matched,
        out_wav=club_wav,
        target_lufs=club_target,
        true_peak_dbtp=TRUE_PEAK_CEILING_DBTP,
        enable_soft_clipper=True,
        master_template_rpp=master_template_rpp,
    )

    # Step 3b: Streaming master (soft-clipper BYPASSED, -14.0 LUFS-I, -1.0 dBTP)
    stream_wav = out_dir / "stream.wav"
    engine.render_master_finalize(
        input_wav=tone_matched,
        out_wav=stream_wav,
        target_lufs=STREAM_LUFS_TARGET,
        true_peak_dbtp=TRUE_PEAK_CEILING_DBTP,
        enable_soft_clipper=False,
        master_template_rpp=master_template_rpp,
    )

    return MasteringResult(
        club_wav=club_wav,
        stream_wav=stream_wav,
        tone_matched_wav=tone_matched,
        club_lufs_target=club_target,
        club_lufs_tolerance=club_tol,
        stream_lufs_target=STREAM_LUFS_TARGET,
        warnings=warnings,
    )
