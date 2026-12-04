"""11-step Bass-Music Deconstruction Pipeline (`deconstruct_track`, WFDJ-PRD.md v2.1 §6.4, §8.2).

Key features:
- Subprocess-isolated CUDA stage wrappers (`run_isolated_stage`) so BS-RoFormer, HTDemucs,
  allin1, BTC, and WhisperX release 100% of VRAM beside vLLM after each step.
- Half-time-aware bass-music drop heuristic (`detect_drops`) catching BOTH:
    (a) mix RMS jump >= 4 dB AND bass-stem RMS jump >= 6 dB, OR
    (b) sub-bass (<120 Hz) RMS jump >= 8 dB AND kick onset density increase (loud-build fakeouts).
- 2:1 / 1:2 `alt_bpm` sanity check against genre card tempo range (`resolve_tempo_sanity`).
- 2–5 ms pre-transient beat-snapped FLAC slicing (`snap_asset_bounds`, `slice_assets`) producing
  `storage_uri` + companion `inst_storage_uri` (incl. `bass+other` mixdown for distorted bass).
- Fast slice-only re-cut mode (`slice_only=True`) reusing existing R2 stems without re-running GPU separation.
- Non-fatal handling of steps 7–9 recording `songs.metadata.analysis_gaps`.
"""

from __future__ import annotations

import json
import math
import os
import shutil
import subprocess
import sys
import tempfile
from collections.abc import Callable, Mapping, Sequence
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any

from wfdj_pod.config import parse_versions_lock
from wfdj_pod.db import PodDatabase
from wfdj_pod.keydetect import detect_key
from wfdj_pod.media import MediaTransferClient

PRE_TRANSIENT_FADE_MS = 3.0  # 2–5 ms pre-transient fade preserving bar-1 kick punch (§8.2 step 10)
DROP_NEXT_LABELS = frozenset({"chorus", "inst"})
DROP_PREV_LABELS = frozenset({"break", "bridge", "verse", "intro"})


@dataclass
class DropThresholds:
    mix_db: float = 4.0
    bass_db: float = 6.0
    sub_db: float = 8.0


@dataclass
class SectionEnvelope:
    """Measured per-window energy metrics around a segment boundary (before vs after)."""

    label: str
    prev_label: str
    start_ms: int
    end_ms: int
    before_mix_rms_db: float
    after_mix_rms_db: float
    before_bass_rms_db: float
    after_bass_rms_db: float
    before_sub120_rms_db: float
    after_sub120_rms_db: float
    before_kick_onset_density: float
    after_kick_onset_density: float


def normalize_window_bars(bpm: float, bars: int = 4) -> float:
    """Normalize analysis window duration in ms, accounting for half-time 70<->140 BPM dubstep feel.

    At >= 132 BPM (dubstep/riddim half-time), 4 musical half-time bars span 8 grid bars at 140 BPM
    when compared against a 70 BPM beatgrid, OR equivalently 4 bars at the effective half-time pulse
    (~70 BPM => 4 * 4 * 60000 / 70 ms). We normalize so 70 BPM and 140 BPM measure consistent
    phrase energy spans (~13.7 s for 4 half-time bars vs ~6.86 s for 4 standard grid bars).
    """
    effective_bpm = bpm / 2.0 if bpm >= 132.0 else bpm
    return bars * 4.0 * 60_000.0 / max(effective_bpm, 30.0)


def measure_drop_boundaries(
    segments: Sequence[Mapping[str, Any]], master: Path, bass: Path, drums: Path, bpm: float
) -> list[SectionEnvelope]:
    """Measure adjacent section windows from aligned PCM WAVs, not model labels alone."""
    import numpy as np
    from scipy.io import wavfile
    from scipy.signal import butter, find_peaks, sosfilt

    if not math.isfinite(bpm) or bpm <= 0:
        raise ValueError("drop measurement requires a positive BPM")

    def read(path: Path) -> tuple[int, Any]:
        rate, samples = wavfile.read(path)
        if samples.ndim == 1:
            samples = samples[:, None]
        if samples.ndim != 2 or not len(samples):
            raise ValueError(f"invalid audio for drop measurement: {path}")
        if np.issubdtype(samples.dtype, np.integer):
            if samples.dtype == np.uint8:
                samples = (samples.astype(np.float32) - 128.0) / 128.0
            else:
                samples = samples.astype(np.float32) / float(np.iinfo(samples.dtype).max)
        else:
            samples = samples.astype(np.float32)
        if not np.isfinite(samples).all():
            raise ValueError("non-finite audio in drop measurement")
        return int(rate), samples

    rate, mix = read(master)
    bass_rate, bass_data = read(bass)
    drum_rate, drum_data = read(drums)
    if rate != bass_rate or rate != drum_rate or rate <= 300:
        raise ValueError("drop measurement requires matching audio sample rates")
    length = min(len(mix), len(bass_data), len(drum_data))
    bass_mono = np.mean(bass_data[:length], axis=1)
    drum_mono = np.mean(drum_data[:length], axis=1)
    lowpass = butter(4, 120, fs=rate, output="sos")
    sub = sosfilt(lowpass, bass_mono)
    kick = sosfilt(lowpass, drum_mono)
    frame = max(1, round(rate * 0.01))
    frame_count = len(kick) // frame
    if not frame_count:
        return []
    energy = np.sqrt(np.mean(kick[: frame_count * frame].reshape(-1, frame) ** 2, axis=1))
    threshold = max(1e-5, float(np.percentile(energy, 90)) * 0.15)
    peaks, _ = find_peaks(energy, height=threshold, prominence=threshold * 0.5, distance=15)
    peak_samples = peaks * frame
    window = round(normalize_window_bars(bpm) * rate / 1000)

    def db(samples: Any) -> float:
        rms = float(np.sqrt(np.mean(np.square(samples, dtype=np.float64))))
        return 20 * math.log10(max(rms, 1e-6))

    def density(start: int, end: int) -> float:
        return float(np.count_nonzero((peak_samples >= start) & (peak_samples < end))) / ((end - start) / rate)

    result = []
    for previous, current in zip(segments, segments[1:], strict=False):
        boundary = round(int(current["start_ms"]) * rate / 1000)
        prev_start = max(0, round(int(previous["start_ms"]) * rate / 1000))
        next_end = min(length, round(int(current["end_ms"]) * rate / 1000))
        before_end = min(boundary, round(int(previous["end_ms"]) * rate / 1000), length)
        before_start = max(prev_start, before_end - window)
        after_end = min(next_end, boundary + window)
        if before_end <= before_start or after_end <= boundary or boundary >= length:
            continue
        result.append(SectionEnvelope(
            label=str(current["label"]), prev_label=str(previous["label"]),
            start_ms=int(current["start_ms"]), end_ms=int(current["end_ms"]),
            before_mix_rms_db=db(mix[before_start:before_end]), after_mix_rms_db=db(mix[boundary:after_end]),
            before_bass_rms_db=db(bass_data[before_start:before_end]), after_bass_rms_db=db(bass_data[boundary:after_end]),
            before_sub120_rms_db=db(sub[before_start:before_end]), after_sub120_rms_db=db(sub[boundary:after_end]),
            before_kick_onset_density=density(before_start, before_end), after_kick_onset_density=density(boundary, after_end),
        ))
    return result


def detect_drops(
    boundaries: Sequence[Mapping[str, Any] | SectionEnvelope],
    bpm: float = 126.0,
    thresholds: DropThresholds | None = None,
    human_drop_windows_ms: Sequence[tuple[int, int]] = (),
) -> list[dict[str, Any]]:
    """Bass-music tuned drop heuristic (WFDJ-PRD.md v2.1 §8.2 step 5).

    Triggers `label='drop'`, `source='drop_heuristic'` on downbeat boundaries where
    `next_label in {chorus, inst}` and `prev_label in {break, bridge, verse, intro}` when:
      (a) mix RMS rises >= 4 dB AND bass-stem RMS rises >= 6 dB, OR
      (b) sub-bass (<120 Hz) RMS rises >= 8 dB AND kick onset density increases
          (catches loud-build fakeouts and riddim drops where full-mix RMS stays loud).
    Human highlights labelled `drop` take precedence on overlap.
    """
    cfg = thresholds or DropThresholds()
    window_ms = round(normalize_window_bars(bpm, bars=4), 1)
    detected: list[dict[str, Any]] = []

    for item in boundaries:
        if isinstance(item, SectionEnvelope):
            d = item.__dict__
        else:
            d = dict(item)

        next_label = str(d.get("label", "")).lower()
        prev_label = str(d.get("prev_label", "")).lower()
        if next_label not in DROP_NEXT_LABELS or prev_label not in DROP_PREV_LABELS:
            continue

        start_ms = int(d["start_ms"])
        end_ms = int(d["end_ms"])
        if end_ms <= start_ms:
            continue

        # Human drop highlights take precedence on overlap
        if any(not (end_ms <= hs or start_ms >= he) for hs, he in human_drop_windows_ms):
            continue

        mix_jump = float(d["after_mix_rms_db"]) - float(d["before_mix_rms_db"])
        bass_jump = float(d["after_bass_rms_db"]) - float(d["before_bass_rms_db"])
        sub_jump = float(d["after_sub120_rms_db"]) - float(d["before_sub120_rms_db"])
        kick_density_delta = float(d["after_kick_onset_density"]) - float(
            d["before_kick_onset_density"]
        )

        cond_a = mix_jump >= cfg.mix_db and bass_jump >= cfg.bass_db
        cond_b = sub_jump >= cfg.sub_db and kick_density_delta > 0.0

        if cond_a or cond_b:
            detected.append(
                {
                    "label": "drop",
                    "source": "drop_heuristic",
                    "start_ms": start_ms,
                    "end_ms": end_ms,
                    "confidence": 0.9 if (cond_a and cond_b) else 0.8,
                    "metadata": {
                        "trigger": "both" if (cond_a and cond_b) else ("mix_and_bass" if cond_a else "sub_and_kick"),
                        "mix_jump_db": round(mix_jump, 2),
                        "bass_jump_db": round(bass_jump, 2),
                        "sub120_jump_db": round(sub_jump, 2),
                        "kick_density_delta": round(kick_density_delta, 3),
                        "half_time_normalized": bpm >= 132.0,
                        "window_ms": window_ms,
                    },
                }
            )
    return detected


def resolve_tempo_sanity(
    detected_bpm: float,
    genre_min_bpm: float | None,
    genre_max_bpm: float | None,
) -> tuple[float, float | None, float]:
    """§8.2 step 6: detect 2:1 / 1:2 tempo octave ambiguity vs genre card range.

    Returns `(primary_bpm, alt_bpm, bpm_confidence)`.
    """
    bpm = round(float(detected_bpm), 2)
    if genre_min_bpm is None or genre_max_bpm is None:
        return bpm, None, 0.9

    gmin = float(genre_min_bpm)
    gmax = float(genre_max_bpm)
    if gmin <= bpm <= gmax:
        return bpm, None, 0.95

    doubled = round(bpm * 2.0, 2)
    halved = round(bpm / 2.0, 2)
    if gmin <= doubled <= gmax:
        return bpm, doubled, 0.5
    if gmin <= halved <= gmax:
        return bpm, halved, 0.5
    return bpm, None, 0.7


def snap_asset_bounds(
    start_ms: int,
    end_ms: int,
    beats_ms: Sequence[int],
    downbeats_ms: Sequence[int],
    bpm: float,
) -> tuple[int, int, str, int]:
    """§8.2 step 10: snap start_ms/end_ms to downbeats (or nearest beat if > 1 bar away).

    Returns `(snapped_start_ms, snapped_end_ms, snap_mode, bars)`.
    """
    bar_ms = 4.0 * 60_000.0 / max(bpm, 30.0)
    snap_mode = "downbeat"

    def _nearest_le(grid: Sequence[int], target: int) -> int | None:
        le = [g for g in grid if g <= target]
        return max(le) if le else (min(grid) if grid else None)

    def _nearest_ge(grid: Sequence[int], target: int) -> int | None:
        ge = [g for g in grid if g >= target]
        return min(ge) if ge else (max(grid) if grid else None)

    def _nearest(grid: Sequence[int], target: int) -> int:
        return min(grid, key=lambda g: abs(g - target))

    s_db = _nearest_le(downbeats_ms, start_ms)
    e_db = _nearest_ge(downbeats_ms, end_ms)

    if (
        s_db is not None
        and e_db is not None
        and abs(start_ms - s_db) <= bar_ms
        and abs(end_ms - e_db) <= bar_ms
        and e_db > s_db
    ):
        snapped_start, snapped_end = int(s_db), int(e_db)
    elif beats_ms:
        snap_mode = "beat"
        snapped_start = int(_nearest(beats_ms, start_ms))
        snapped_end = int(_nearest(beats_ms, end_ms))
        if snapped_end <= snapped_start:
            snapped_end = max(end_ms, snapped_start + int(round(bar_ms)))
    else:
        snap_mode = "beat"
        snapped_start, snapped_end = int(start_ms), max(int(end_ms), int(start_ms) + int(round(bar_ms)))

    bars = max(1, int(round((snapped_end - snapped_start) / bar_ms)))
    return snapped_start, snapped_end, snap_mode, bars


def choose_stem_plan(kind: str) -> tuple[str, str | None]:
    """§8.2 step 10 stem selection by asset `kind`.

    Returns `(primary_stem_type, companion_inst_source)`:
      - vocal / vocal_chop -> ('vocals', None)
      - bass               -> ('bass', 'bass+other')
      - drum               -> ('drums', None)
      - drop/sound/hook/mix_move/other -> ('full', 'instrumental')
    """
    k = kind.lower()
    if k in ("vocal", "vocal_chop"):
        return ("vocals", None)
    if k == "bass":
        return ("bass", "bass+other")
    if k == "drum":
        return ("drums", None)
    return ("full", "instrumental")


def human_drop_sections(assets: Sequence[Mapping[str, Any]]) -> list[dict[str, Any]]:
    """Materialize only active, joined curator/collaborator drop highlights."""
    result = []
    seen = set()
    for asset in assets:
        highlight_id = asset.get("song_highlight_id")
        if (not asset.get("active", True) or not highlight_id or highlight_id in seen or asset.get("kind") != "drop"
                or asset.get("highlight_label") != "drop"
                or asset.get("highlight_actor_type") not in {"curator", "collaborator"}
                or not asset.get("actor_id")
                or asset.get("actor_type") != asset.get("highlight_actor_type")
                or asset.get("actor_id") != asset.get("highlight_actor_id")):
            continue
        start, end = asset.get("highlight_start_ms"), asset.get("highlight_end_ms")
        if start is None or end is None or int(start) < 0 or int(end) <= int(start):
            continue
        seen.add(highlight_id)
        result.append({"label": "drop", "start_ms": int(start), "end_ms": int(end), "confidence": 1.0,
                       "source": "human", "metadata": {"origin": "song_highlight", "song_highlight_id": str(highlight_id)}})
    return result


def run_isolated_stage(
    stage_name: str,
    cmd: Sequence[str],
    timeout_sec: int = 300,
    cwd: Path | None = None,
) -> subprocess.CompletedProcess[str]:
    """Run a GPU/MIR analysis stage in an isolated subprocess so 100% of CUDA VRAM is reclaimed."""
    inherited = (
        "PATH", "SYSTEMROOT", "WINDIR", "TEMP", "TMP", "LANG", "LC_ALL", "LD_LIBRARY_PATH",
        "PYTHONPATH", "CUDA_VISIBLE_DEVICES", "HF_HOME", "HF_HUB_CACHE", "HF_HUB_OFFLINE",
        "TRANSFORMERS_OFFLINE", "TORCH_HOME", "AUDIO_SEPARATOR_MODEL_DIR", "XDG_CACHE_HOME",
    )
    stage_env = {key: os.environ[key] for key in inherited if key in os.environ}
    proc = subprocess.run(
        list(cmd),
        cwd=str(cwd) if cwd else None,
        capture_output=True,
        text=True,
        timeout=timeout_sec,
        check=False,
        env=stage_env,
    )
    if proc.returncode != 0:
        raise RuntimeError(
            f"Isolated stage '{stage_name}' failed (exit {proc.returncode}): {proc.stderr.strip()[-500:]}"
        )
    return proc


@dataclass
class DeconstructStageRunner:
    """Dependency-injected stage runner (production subprocesses or offline stubs)."""

    stub_mode: bool = False
    versions: dict[str, str] = field(default_factory=parse_versions_lock)

    def normalize_wav(self, src: Path, dst: Path) -> tuple[float, int]:
        """Step 1: Resample to stereo 44.1 kHz 24-bit WAV (soxr) & measure LUFS + duration_ms."""
        if self.stub_mode:
            shutil.copy2(src, dst)
            return -8.5, 32_000
        run_isolated_stage(
            "ffmpeg_normalize",
            [
                "ffmpeg",
                "-y",
                "-i",
                str(src),
                "-ar",
                "44100",
                "-ac",
                "2",
                "-af",
                "aresample=resampler=soxr:precision=28",
                "-c:a",
                "pcm_s24le",
                str(dst),
            ],
            timeout_sec=180,
        )
        proc = run_isolated_stage(
            "ffmpeg_ebur128",
            ["ffmpeg", "-i", str(dst), "-af", "ebur128=peak=true", "-f", "null", "-"],
            timeout_sec=120,
        )
        lufs: float | None = None
        for line in proc.stderr.splitlines():
            if "I:" in line and "LUFS" in line:
                parts = line.split("I:", 1)[1].strip().split()
                if parts:
                    try:
                        lufs = float(parts[0])
                    except ValueError:
                        pass
        if lufs is None or not math.isfinite(lufs):
            raise RuntimeError("ffmpeg did not report finite integrated loudness")
        dur_ms = self._probe_duration_ms(dst)
        return lufs, dur_ms

    def _probe_duration_ms(self, audio_path: Path) -> int:
        proc = run_isolated_stage(
            "ffprobe_duration",
            [
                "ffprobe",
                "-v",
                "error",
                "-show_entries",
                "format=duration",
                "-of",
                "default=noprint_wrappers=1:nokey=1",
                str(audio_path),
            ],
            timeout_sec=30,
        )
        try:
            duration = float(proc.stdout.strip())
            if not math.isfinite(duration) or duration <= 0:
                raise ValueError("duration must be positive and finite")
            return int(round(duration * 1000.0))
        except ValueError as exc:
            raise RuntimeError("ffprobe did not report a valid duration") from exc

    def separate_vocals_roformer(self, wav_path: Path, out_dir: Path) -> dict[str, Path]:
        """Step 2: BS-RoFormer subprocess -> vocals.wav + instrumental.wav."""
        vocals = out_dir / "vocals.wav"
        inst = out_dir / "instrumental.wav"
        if self.stub_mode:
            shutil.copy2(wav_path, vocals)
            shutil.copy2(wav_path, inst)
            return {"vocals": vocals, "instrumental": inst}

        ckpt = self.versions.get("BS_ROFORMER_CKPT", "model_bs_roformer_ep_317_sdr_12.9755.ckpt")
        with tempfile.TemporaryDirectory(prefix="roformer-", dir=out_dir) as raw_dir:
            run_isolated_stage(
                "bs_roformer",
                [
                    os.environ.get("WFDJ_MIR_PYTHON", "/opt/wfdj/mir/bin/python"),
                    "-c",
                    "from audio_separator.utils.cli import main; main()",
                    str(wav_path),
                    "--model_filename",
                    ckpt,
                    "--output_dir",
                    raw_dir,
                    "--output_format",
                    "WAV",
                ],
                timeout_sec=300,
            )
            raw = Path(raw_dir)
            vocal_candidates = list(raw.glob("*Vocals*.wav"))
            inst_candidates = list(raw.glob("*Instrumental*.wav"))
            if len(vocal_candidates) != 1 or len(inst_candidates) != 1:
                raise RuntimeError("BS-RoFormer did not produce exactly one vocals and instrumental file")
            vocal_candidates[0].replace(vocals)
            inst_candidates[0].replace(inst)
        return {"vocals": vocals, "instrumental": inst}

    def separate_demucs(self, wav_path: Path, out_dir: Path) -> dict[str, Path]:
        """Step 3: HTDemucs `htdemucs_ft` subprocess -> drums, bass, other (discards vocals)."""
        drums = out_dir / "drums.wav"
        bass = out_dir / "bass.wav"
        other = out_dir / "other.wav"
        if self.stub_mode:
            shutil.copy2(wav_path, drums)
            shutil.copy2(wav_path, bass)
            shutil.copy2(wav_path, other)
            return {"drums": drums, "bass": bass, "other": other}

        model = self.versions.get("HTDEMUCS_MODEL", "htdemucs_ft")
        with tempfile.TemporaryDirectory(prefix="demucs-", dir=out_dir) as raw_dir:
            run_isolated_stage(
                "htdemucs_ft",
                [os.environ.get("WFDJ_MIR_PYTHON", "/opt/wfdj/mir/bin/python"), "-m", "demucs.separate", "-n", model, "-o", raw_dir, str(wav_path)],
                timeout_sec=300,
            )
            stem_dir = Path(raw_dir) / model / wav_path.stem
            sources = [(stem_dir / f"{name}.wav", target) for name, target in
                       (("drums", drums), ("bass", bass), ("other", other))]
            if not all(source.is_file() for source, _ in sources):
                raise RuntimeError("HTDemucs did not produce drums, bass, and other")
            for source, target in sources:
                source.replace(target)
        return {"drums": drums, "bass": bass, "other": other}

    def analyze_structure_allin1(self, wav_path: Path, out_dir: Path) -> dict[str, Any]:
        """Step 4: allin1 on 44.1 kHz WAV (never MP3) -> bpm, beats_ms, downbeats_ms, segments."""
        if self.stub_mode:
            bpm = 126.0
            beat_ms = int(round(60_000.0 / bpm))
            beats = [i * beat_ms for i in range(64)]
            downbeats = [beats[i] for i in range(0, len(beats), 4)]
            beat_positions = [(i % 4) + 1 for i in range(len(beats))]
            segments = [
                {"label": "intro", "start_ms": 0, "end_ms": downbeats[4]},
                {"label": "break", "start_ms": downbeats[4], "end_ms": downbeats[8]},
                {"label": "chorus", "start_ms": downbeats[8], "end_ms": downbeats[15] + beat_ms * 4},
            ]
            return {
                "bpm": bpm,
                "beats_ms": beats,
                "downbeats_ms": downbeats,
                "beat_positions": beat_positions,
                "segments": segments,
            }

        out_json = (out_dir / "allin1.json").resolve()
        # allin1 writes ./demix and ./spec, so give every job its own writable
        # scratch directory rather than the worker's read-only image cwd.
        with tempfile.TemporaryDirectory(prefix="allin1-", dir=out_dir) as work_dir:
            run_isolated_stage(
                "allin1",
                [
                    os.environ.get("WFDJ_ALLIN1_PYTHON", "/opt/wfdj/python311/venv/bin/python"),
                    "-c",
                    (
                        "import allin1, allin1.models.loaders as loaders, json, sys; "
                        "original = loaders.hf_hub_download; "
                        "loaders.hf_hub_download = lambda *a, **kw: original(*a, revision=sys.argv[3], local_files_only=True, **kw); "
                        "res = allin1.analyze(sys.argv[1], device='cpu'); "
                        "json.dump({'bpm': float(res.bpm), "
                        "'beats_ms': [int(round(t*1000)) for t in res.beats], "
                        "'downbeats_ms': [int(round(t*1000)) for t in res.downbeats], "
                        "'beat_positions': [int(p) for p in res.beat_positions], "
                        "'segments': [{'label': s.label, 'start_ms': int(round(s.start*1000)), 'end_ms': int(round(s.end*1000))} for s in res.segments]}, "
                        "open(sys.argv[2], 'w'))"
                    ),
                    str(wav_path.resolve()),
                    str(out_json),
                    self.versions.get("ALLIN1_HF_REVISION", "379e5fd010b3fdd0ee8381ff8cbcfa51d70b5c19"),
                ],
                timeout_sec=240,
                cwd=Path(work_dir),
            )
        return json.loads(out_json.read_text(encoding="utf-8"))

    def detect_chords_btc(self, bass_wav: Path, other_wav: Path, out_dir: Path) -> list[dict[str, Any]]:
        """Step 8: BTC large-vocabulary chords on `bass + other` mixdown."""
        if self.stub_mode:
            return [
                {"start_ms": 0, "end_ms": 8000, "chord_symbol": "Am", "confidence": 0.8},
                {"start_ms": 8000, "end_ms": 16000, "chord_symbol": "F", "confidence": 0.78},
            ]
        mix_path = out_dir / "bass_other_mix.wav"
        self.mix_two_wavs(bass_wav, other_wav, mix_path)
        out_json = out_dir / "btc_chords.json"
        run_isolated_stage(
            "btc_chords",
            [sys.executable, "/opt/wfdj/tools/btc_infer.py", "--audio", str(mix_path), "--out", str(out_json)],
            timeout_sec=180,
        )
        return json.loads(out_json.read_text(encoding="utf-8"))

    def transcribe_whisperx(self, vocals_wav: Path, out_dir: Path) -> dict[str, Any]:
        """Step 9: WhisperX on `vocals` stem with language auto-detect -> full_text + words."""
        if self.stub_mode:
            return {
                "language": "en",
                "full_text": "drop it low on the dancefloor",
                "words": [
                    {"t_ms": 500, "word": "drop", "conf": 0.94},
                    {"t_ms": 900, "word": "it", "conf": 0.91},
                    {"t_ms": 1300, "word": "low", "conf": 0.96},
                ],
                "confidence": 0.92,
            }
        model = os.environ.get("WFDJ_WHISPER_MODEL_PATH") or self.versions.get("WHISPERX_MODEL", "large-v3-turbo")
        if os.environ.get("WFDJ_WHISPER_MODEL_PATH") and not all(
            (Path(model) / filename).is_file() for filename in ("model.bin", "config.json", "tokenizer.json")
        ):
            raise RuntimeError(f"WhisperX seeded model is missing: {model}")
        whisper_device = os.environ.get("WFDJ_WHISPER_DEVICE", "cuda")
        if whisper_device not in {"cpu", "cuda"}:
            raise ValueError("WFDJ_WHISPER_DEVICE must be cpu or cuda")
        out_json = out_dir / "whisperx.json"
        run_isolated_stage(
            "whisperx",
            [
                os.environ.get("WFDJ_MIR_PYTHON", "/opt/wfdj/mir/bin/python"),
                "-c",
                """import builtins, collections, hashlib, json, pathlib, sys, typing, whisperx
import torch
from omegaconf.base import ContainerMetadata, Metadata
from omegaconf.listconfig import ListConfig
from omegaconf.nodes import AnyNode
from pyannote.audio.core.model import Introspection
from pyannote.audio.core.task import Problem, Resolution, Specifications
from torch.torch_version import TorchVersion

vad_path = pathlib.Path(whisperx.__file__).parent / 'assets/pytorch_model.bin'
if hashlib.sha256(vad_path.read_bytes()).hexdigest() != sys.argv[4]:
    raise RuntimeError('WhisperX VAD checkpoint digest mismatch')

audio = whisperx.load_audio(sys.argv[1])
device = sys.argv[5]
allowed = [builtins.dict, builtins.int, builtins.list, collections.defaultdict,
           ContainerMetadata, Metadata, ListConfig, AnyNode, Introspection,
           Problem, Resolution, Specifications, TorchVersion, typing.Any]
with torch.serialization.safe_globals(allowed):
    model = whisperx.load_model(sys.argv[2], device=device, compute_type='float16' if device == 'cuda' else 'int8')
result = model.transcribe(audio)
language = result.get('language')
if not language:
    raise RuntimeError('WhisperX did not detect a language for alignment')
del model
torch.cuda.empty_cache()
align_model, metadata = whisperx.load_align_model(language_code=language, device=device)
aligned = whisperx.align(result.get('segments', []), align_model, metadata, audio, device, return_char_alignments=False)
words = []
for segment in aligned.get('segments', []):
    for word in segment.get('words', []):
        if 'start' in word:
            words.append({'t_ms': int(round(word['start'] * 1000)), 'word': word.get('word', ''), 'conf': word.get('score')})
text = ' '.join(segment.get('text', '').strip() for segment in result.get('segments', [])).strip()
scores = [word['conf'] for word in words if word['conf'] is not None]
if not scores:
    raise RuntimeError('WhisperX produced no scored aligned words')
with open(sys.argv[3], 'w', encoding='utf-8') as output:
    json.dump({'language': language, 'full_text': text, 'words': words, 'confidence': sum(scores) / len(scores)}, output)
""",
                str(vocals_wav),
                model,
                str(out_json),
                self.versions.get("WHISPERX_VAD_SHA256", "0b5b3216d60a2d32fc086b47ea8c67589aaeb26b7e07fcbe620d6d0b83e209ea"),
                whisper_device,
            ],
            timeout_sec=240,
        )
        return json.loads(out_json.read_text(encoding="utf-8"))

    def mix_two_wavs(self, a: Path, b: Path, out_path: Path) -> Path:
        if self.stub_mode:
            shutil.copy2(a, out_path)
            return out_path
        run_isolated_stage(
            "ffmpeg_amix",
            [
                "ffmpeg",
                "-y",
                "-i",
                str(a),
                "-i",
                str(b),
                "-filter_complex",
                "amix=inputs=2:normalize=0",
                "-ar",
                "44100",
                "-c:a",
                "pcm_s24le",
                str(out_path),
            ],
            timeout_sec=120,
        )
        return out_path

    def encode_flac(self, src: Path, dst: Path) -> Path:
        if self.stub_mode:
            shutil.copy2(src, dst)
            return dst
        run_isolated_stage(
            "ffmpeg_flac",
            ["ffmpeg", "-y", "-i", str(src), "-c:a", "flac", "-sample_fmt", "s32", str(dst)],
            timeout_sec=120,
        )
        return dst

    def slice_to_flac(
        self,
        src: Path,
        dst: Path,
        start_ms: int,
        end_ms: int,
        pre_fade_ms: float = PRE_TRANSIENT_FADE_MS,
    ) -> Path:
        """Cut slice with 2–5 ms pre-transient fade (preserving bar-1 kick punch) into FLAC."""
        if self.stub_mode:
            shutil.copy2(src, dst)
            return dst
        fade_sec = max(0.002, min(0.005, pre_fade_ms / 1000.0))
        start_sec = max(0.0, (start_ms / 1000.0) - fade_sec)
        dur_sec = max(0.05, (end_ms - start_ms) / 1000.0 + fade_sec)
        fade_out_st = max(0.0, dur_sec - fade_sec)
        af = f"afade=t=in:st=0:d={fade_sec:.4f},afade=t=out:st={fade_out_st:.4f}:d={fade_sec:.4f}"
        run_isolated_stage(
            "ffmpeg_slice_flac",
            [
                "ffmpeg",
                "-y",
                "-ss",
                f"{start_sec:.6f}",
                "-t",
                f"{dur_sec:.6f}",
                "-i",
                str(src),
                "-af",
                af,
                "-c:a",
                "flac",
                "-sample_fmt",
                "s32",
                str(dst),
            ],
            timeout_sec=120,
        )
        return dst


def run_deconstruct_job(
    job: Mapping[str, Any],
    db: PodDatabase,
    media: MediaTransferClient,
    work_root: Path,
    worker_id: str,
    session_id: str,
    lease_ttl_sec: int = 120,
    runner: DeconstructStageRunner | None = None,
    heartbeat_cb: Callable[[str], None] | None = None,
) -> dict[str, Any]:
    """Execute the 11-step `deconstruct_track` job (or fast slice-only re-cut)."""
    payload = dict(job["payload"])
    song_id = str(payload["song_id"])
    job_id = str(job["id"])
    slice_only = bool(payload.get("slice_only", False))
    upload_urls: dict[str, str] = dict(payload.get("upload_urls") or {})
    verify_urls: dict[str, str] = dict(payload.get("upload_verify_urls") or {})
    output_uris: dict[str, str] = dict(payload.get("output_uris") or {})

    stage_runner = runner or DeconstructStageRunner()
    dx_dir = work_root / "dx" / song_id
    dx_dir.mkdir(parents=True, exist_ok=True)

    def _step(step_num: int, label: str) -> None:
        note = f"dx:{step_num}/11:{label}"
        db.heartbeat_job(job_id, worker_id, session_id, lease_ttl_sec, progress_note=note, bump_progress=True)
        if heartbeat_cb:
            heartbeat_cb(note)

    song, assets = db.load_song_with_assets(song_id)
    human_sections = human_drop_sections(assets)
    rules = db.load_rules()
    drop_rule = rules.get("soft.drop_detect", {}).get("payload", {})
    drop_thresholds = DropThresholds(
        mix_db=float(drop_rule.get("mix_db", 4.0)),
        bass_db=float(drop_rule.get("bass_db", 6.0)),
        sub_db=float(drop_rule.get("sub_db", 8.0)),
    )

    media_rows: list[dict[str, Any]] = []
    stems_rows: list[dict[str, Any]] = []
    analysis_gaps: list[str] = []
    drop_boundary_report: list[dict[str, Any]] = []

    def _upload_verified(key: str, uri: str, path: Path) -> tuple[str, int]:
        # A successful PUT alone does not prove that the complete object is readable.
        put_url = upload_urls.get(key) or upload_urls.get(uri)
        get_url = verify_urls.get(key) or verify_urls.get(uri)
        if not put_url or not get_url:
            raise RuntimeError(f"Missing upload or verification capability for {key}")
        uploaded = media.upload_file(put_url, path, uri, content_type="audio/flac")
        if uploaded.num_bytes <= 0:
            raise RuntimeError(f"Empty uploaded object for {key}")
        verify_path = dx_dir / f".verify_{path.name}"
        try:
            downloaded = media.download_verified(
                get_url, verify_path, expected_sha256=uploaded.sha256,
                max_bytes=uploaded.num_bytes,
            )
            if downloaded.num_bytes != uploaded.num_bytes:
                raise RuntimeError(f"Uploaded object size mismatch for {key}")
        finally:
            verify_path.unlink(missing_ok=True)
        return uploaded.sha256, uploaded.num_bytes

    # Step 1: Fetch & normalize master
    _step(1, "fetch_normalize")
    master_url = payload.get("master_download_url") or payload["master_uri"]
    master_raw = dx_dir / "master_source.bin"
    media.download_verified(master_url, master_raw, expected_sha256=payload.get("master_sha256"))
    master_wav = dx_dir / "master_44k24.wav"
    loudness_lufs, duration_ms = stage_runner.normalize_wav(master_raw, master_wav)

    stem_paths: dict[str, Path] = {"full": master_wav}
    beatgrid: dict[str, Any] | None = None
    sections_out: list[dict[str, Any]] = []
    chords_out: list[dict[str, Any]] = []
    lyrics_out: dict[str, Any] | None = None
    primary_bpm = float(song.get("bpm") or 126.0)
    alt_bpm: float | None = None
    bpm_confidence = 0.9
    musical_key = song.get("musical_key")
    camelot = song.get("camelot")
    key_confidence: float | None = None

    if not slice_only:
        # Step 2: BS-RoFormer (vocals / instrumental)
        _step(2, "bs_roformer")
        stem_paths.update(stage_runner.separate_vocals_roformer(master_wav, dx_dir))

        # Step 3: HTDemucs (drums / bass / other)
        _step(3, "htdemucs_ft")
        stem_paths.update(stage_runner.separate_demucs(master_wav, dx_dir))

        # Step 4: allin1 beats / downbeats / sections
        _step(4, "allin1")
        struct_data = stage_runner.analyze_structure_allin1(master_wav, dx_dir)
        detected_bpm = float(struct_data["bpm"])
        beats_ms = [int(x) for x in struct_data["beats_ms"]]
        downbeats_ms = [int(x) for x in struct_data["downbeats_ms"]]
        beat_positions = [int(x) for x in struct_data["beat_positions"]]

        # Step 5: Drop heuristic
        _step(5, "drop_heuristic")
        raw_segments = list(struct_data.get("segments", []))
        for seg in raw_segments:
            sections_out.append(
                {
                    "label": seg["label"],
                    "start_ms": int(seg["start_ms"]),
                    "end_ms": int(seg["end_ms"]),
                    "confidence": 0.75,
                    "source": "allin1",
                }
            )
        if stage_runner.stub_mode:
            drop_candidates = list(struct_data.get("drop_boundaries", []))
            drop_boundary_report = drop_candidates
        else:
            measured = measure_drop_boundaries(raw_segments, master_wav, stem_paths["bass"], stem_paths["drums"], detected_bpm)
            drop_candidates = measured
            drop_boundary_report = [asdict(item) for item in measured]
        human_windows = [(item["start_ms"], item["end_ms"]) for item in human_sections]
        sections_out.extend(detect_drops(drop_candidates, bpm=detected_bpm, thresholds=drop_thresholds,
                                         human_drop_windows_ms=human_windows))

        # Step 6: Tempo sanity (2:1 alt_bpm)
        _step(6, "tempo_sanity")
        primary_bpm, alt_bpm, bpm_confidence = resolve_tempo_sanity(
            detected_bpm, song.get("tempo_bpm_min"), song.get("tempo_bpm_max")
        )
        beatgrid = {
            "bpm": primary_bpm,
            "alt_bpm": alt_bpm,
            "beats_ms": beats_ms,
            "downbeats_ms": downbeats_ms,
            "beat_positions": beat_positions,
            "time_sig": "4/4",
            "analyzer_versions": {
                "allin1": stage_runner.versions.get("ALLIN1_VERSION", "1.1.0"),
                "bs_roformer": stage_runner.versions.get("BS_ROFORMER_CKPT", "ep317"),
                "htdemucs": stage_runner.versions.get("HTDEMUCS_MODEL", "htdemucs_ft"),
            },
        }

        # Step 7: Key detection (non-fatal)
        _step(7, "keydetect")
        try:
            key_info = detect_key(stem_paths["instrumental"], genre_slug=song.get("genre_slug"))
            musical_key = key_info["musical_key"]
            camelot = key_info["camelot"]
            key_confidence = float(key_info["key_confidence"])
        except Exception as exc:
            analysis_gaps.append(f"keydetect:{exc}")

        # Step 8: BTC chords (non-fatal)
        _step(8, "btc_chords")
        try:
            chords_out = stage_runner.detect_chords_btc(stem_paths["bass"], stem_paths["other"], dx_dir)
            # Disagreement between dominant chord root and detected key lowers key_confidence by 0.1
            if chords_out and key_confidence is not None and musical_key:
                first_root = str(chords_out[0].get("chord_symbol", ""))[:2].rstrip("m")
                key_root = str(musical_key).split()[0]
                if first_root and key_root and first_root != key_root:
                    key_confidence = round(max(0.0, key_confidence - 0.1), 3)
        except Exception as exc:
            analysis_gaps.append(f"chords:{exc}")

        # Step 9: WhisperX lyrics (non-fatal)
        _step(9, "whisperx")
        try:
            lyrics_out = stage_runner.transcribe_whisperx(stem_paths["vocals"], dx_dir)
        except Exception as exc:
            analysis_gaps.append(f"lyrics:{exc}")

        # Encode & upload 5 stems to R2 via presigned PUT URLs
        stem_models = {
            "vocals": stage_runner.versions.get("BS_ROFORMER_CKPT", "bs_roformer"),
            "instrumental": stage_runner.versions.get("BS_ROFORMER_CKPT", "bs_roformer"),
            "drums": stage_runner.versions.get("HTDEMUCS_MODEL", "htdemucs_ft"),
            "bass": stage_runner.versions.get("HTDEMUCS_MODEL", "htdemucs_ft"),
            "other": stage_runner.versions.get("HTDEMUCS_MODEL", "htdemucs_ft"),
        }
        for stem_type in ("vocals", "instrumental", "drums", "bass", "other"):
            flac_path = dx_dir / f"{stem_type}.flac"
            stage_runner.encode_flac(stem_paths[stem_type], flac_path)
            storage_uri = output_uris.get(f"stem:{stem_type}")
            if not storage_uri:
                raise RuntimeError(f"Missing output URI for stem:{stem_type}")
            digest, num_bytes = _upload_verified(f"stem:{stem_type}", storage_uri, flac_path)
            stems_rows.append(
                {
                    "stem_type": stem_type,
                    "storage_uri": storage_uri,
                    "model_used": stem_models[stem_type],
                    "sample_rate": 44100,
                    "bit_depth": 24,
                    "lufs": loudness_lufs,
                    "sha256": digest,
                }
            )
            media_rows.append(
                {
                    "uri": storage_uri,
                    "sha256": digest,
                    "bytes": num_bytes,
                    "kind": "stem",
                    "owner_table": "songs",
                    "owner_id": song_id,
                    "uploaded_by": worker_id,
                    "metadata": {"stem_type": stem_type},
                }
            )
    else:
        # Fast slice-only re-cut: download existing stems instead of re-running GPU separation
        existing_stems = db.load_song_stems(song_id)
        for st_type, st_row in existing_stems.items():
            dl_url = payload.get("stem_download_urls", {}).get(st_type) or st_row["storage_uri"]
            dest = dx_dir / f"{st_type}.flac"
            media.download_verified(dl_url, dest, expected_sha256=st_row.get("sha256"))
            stem_paths[st_type] = dest
        beats_ms = []
        downbeats_ms = []

    # Step 10: Pre-transient beat-snapped FLAC slicing (+ bass+other mixdown)
    _step(10, "slice_assets")
    bass_other_path: Path | None = None
    if "bass" in stem_paths and "other" in stem_paths:
        bass_other_path = stage_runner.mix_two_wavs(
            stem_paths["bass"], stem_paths["other"], dx_dir / "bass_other_slice_src.wav"
        )

    filter_ids = set(payload.get("asset_ids") or [])
    asset_updates: list[dict[str, Any]] = []
    for asset in assets:
        asset_id = str(asset["id"])
        if filter_ids and asset_id not in filter_ids:
            continue
        start_ms = int(asset.get("start_ms") or 0)
        end_ms = int(asset.get("end_ms") or duration_ms)
        s_start, s_end, snap_mode, bars = snap_asset_bounds(
            start_ms, end_ms, beats_ms, downbeats_ms, primary_bpm
        )
        primary_stem, companion_src = choose_stem_plan(str(asset.get("kind", "other")))
        src_path = stem_paths.get(primary_stem, master_wav)
        slice_flac = dx_dir / f"slice_{asset_id}.flac"
        stage_runner.slice_to_flac(src_path, slice_flac, s_start, s_end)

        slice_uri = output_uris.get(f"slice:{asset_id}")
        if not slice_uri:
            raise RuntimeError(f"Missing output URI for slice:{asset_id}")
        s_sha, s_bytes = _upload_verified(f"slice:{asset_id}", slice_uri, slice_flac)

        media_rows.append(
            {
                "uri": slice_uri,
                "sha256": s_sha,
                "bytes": s_bytes,
                "kind": "slice",
                "owner_table": "library_assets",
                "owner_id": asset_id,
                "uploaded_by": worker_id,
                "metadata": {"stem_type": primary_stem, "snap": snap_mode},
            }
        )

        inst_uri: str | None = None
        if companion_src is not None:
            comp_src_path = (
                bass_other_path
                if companion_src == "bass+other" and bass_other_path is not None
                else stem_paths.get("instrumental", master_wav)
            )
            inst_flac = dx_dir / f"slice_{asset_id}_inst.flac"
            stage_runner.slice_to_flac(comp_src_path, inst_flac, s_start, s_end)
            inst_uri = output_uris.get(f"slice_inst:{asset_id}")
            if not inst_uri:
                raise RuntimeError(f"Missing output URI for slice_inst:{asset_id}")
            i_sha, i_bytes = _upload_verified(f"slice_inst:{asset_id}", inst_uri, inst_flac)
            media_rows.append(
                {
                    "uri": inst_uri,
                    "sha256": i_sha,
                    "bytes": i_bytes,
                    "kind": "slice",
                    "owner_table": "library_assets",
                    "owner_id": asset_id,
                    "uploaded_by": worker_id,
                    "metadata": {"stem_type": companion_src, "companion": True},
                }
            )

        asset_updates.append(
            {
                "asset_id": asset_id,
                "storage_uri": slice_uri,
                "inst_storage_uri": inst_uri,
                "snapped_start_ms": s_start,
                "snapped_end_ms": s_end,
                "bpm": primary_bpm,
                "camelot": camelot,
                "bars": bars,
                "stem_type": primary_stem,
                "mix_setup_patch": {"snap": snap_mode},
            }
        )

    # Step 11: Atomic final DB write (§6.4, §8.2 step 11)
    _step(11, "commit")
    song_updates: dict[str, Any] = {
        "bpm": primary_bpm,
        "bpm_confidence": bpm_confidence,
        "musical_key": musical_key,
        "camelot": camelot,
        "key_confidence": key_confidence,
        "duration_ms": duration_ms,
        "loudness_lufs": round(loudness_lufs, 2),
        "metadata_patch": {"analysis_gaps": analysis_gaps} if analysis_gaps else {},
    }
    job_result = {
        "song_id": song_id,
        "slice_only": slice_only,
        "stems_written": len(stems_rows),
        "assets_sliced": len(asset_updates),
        "bpm": primary_bpm,
        "alt_bpm": alt_bpm,
        "camelot": camelot,
        "key_confidence": key_confidence,
        "analysis_gaps": analysis_gaps,
        "drop_boundaries": drop_boundary_report,
    }
    db.write_deconstruct_outputs(
        song_id=song_id,
        job_id=job_id,
        worker_id=worker_id,
        session_id=session_id,
        stems=stems_rows,
        beatgrid=beatgrid,
        sections=sections_out,
        chords=chords_out,
        lyrics=lyrics_out,
        asset_updates=asset_updates,
        song_updates=song_updates,
        media_rows=media_rows,
        job_result=job_result,
    )
    return job_result
