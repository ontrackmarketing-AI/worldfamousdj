"""Deterministic `wfdj-audio-qa` and Quantitative Audio Critic (WFDJ-PRD.md v2.1 §8.6, §8.8).

Implements every check in `contracts/qa-report.schema.json`:
- Per-lane club LUFS-I target ± tolerance (`BassHouse_126` -7.5, `Dubstep_140` -6.5, `TechHouse_126` -8.8)
- Stream LUFS-I (-14.0 ± 0.5 LUFS)
- True peak <= -0.8 dBTP (4x oversampled / ffmpeg ebur128)
- Clipping check: 0 runs of >= 3 consecutive full-scale samples
- Crest Factor / PSR (Peak-to-Short-term-Loudness Ratio): >= 4.0 dB pass, < 4.0 soft warn, < 3.0 hard fail
- Active-track non-silence: every non-muted planned track > -45 dBFS RMS
- Internal silence: no span > 2.0 s below -50 dBFS RMS (50 ms window) between first & last transient
- Duration: within ±1 beat of bars * 4 * 60 / bpm
- Mono sub (120 Hz 4th-order LPF): |(L+R)/2 vs L/R RMS| <= 1.5 dB
- Single bass (audio): excludes `BASS_BUS` and `DRUMS_BUS`; no other bus stem > -30 dBFS below 150 Hz
- Owned solo window (soft): `Lead_Vocal_Stem` (soloed independently of `Vocal_Chop_Owned`) and
  `BORROWED_BUS` stay < -60 dBFS RMS per 100 ms frame for >= 3.0 s
- Commercial track: Gear 2 + all clear -> `commercial_clear`, else `research_only` (never `unknown`);
  Gear 2 with any non-clear asset triggers hard `gear2_unclear_asset`

Also implements `build_audio_critic_report()` conforming verbatim to `contracts/audio-critic.schema.json`.
Works cleanly with pure Python stdlib (`wave`/`struct`/`math`) AND accelerates with `numpy`/`scipy`/`ffmpeg`
when available.
"""

from __future__ import annotations

import argparse
import json
import math
import shutil
import struct
import subprocess
import sys
import wave
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from wfdj_pod.config import parse_versions_lock
from wfdj_pod.mastering import LANE_CLUB_LUFS_TARGETS, STREAM_LUFS_TARGET

try:
    import numpy as np  # type: ignore[import-not-found]
except ImportError:
    np = None  # type: ignore[assignment]

try:
    from scipy.signal import butter, sosfilt  # type: ignore[import-not-found]
except ImportError:
    butter = None  # type: ignore[assignment]
    sosfilt = None  # type: ignore[assignment]

NEG_INF_DB = -120.0
DRUMS_BUS_EXCLUDED = frozenset({"DRUMS_BUS", "Kick", "Clap_Snare", "Hats_Tops", "Fills_Builds"})
BASS_BUS_NAMES = frozenset({"BASS_BUS", "Sub_Bass", "Mid_Bass", "Mid_Bass_2", "Mid_Bass_3"})


@dataclass(frozen=True)
class WavData:
    left: Any  # np.ndarray or list[float]
    right: Any  # np.ndarray or list[float]
    sample_rate: int
    channels: int
    sample_width: int
    nframes: int

    @property
    def duration_sec(self) -> float:
        return self.nframes / float(self.sample_rate) if self.sample_rate > 0 else 0.0


def _db(linear: float, floor: float = NEG_INF_DB) -> float:
    if linear <= 1e-12:
        return floor
    val = 20.0 * math.log10(linear)
    return max(floor, val)


def read_wav(path: str | Path) -> WavData:
    """Read PCM 16/24/32-bit mono or stereo WAV into normalized [-1.0, 1.0] L/R channels."""
    p = Path(path)
    with wave.open(str(p), "rb") as wf:
        sr = wf.getframerate()
        nch = wf.getnchannels()
        sw = wf.getsampwidth()
        nframes = wf.getnframes()
        raw = wf.readframes(nframes)

    if nframes == 0:
        empty = np.zeros(0, dtype=np.float64) if np is not None else []
        return WavData(empty, empty, sr, nch, sw, 0)

    if np is not None:
        if sw == 2:
            arr = np.frombuffer(raw, dtype="<i2").astype(np.float64) / 32768.0
        elif sw == 3:
            b = np.frombuffer(raw, dtype=np.uint8).reshape(-1, 3)
            vals = b[:, 0].astype(np.int32) | (b[:, 1].astype(np.int32) << 8) | (b[:, 2].astype(np.int32) << 16)
            vals = np.where(vals >= 0x800000, vals - 0x1000000, vals)
            arr = vals.astype(np.float64) / 8388608.0
        elif sw == 4:
            arr = np.frombuffer(raw, dtype="<i4").astype(np.float64) / 2147483648.0
        else:
            raise ValueError(f"Unsupported WAV sample width: {sw}")

        if nch == 1:
            left = arr
            right = arr.copy()
        else:
            reshaped = arr.reshape(-1, nch)
            left = reshaped[:, 0]
            right = reshaped[:, 1]
        return WavData(left, right, sr, nch, sw, nframes)

    # Pure-Python stdlib fallback
    left_list: list[float] = []
    right_list: list[float] = []
    if sw == 2:
        vals = struct.unpack(f"<{nframes * nch}h", raw)
        scale = 1.0 / 32768.0
        if nch == 1:
            left_list = [v * scale for v in vals]
            right_list = list(left_list)
        else:
            for i in range(0, len(vals), nch):
                left_list.append(vals[i] * scale)
                right_list.append(vals[i + 1] * scale)
    elif sw == 3:
        scale = 1.0 / 8388608.0
        step = 3 * nch
        for i in range(0, len(raw), step):
            ch_vals = []
            for c in range(min(nch, 2)):
                off = i + c * 3
                v = raw[off] | (raw[off + 1] << 8) | (raw[off + 2] << 16)
                if v & 0x800000:
                    v -= 0x1000000
                ch_vals.append(v * scale)
            left_list.append(ch_vals[0])
            right_list.append(ch_vals[1] if len(ch_vals) > 1 else ch_vals[0])
    elif sw == 4:
        vals = struct.unpack(f"<{nframes * nch}i", raw)
        scale = 1.0 / 2147483648.0
        if nch == 1:
            left_list = [v * scale for v in vals]
            right_list = list(left_list)
        else:
            for i in range(0, len(vals), nch):
                left_list.append(vals[i] * scale)
                right_list.append(vals[i + 1] * scale)
    else:
        raise ValueError(f"Unsupported WAV sample width: {sw}")
    return WavData(left_list, right_list, sr, nch, sw, nframes)


def _biquad_filter_py(samples: Sequence[float], b0: float, b1: float, b2: float, a1: float, a2: float) -> list[float]:
    out = [0.0] * len(samples)
    z1 = 0.0
    z2 = 0.0
    for i, x in enumerate(samples):
        y = b0 * x + z1
        z1 = b1 * x - a1 * y + z2
        z2 = b2 * x - a2 * y
        out[i] = y
    return out


def _butterworth_biquad_coeffs(cutoff_hz: float, sr: int, btype: str, q: float) -> tuple[float, float, float, float, float]:
    w0 = 2.0 * math.pi * cutoff_hz / float(sr)
    cos_w0 = math.cos(w0)
    alpha = math.sin(w0) / (2.0 * q)
    a0 = 1.0 + alpha
    if btype == "low":
        b0 = (1.0 - cos_w0) * 0.5 / a0
        b1 = (1.0 - cos_w0) / a0
        b2 = (1.0 - cos_w0) * 0.5 / a0
    else:
        b0 = (1.0 + cos_w0) * 0.5 / a0
        b1 = -(1.0 + cos_w0) / a0
        b2 = (1.0 + cos_w0) * 0.5 / a0
    a1 = (-2.0 * cos_w0) / a0
    a2 = (1.0 - alpha) / a0
    return b0, b1, b2, a1, a2


def filter_lowpass_4th(samples: Any, sr: int, cutoff_hz: float) -> Any:
    """4th-order Butterworth low-pass filter (cascaded 2nd-order sections)."""
    if len(samples) == 0:
        return samples
    nyq = 0.5 * sr
    norm = min(0.99, max(1e-4, cutoff_hz / nyq))
    if np is not None and butter is not None and sosfilt is not None:
        sos = butter(4, norm, btype="low", output="sos")
        return sosfilt(sos, samples)
    # Two cascaded 2nd-order Butterworth sections (Q = 0.5412, 1.3066)
    out = list(samples)
    for q in (0.5411961, 1.3065630):
        out = _biquad_filter_py(out, *_butterworth_biquad_coeffs(cutoff_hz, sr, "low", q))
    return np.asarray(out, dtype=np.float64) if np is not None else out


def filter_bandpass_4th(samples: Any, sr: int, low_hz: float, high_hz: float) -> Any:
    """Band-pass filter (HPF low_hz + LPF high_hz) for 1–4 kHz vocal masking analysis."""
    if len(samples) == 0:
        return samples
    nyq = 0.5 * sr
    lo = min(0.95, max(1e-4, low_hz / nyq))
    hi = min(0.99, max(lo + 1e-4, high_hz / nyq))
    if np is not None and butter is not None and sosfilt is not None:
        sos = butter(2, [lo, hi], btype="band", output="sos")
        return sosfilt(sos, samples)
    out = list(samples)
    out = _biquad_filter_py(out, *_butterworth_biquad_coeffs(low_hz, sr, "high", 0.70710678))
    out = _biquad_filter_py(out, *_butterworth_biquad_coeffs(high_hz, sr, "low", 0.70710678))
    return np.asarray(out, dtype=np.float64) if np is not None else out


def _apply_k_weighting(samples: Any, sr: int) -> Any:
    """Apply ITU-R BS.1770-4 K-weighting (high-shelf pre-filter + RLB high-pass)."""
    if len(samples) == 0:
        return samples
    # Standard BS.1770-4 coefficients (48 kHz exact, bilinear-warped cleanly for 44.1 kHz)
    if sr == 48000:
        s1 = (1.53512485958697, -2.69169618940638, 1.19839281085285, -1.69065929318241, 0.73248077421585)
        s2 = (1.0, -2.0, 1.0, -1.99004745483398, 0.99007225036621)
    else:
        # 44.1 kHz exact bilinear BS.1770-4 design
        s1 = (1.53084123005035, -2.65097999515473, 1.16907907992159, -1.66365511325602, 0.71259542807323)
        s2 = (1.0, -2.0, 1.0, -1.98916967362980, 0.98919903578704)

    if np is not None and sosfilt is not None:
        sos = np.array(
            [
                [s1[0], s1[1], s1[2], 1.0, s1[3], s1[4]],
                [s2[0], s2[1], s2[2], 1.0, s2[3], s2[4]],
            ],
            dtype=np.float64,
        )
        return sosfilt(sos, samples)

    out = _biquad_filter_py(list(samples), *s1)
    out = _biquad_filter_py(out, *s2)
    return np.asarray(out, dtype=np.float64) if np is not None else out


def _rms(samples: Any) -> float:
    n = len(samples)
    if n == 0:
        return 0.0
    if np is not None and isinstance(samples, np.ndarray):
        return float(np.sqrt(np.mean(samples * samples)))
    return math.sqrt(sum(x * x for x in samples) / float(n))


def measure_rms_dbfs(wav: WavData, start_frame: int = 0, end_frame: int | None = None) -> float:
    end = wav.nframes if end_frame is None else min(wav.nframes, end_frame)
    start = max(0, min(start_frame, end))
    if end <= start:
        return NEG_INF_DB
    l_seg = wav.left[start:end]
    r_seg = wav.right[start:end]
    if np is not None and isinstance(l_seg, np.ndarray):
        ms = 0.5 * (float(np.mean(l_seg * l_seg)) + float(np.mean(r_seg * r_seg)))
    else:
        n = end - start
        ms = 0.5 * (sum(x * x for x in l_seg) + sum(x * x for x in r_seg)) / float(n)
    return _db(math.sqrt(max(0.0, ms)))


def measure_lufs_i_and_short_term(wav: WavData) -> tuple[float, float]:
    """Compute ITU-R BS.1770-4 gated integrated LUFS-I and max 3 s short-term LUFS-S."""
    if wav.nframes == 0:
        return NEG_INF_DB, NEG_INF_DB

    kl = _apply_k_weighting(wav.left, wav.sample_rate)
    kr = _apply_k_weighting(wav.right, wav.sample_rate)
    sr = wav.sample_rate

    if np is not None and isinstance(kl, np.ndarray):
        energy = kl * kl + kr * kr  # G_L = G_R = 1.0
        # 400 ms blocks, 100 ms hop for BS.1770-4 integrated gating
        win_400 = max(1, int(round(0.4 * sr)))
        hop_100 = max(1, int(round(0.1 * sr)))
        if len(energy) < win_400:
            mean_z = float(np.mean(energy))
            lufs_i = -0.691 + 10.0 * math.log10(max(mean_z, 1e-12))
            return max(NEG_INF_DB, lufs_i), max(NEG_INF_DB, lufs_i)

        csum = np.concatenate(([0.0], np.cumsum(energy)))
        starts = np.arange(0, len(energy) - win_400 + 1, hop_100)
        block_z = (csum[starts + win_400] - csum[starts]) / float(win_400)
        block_lufs = -0.691 + 10.0 * np.log10(np.maximum(block_z, 1e-12))

        # Absolute gate (-70 LUFS)
        abs_mask = block_lufs > -70.0
        if not np.any(abs_mask):
            return NEG_INF_DB, NEG_INF_DB
        ungated_z = float(np.mean(block_z[abs_mask]))
        rel_thresh = -0.691 + 10.0 * math.log10(max(ungated_z, 1e-12)) - 10.0
        rel_mask = abs_mask & (block_lufs > rel_thresh)
        final_z = float(np.mean(block_z[rel_mask])) if np.any(rel_mask) else ungated_z
        lufs_i = max(NEG_INF_DB, -0.691 + 10.0 * math.log10(max(final_z, 1e-12)))

        # Short-term 3 s window (100 ms hop)
        win_3s = max(1, int(round(3.0 * sr)))
        if len(energy) < win_3s:
            max_lufs_s = lufs_i
        else:
            st_starts = np.arange(0, len(energy) - win_3s + 1, hop_100)
            st_z = (csum[st_starts + win_3s] - csum[st_starts]) / float(win_3s)
            max_z = float(np.max(st_z))
            max_lufs_s = max(NEG_INF_DB, -0.691 + 10.0 * math.log10(max(max_z, 1e-12)))
        return lufs_i, max_lufs_s

    # Pure-Python fallback
    energy_list = [a * a + b * b for a, b in zip(kl, kr, strict=True)]
    win_400 = max(1, int(round(0.4 * sr)))
    hop_100 = max(1, int(round(0.1 * sr)))
    if len(energy_list) < win_400:
        mean_z = sum(energy_list) / max(len(energy_list), 1)
        val = max(NEG_INF_DB, -0.691 + 10.0 * math.log10(max(mean_z, 1e-12)))
        return val, val
    csum_list = [0.0]
    acc = 0.0
    for e in energy_list:
        acc += e
        csum_list.append(acc)
    block_zs = [
        (csum_list[s + win_400] - csum_list[s]) / float(win_400)
        for s in range(0, len(energy_list) - win_400 + 1, hop_100)
    ]
    abs_zs = [z for z in block_zs if (-0.691 + 10.0 * math.log10(max(z, 1e-12))) > -70.0]
    if not abs_zs:
        return NEG_INF_DB, NEG_INF_DB
    ungated = sum(abs_zs) / len(abs_zs)
    rel_thresh = -0.691 + 10.0 * math.log10(max(ungated, 1e-12)) - 10.0
    rel_zs = [z for z in abs_zs if (-0.691 + 10.0 * math.log10(max(z, 1e-12))) > rel_thresh]
    final_z = (sum(rel_zs) / len(rel_zs)) if rel_zs else ungated
    lufs_i = max(NEG_INF_DB, -0.691 + 10.0 * math.log10(max(final_z, 1e-12)))

    win_3s = max(1, int(round(3.0 * sr)))
    if len(energy_list) < win_3s:
        max_lufs_s = lufs_i
    else:
        st_zs = [
            (csum_list[s + win_3s] - csum_list[s]) / float(win_3s)
            for s in range(0, len(energy_list) - win_3s + 1, hop_100)
        ]
        max_lufs_s = max(NEG_INF_DB, -0.691 + 10.0 * math.log10(max(max(st_zs), 1e-12)))
    return lufs_i, max_lufs_s


def measure_true_peak_dbtp(wav: WavData) -> float:
    """Measure inter-sample True Peak (dBTP) using 4x Catmull-Rom cubic interpolation."""
    if wav.nframes == 0:
        return NEG_INF_DB

    def _channel_tp(ch: Any) -> float:
        if np is not None and isinstance(ch, np.ndarray):
            peak = float(np.max(np.abs(ch)))
            if len(ch) >= 4:
                # 4x oversampled Catmull-Rom inter-sample points (t = 0.25, 0.50, 0.75)
                x0 = ch[:-3]
                x1 = ch[1:-2]
                x2 = ch[2:-1]
                x3 = ch[3:]
                for t in (0.25, 0.5, 0.75):
                    t2 = t * t
                    t3 = t2 * t
                    interp = 0.5 * (
                        (2.0 * x1)
                        + (-x0 + x2) * t
                        + (2.0 * x0 - 5.0 * x1 + 4.0 * x2 - x3) * t2
                        + (-x0 + 3.0 * x1 - 3.0 * x2 + x3) * t3
                    )
                    peak = max(peak, float(np.max(np.abs(interp))))
            return peak
        peak = max((abs(x) for x in ch), default=0.0)
        n = len(ch)
        for i in range(1, n - 2):
            x0, x1, x2, x3 = ch[i - 1], ch[i], ch[i + 1], ch[i + 2]
            mid = 0.5625 * (x1 + x2) - 0.0625 * (x0 + x3)
            peak = max(peak, abs(mid))
        return peak

    tp_lin = max(_channel_tp(wav.left), _channel_tp(wav.right))
    return _db(tp_lin)


def count_clip_runs_3plus(wav: WavData, threshold: float = 0.99985) -> int:
    """Count runs of >= 3 consecutive samples at digital full scale (0 dBFS) on any channel."""
    if wav.nframes < 3:
        return 0

    def _count_ch(ch: Any) -> int:
        runs = 0
        streak = 0
        if np is not None and isinstance(ch, np.ndarray):
            clipped = np.abs(ch) >= threshold
            if not np.any(clipped):
                return 0
            # Pad with False to find transitions
            padded = np.concatenate(([False], clipped, [False]))
            diffs = np.diff(padded.astype(np.int8))
            starts = np.where(diffs == 1)[0]
            ends = np.where(diffs == -1)[0]
            return int(np.sum((ends - starts) >= 3))
        for sample in ch:
            if abs(sample) >= threshold:
                streak += 1
            else:
                if streak >= 3:
                    runs += 1
                streak = 0
        if streak >= 3:
            runs += 1
        return runs

    return _count_ch(wav.left) + _count_ch(wav.right)


def measure_internal_silence_sec(
    wav: WavData,
    threshold_dbfs: float = -50.0,
    window_ms: float = 50.0,
) -> float:
    """Longest contiguous span below -50 dBFS RMS (50 ms window) between first & last transient."""
    if wav.nframes == 0:
        return 0.0
    win = max(1, int(round(wav.sample_rate * window_ms / 1000.0)))
    n_wins = wav.nframes // win
    if n_wins == 0:
        return wav.duration_sec if measure_rms_dbfs(wav) <= threshold_dbfs else 0.0

    thresh_lin = 10.0 ** (threshold_dbfs / 20.0)
    thresh_ms = thresh_lin * thresh_lin

    if np is not None and isinstance(wav.left, np.ndarray):
        usable = n_wins * win
        l_blk = wav.left[:usable].reshape(n_wins, win)
        r_blk = wav.right[:usable].reshape(n_wins, win)
        win_ms = 0.5 * (np.mean(l_blk * l_blk, axis=1) + np.mean(r_blk * r_blk, axis=1))
        active = np.where(win_ms > thresh_ms)[0]
        if len(active) == 0:
            return round(wav.duration_sec, 3)
        first_i, last_i = int(active[0]), int(active[-1])
        silent = win_ms[first_i : last_i + 1] <= thresh_ms
        if not np.any(silent):
            return 0.0
        padded = np.concatenate(([False], silent, [False]))
        diffs = np.diff(padded.astype(np.int8))
        starts = np.where(diffs == 1)[0]
        ends = np.where(diffs == -1)[0]
        max_run = int(np.max(ends - starts))
        return round(max_run * (window_ms / 1000.0), 3)

    # Pure-Python fallback
    active_flags: list[bool] = []
    for w in range(n_wins):
        s = w * win
        e = s + win
        ms = 0.5 * (
            sum(x * x for x in wav.left[s:e]) + sum(x * x for x in wav.right[s:e])
        ) / float(win)
        active_flags.append(ms > thresh_ms)
    active_indices = [i for i, a in enumerate(active_flags) if a]
    if not active_indices:
        return round(wav.duration_sec, 3)
    first_i, last_i = active_indices[0], active_indices[-1]
    best_run = 0
    cur_run = 0
    for i in range(first_i, last_i + 1):
        if not active_flags[i]:
            cur_run += 1
            best_run = max(best_run, cur_run)
        else:
            cur_run = 0
    return round(best_run * (window_ms / 1000.0), 3)


def measure_mono_sub_delta_db(wav: WavData, cutoff_hz: float = 120.0) -> float:
    """After 4th-order LPF at 120 Hz: |dB(rms((L+R)/2)) - dB(sqrt((rms(L)^2+rms(R)^2)/2))|."""
    if wav.nframes == 0:
        return 0.0
    low_l = filter_lowpass_4th(wav.left, wav.sample_rate, cutoff_hz)
    low_r = filter_lowpass_4th(wav.right, wav.sample_rate, cutoff_hz)
    rms_l = _rms(low_l)
    rms_r = _rms(low_r)
    rms_lr = math.sqrt(0.5 * (rms_l * rms_l + rms_r * rms_r))
    if _db(rms_lr) < -60.0:
        return 0.0
    if np is not None and isinstance(low_l, np.ndarray):
        mid = 0.5 * (low_l + low_r)
    else:
        mid = [0.5 * (a + b) for a, b in zip(low_l, low_r, strict=True)]
    rms_mid = _rms(mid)
    delta = abs(_db(rms_lr) - _db(rms_mid))
    return round(min(60.0, delta), 3)


def _measure_ffmpeg_ebur128(path: Path) -> tuple[float, float] | None:
    """Optional BS.1770-5 measurement via ffmpeg when available and enabled."""
    if shutil.which("ffmpeg") is None:
        return None
    proc = subprocess.run(
        ["ffmpeg", "-i", str(path), "-af", "ebur128=peak=true", "-f", "null", "-"],
        capture_output=True,
        text=True,
        timeout=90,
        check=False,
    )
    if proc.returncode != 0:
        return None
    lufs_i: float | None = None
    true_peak: float | None = None
    in_summary = False
    for line in proc.stderr.splitlines():
        if "Summary:" in line:
            in_summary = True
        if not in_summary:
            continue
        stripped = line.strip()
        if stripped.startswith("I:") and "LUFS" in stripped:
            try:
                lufs_i = float(stripped.split("I:", 1)[1].strip().split()[0])
            except ValueError:
                pass
        elif stripped.startswith("Peak:") and "dBFS" in stripped:
            try:
                true_peak = float(stripped.split("Peak:", 1)[1].strip().split()[0])
            except ValueError:
                pass
    if lufs_i is not None and true_peak is not None:
        return lufs_i, true_peak
    return None


def measure_master_metrics(
    wav_path: str | Path,
    bpm: float,
    bars: int,
    use_ffmpeg: bool = False,
) -> dict[str, Any]:
    """Measure all `masterMetrics` fields required by `contracts/qa-report.schema.json`."""
    path = Path(wav_path)
    wav = read_wav(path)
    lufs_i, max_lufs_s = measure_lufs_i_and_short_term(wav)
    true_peak_dbtp = measure_true_peak_dbtp(wav)

    if use_ffmpeg:
        ff = _measure_ffmpeg_ebur128(path)
        if ff is not None:
            lufs_i, true_peak_dbtp = ff

    rms_dbfs = measure_rms_dbfs(wav)
    if np is not None and isinstance(wav.left, np.ndarray):
        sample_peak_lin = max(
            float(np.max(np.abs(wav.left))) if wav.nframes else 0.0,
            float(np.max(np.abs(wav.right))) if wav.nframes else 0.0,
        )
    else:
        sample_peak_lin = max(
            max((abs(x) for x in wav.left), default=0.0),
            max((abs(x) for x in wav.right), default=0.0),
        )
    sample_peak_dbfs = _db(sample_peak_lin)
    crest_factor_db = round(max(0.0, sample_peak_dbfs - rms_dbfs), 3) if rms_dbfs > NEG_INF_DB else 0.0
    psr_db = round(true_peak_dbtp - max_lufs_s, 3) if max_lufs_s > NEG_INF_DB else 0.0

    expected_duration_sec = round(bars * 4.0 * 60.0 / float(bpm), 3)
    return {
        "lufs_i": round(lufs_i, 2),
        "true_peak_dbtp": round(true_peak_dbtp, 2),
        "clip_runs_3plus": int(count_clip_runs_3plus(wav)),
        "psr_db": round(psr_db, 2),
        "crest_factor_db": round(crest_factor_db, 2),
        "max_silence_sec": round(measure_internal_silence_sec(wav), 3),
        "mono_sub_delta_db": round(measure_mono_sub_delta_db(wav), 3),
        "duration_sec": round(wav.duration_sec, 3),
        "expected_duration_sec": expected_duration_sec,
    }


def _check_single_bass_stems(
    bus_stems: Mapping[str, str | Path],
    bass_active_windows_ms: Sequence[tuple[int, int]] | None = None,
    cutoff_hz: float = 150.0,
    threshold_dbfs: float = -30.0,
) -> list[dict[str, Any]]:
    """§8.8 Single bass (audio): excludes `BASS_BUS` and `DRUMS_BUS` (kick lives at 45–100 Hz)."""
    violations: list[dict[str, Any]] = []
    loaded_buses: dict[str, WavData] = {}
    for bus_name, path in bus_stems.items():
        if Path(path).is_file():
            loaded_buses[bus_name] = read_wav(path)

    # Determine windows where BASS_BUS is active if caller didn't pass explicit project windows
    windows_ms: list[tuple[int, int]] = list(bass_active_windows_ms or [])
    if not windows_ms:
        bass_wav = loaded_buses.get("BASS_BUS")
        if bass_wav is not None and bass_wav.nframes > 0:
            low_l = filter_lowpass_4th(bass_wav.left, bass_wav.sample_rate, cutoff_hz)
            low_r = filter_lowpass_4th(bass_wav.right, bass_wav.sample_rate, cutoff_hz)
            step = max(1, int(round(bass_wav.sample_rate * 0.5)))
            for start in range(0, bass_wav.nframes, step):
                end = min(bass_wav.nframes, start + step)
                rms_val = math.sqrt(0.5 * (_rms(low_l[start:end]) ** 2 + _rms(low_r[start:end]) ** 2))
                if _db(rms_val) > threshold_dbfs:
                    windows_ms.append(
                        (int(round(start * 1000.0 / bass_wav.sample_rate)), int(round(end * 1000.0 / bass_wav.sample_rate)))
                    )
        else:
            # Default: scan full duration of each checked stem in 500 ms windows
            for wav in loaded_buses.values():
                dur_ms = int(round(wav.duration_sec * 1000.0))
                if dur_ms > 0:
                    windows_ms = [(0, dur_ms)]
                    break

    for bus_name, wav in loaded_buses.items():
        if bus_name in BASS_BUS_NAMES or bus_name in DRUMS_BUS_EXCLUDED:
            continue
        if wav.nframes == 0:
            continue
        low_l = filter_lowpass_4th(wav.left, wav.sample_rate, cutoff_hz)
        low_r = filter_lowpass_4th(wav.right, wav.sample_rate, cutoff_hz)
        sr = wav.sample_rate
        for start_ms, end_ms in windows_ms:
            s_idx = max(0, int(round(start_ms * sr / 1000.0)))
            e_idx = min(wav.nframes, int(round(end_ms * sr / 1000.0)))
            if e_idx <= s_idx:
                continue
            rms_val = math.sqrt(0.5 * (_rms(low_l[s_idx:e_idx]) ** 2 + _rms(low_r[s_idx:e_idx]) ** 2))
            sub_db = _db(rms_val)
            if sub_db > threshold_dbfs:
                violations.append(
                    {
                        "bus_or_track": bus_name,
                        "start_ms": int(start_ms),
                        "end_ms": int(end_ms),
                        "sub150_rms_dbfs": round(sub_db, 2),
                    }
                )
    return violations


def _check_owned_solo_window(
    planned_ms: tuple[int, int],
    lead_vocal_stem: str | Path | None,
    borrowed_bus_stem: str | Path | None,
    min_sec: float = 3.0,
    silence_dbfs: float = -60.0,
) -> dict[str, Any]:
    """§8.8 Owned solo window (soft): Lead_Vocal_Stem & BORROWED_BUS < -60 dBFS per 100 ms frame."""
    start_ms, end_ms = int(planned_ms[0]), int(planned_ms[1])
    total_frames_100ms = max(0, (end_ms - start_ms) // 100)

    def _frame_dbs(path: str | Path | None) -> tuple[list[float], float]:
        if path is None or not Path(path).is_file():
            return ([NEG_INF_DB] * total_frames_100ms, NEG_INF_DB)
        wav = read_wav(path)
        sr = wav.sample_rate
        step = max(1, int(round(sr * 0.1)))
        s0 = max(0, int(round(start_ms * sr / 1000.0)))
        vals: list[float] = []
        for idx in range(total_frames_100ms):
            a = s0 + idx * step
            b = min(wav.nframes, a + step)
            if a >= wav.nframes or b <= a:
                vals.append(NEG_INF_DB)
            else:
                vals.append(measure_rms_dbfs(wav, a, b))
        max_db = max(vals) if vals else NEG_INF_DB
        return vals, round(max_db, 2)

    vox_dbs, vox_max = _frame_dbs(lead_vocal_stem)
    bor_dbs, bor_max = _frame_dbs(borrowed_bus_stem)

    best_run = 0
    cur_run = 0
    for vd, bd in zip(vox_dbs, bor_dbs, strict=True):
        if vd < silence_dbfs and bd < silence_dbfs:
            cur_run += 1
            best_run = max(best_run, cur_run)
        else:
            cur_run = 0

    measured_sec = round(best_run * 0.1, 2)
    return {
        "planned_ms": [start_ms, end_ms],
        "measured_sec": measured_sec,
        "lead_vocal_max_dbfs": vox_max,
        "borrowed_bus_max_dbfs": bor_max,
        "ok": measured_sec >= min_sec - 1e-6,
    }


def run_audio_qa(
    club_wav: str | Path,
    stream_wav: str | Path,
    bpm: float,
    bars: int,
    template_rpp: str = "BassHouse_126.rpp",
    lane: str | None = None,
    lufs_club_target: float | None = None,
    lufs_club_tolerance: float | None = None,
    active_track_stems: Mapping[str, str | Path] | None = None,
    bus_stems: Mapping[str, str | Path] | None = None,
    bass_active_windows_ms: Sequence[tuple[int, int]] | None = None,
    gear: int = 1,
    elements_commercial_tracks: Sequence[str] = (),
    planned_owned_solo_ms: tuple[int, int] | None = None,
    lead_vocal_stem: str | Path | None = None,
    borrowed_bus_stem: str | Path | None = None,
    owned_solo_min_sec: float = 3.0,
    extra_warnings: Sequence[str] = (),
    use_ffmpeg: bool = False,
) -> dict[str, Any]:
    """Run all deterministic §8.8 QA checks and return a schema-valid `qa_report` dict."""
    base_tpl = Path(template_rpp).name
    default_target, default_tol = LANE_CLUB_LUFS_TARGETS.get(base_tpl, (-8.0, 1.0))
    target_lufs = default_target if lufs_club_target is None else float(lufs_club_target)
    tol_lufs = default_tol if lufs_club_tolerance is None else float(lufs_club_tolerance)

    club = measure_master_metrics(club_wav, bpm=bpm, bars=bars, use_ffmpeg=use_ffmpeg)
    stream = measure_master_metrics(stream_wav, bpm=bpm, bars=bars, use_ffmpeg=use_ffmpeg)

    failures: list[str] = []
    warnings: list[str] = [w for w in extra_warnings if w in {"club_psr_low", "owned_solo_short", "mastering_no_reference"}]
    beat_sec = 60.0 / float(bpm)

    # 1. Integrated loudness (club & stream)
    if abs(club["lufs_i"] - target_lufs) > tol_lufs + 1e-6:
        failures.append("club_lufs_out_of_range")
    if abs(stream["lufs_i"] - STREAM_LUFS_TARGET) > 0.5 + 1e-6:
        failures.append("stream_lufs_out_of_range")

    # 2. True peak <= -0.8 dBTP
    if club["true_peak_dbtp"] > -0.8 + 1e-6:
        failures.append("club_true_peak")
    if stream["true_peak_dbtp"] > -0.8 + 1e-6:
        failures.append("stream_true_peak")

    # 3. 3-sample consecutive digital clip check
    if club["clip_runs_3plus"] > 0:
        failures.append("club_clipping")
    if stream["clip_runs_3plus"] > 0:
        failures.append("stream_clipping")

    # 4. Crest Factor / PSR (club: soft < 4.0, hard < 3.0)
    if club["psr_db"] < 3.0 - 1e-6:
        failures.append("club_psr_hard_floor")
    elif club["psr_db"] < 4.0 - 1e-6:
        if "club_psr_low" not in warnings:
            warnings.append("club_psr_low")

    # 5. Internal silence (> 2.0 s below -50 dBFS between first & last transient)
    if club["max_silence_sec"] > 2.0 + 1e-6:
        failures.append("club_internal_silence")
    if stream["max_silence_sec"] > 2.0 + 1e-6:
        failures.append("stream_internal_silence")

    # 6. Duration within ±1 beat
    if abs(club["duration_sec"] - club["expected_duration_sec"]) > beat_sec + 1e-6:
        failures.append("club_duration_mismatch")
    if abs(stream["duration_sec"] - stream["expected_duration_sec"]) > beat_sec + 1e-6:
        failures.append("stream_duration_mismatch")

    # 7. Mono sub (120 Hz LPF fold delta <= 1.5 dB)
    if club["mono_sub_delta_db"] > 1.5 + 1e-6:
        failures.append("club_mono_sub")
    if stream["mono_sub_delta_db"] > 1.5 + 1e-6:
        failures.append("stream_mono_sub")

    # 8. Active track non-silence (> -45 dBFS RMS)
    active_silence_violations: list[dict[str, Any]] = []
    for track_name, stem_path in (active_track_stems or {}).items():
        if not Path(stem_path).is_file():
            active_silence_violations.append({"track_name": track_name, "rms_dbfs": NEG_INF_DB})
            continue
        rms_db = round(measure_rms_dbfs(read_wav(stem_path)), 2)
        if rms_db <= -45.0:
            active_silence_violations.append({"track_name": track_name, "rms_dbfs": rms_db})
    if active_silence_violations:
        failures.append("active_track_silent")

    # 9. Single bass (audio) excluding BASS_BUS and DRUMS_BUS
    single_bass_violations = _check_single_bass_stems(
        bus_stems or {}, bass_active_windows_ms=bass_active_windows_ms
    )
    if single_bass_violations:
        failures.append("single_bass_audio")

    # 10. Owned solo window (soft)
    owned_solo_obj: dict[str, Any] | None = None
    if planned_owned_solo_ms is not None:
        owned_solo_obj = _check_owned_solo_window(
            planned_owned_solo_ms,
            lead_vocal_stem=lead_vocal_stem,
            borrowed_bus_stem=borrowed_bus_stem,
            min_sec=owned_solo_min_sec,
        )
        if not owned_solo_obj["ok"] and "owned_solo_short" not in warnings:
            warnings.append("owned_solo_short")

    # 11. Commercial track (B8: never 'unknown')
    tracks_norm = [str(t) for t in elements_commercial_tracks]
    all_clear = len(tracks_norm) > 0 and all(t == "commercial_clear" for t in tracks_norm)
    if int(gear) == 2:
        if all_clear:
            commercial_track = "commercial_clear"
        else:
            commercial_track = "research_only"
            failures.append("gear2_unclear_asset")
    else:
        commercial_track = "research_only"

    versions = parse_versions_lock()
    versions.setdefault("wfdj_audio_qa", "0.2.1")

    return {
        "passed": len(failures) == 0,
        "lane": lane,
        "lufs_club_target": round(target_lufs, 2),
        "lufs_club_tolerance": round(tol_lufs, 2),
        "master": {
            "club": club,
            "stream": stream,
        },
        "active_track_silence_violations": active_silence_violations,
        "single_bass_violations": single_bass_violations,
        "owned_solo": owned_solo_obj,
        "commercial_track": commercial_track,
        "failures": failures,
        "warnings": warnings,
        "versions": {k: str(v) for k, v in versions.items()},
    }


def _estimate_onset_alignment(wav: WavData, bpm: float) -> dict[str, float]:
    """Estimate rhythmic onset alignment against the 16th-note / beat grid in ms."""
    if wav.nframes == 0:
        return {"median_abs_err_ms": 0.0, "p95_abs_err_ms": 0.0, "within_15ms_pct": 100.0}

    sr = wav.sample_rate
    hop = max(1, int(round(sr * 0.01)))  # 10 ms hop
    n_frames = wav.nframes // hop
    if n_frames < 4:
        return {"median_abs_err_ms": 0.0, "p95_abs_err_ms": 0.0, "within_15ms_pct": 100.0}

    if np is not None and isinstance(wav.left, np.ndarray):
        usable = n_frames * hop
        mono = 0.5 * (wav.left[:usable] + wav.right[:usable])
        rms_env = np.sqrt(np.mean(mono.reshape(n_frames, hop) ** 2, axis=1))
        diff = np.maximum(0.0, np.diff(rms_env, prepend=0.0))
        thresh = max(float(np.mean(diff) + 2.0 * np.std(diff)), 0.02)
        peaks = np.where((diff > thresh) & (diff >= np.roll(diff, 1)) & (diff >= np.roll(diff, -1)))[0]
        onset_ms = [float(p) * 10.0 for p in peaks]
    else:
        rms_env_list = []
        for i in range(n_frames):
            s = i * hop
            e = s + hop
            val = math.sqrt(sum(((wav.left[k] + wav.right[k]) * 0.5) ** 2 for k in range(s, e)) / float(hop))
            rms_env_list.append(val)
        diffs = [max(0.0, rms_env_list[i] - (rms_env_list[i - 1] if i > 0 else 0.0)) for i in range(n_frames)]
        mean_d = sum(diffs) / len(diffs)
        var_d = sum((d - mean_d) ** 2 for d in diffs) / len(diffs)
        thresh = max(mean_d + 2.0 * math.sqrt(var_d), 0.02)
        onset_ms = [
            i * 10.0
            for i in range(1, n_frames - 1)
            if diffs[i] > thresh and diffs[i] >= diffs[i - 1] and diffs[i] >= diffs[i + 1]
        ]

    if not onset_ms:
        return {"median_abs_err_ms": 0.0, "p95_abs_err_ms": 0.0, "within_15ms_pct": 100.0}

    grid_step_ms = (60_000.0 / float(bpm)) / 4.0  # 16th-note grid
    errs = sorted(abs(t - round(t / grid_step_ms) * grid_step_ms) for t in onset_ms)
    med = errs[len(errs) // 2]
    p95 = errs[min(len(errs) - 1, int(math.floor(0.95 * len(errs))))]
    within = 100.0 * sum(1 for e in errs if e <= 15.0) / float(len(errs))
    return {
        "median_abs_err_ms": round(med, 2),
        "p95_abs_err_ms": round(p95, 2),
        "within_15ms_pct": round(within, 2),
    }


def build_audio_critic_report(
    premaster_wav: str | Path,
    bpm: float,
    bars: int,
    draft_attempt: int = 1,
    sections: Sequence[Mapping[str, Any]] | None = None,
    active_track_stems: Mapping[str, str | Path] | None = None,
    lead_vocal_stem: str | Path | None = None,
    instrumental_drop_stem: str | Path | None = None,
    planned_owned_solo_ms: tuple[int, int] | None = None,
    borrowed_bus_stem: str | Path | None = None,
) -> dict[str, Any]:
    """Compute the §8.6 quantitative draft Audio-Critic report matching `contracts/audio-critic.schema.json`."""
    wav = read_wav(premaster_wav)
    sr = wav.sample_rate
    lufs_i, _ = measure_lufs_i_and_short_term(wav)
    if np is not None and isinstance(wav.left, np.ndarray):
        peak_lin = max(
            float(np.max(np.abs(wav.left))) if wav.nframes else 0.0,
            float(np.max(np.abs(wav.right))) if wav.nframes else 0.0,
        )
    else:
        peak_lin = max(
            max((abs(x) for x in wav.left), default=0.0),
            max((abs(x) for x in wav.right), default=0.0),
        )
    peak_dbfs = round(_db(peak_lin), 2)

    # Default 16-bar structure if caller didn't pass explicit sections
    if sections:
        sec_defs = list(sections)
    elif bars >= 12:
        sec_defs = [
            {"label": "buildup", "bar_start": 1, "bar_end": 8},
            {"label": "reveal", "bar_start": 9, "bar_end": 10},
            {"label": "drop", "bar_start": 11, "bar_end": bars},
        ]
    else:
        half = max(1, bars // 2)
        sec_defs = [
            {"label": "buildup", "bar_start": 1, "bar_end": half},
            {"label": "drop", "bar_start": min(bars, half + 1), "bar_end": bars},
        ]

    bar_sec = 4.0 * 60.0 / float(bpm)
    sub120_l = filter_lowpass_4th(wav.left, sr, 120.0)
    sub120_r = filter_lowpass_4th(wav.right, sr, 120.0)

    section_curve: list[dict[str, Any]] = []
    for sec in sec_defs:
        b_start = max(1, int(sec["bar_start"]))
        b_end = max(b_start, int(sec["bar_end"]))
        f0 = min(wav.nframes, int(round((b_start - 1) * bar_sec * sr)))
        f1 = min(wav.nframes, int(round(b_end * bar_sec * sr)))
        seg_wav = WavData(wav.left[f0:f1], wav.right[f0:f1], sr, wav.channels, wav.sample_width, max(0, f1 - f0))
        seg_lufs, _ = measure_lufs_i_and_short_term(seg_wav)
        sub_rms = math.sqrt(0.5 * (_rms(sub120_l[f0:f1]) ** 2 + _rms(sub120_r[f0:f1]) ** 2)) if f1 > f0 else 0.0
        section_curve.append(
            {
                "label": str(sec["label"]),
                "bar_start": b_start,
                "bar_end": b_end,
                "lufs_s_mean": round(seg_lufs, 2),
                "sub120_rms_dbfs": round(_db(sub_rms), 2),
            }
        )

    # Buildup-to-drop sub jump
    drop_secs = [s for s in section_curve if "drop" in s["label"].lower()]
    build_secs = [s for s in section_curve if any(k in s["label"].lower() for k in ("build", "tension", "intro", "break"))]
    if drop_secs and build_secs:
        sub_jump_db = round(drop_secs[0]["sub120_rms_dbfs"] - build_secs[-1]["sub120_rms_dbfs"], 2)
    elif len(section_curve) >= 2:
        sub_jump_db = round(section_curve[-1]["sub120_rms_dbfs"] - section_curve[0]["sub120_rms_dbfs"], 2)
    else:
        sub_jump_db = 0.0

    # Vocal vs drop 1–4 kHz masking ratio (dB)
    vocal_masking_db: float | None = None
    if lead_vocal_stem is not None and Path(lead_vocal_stem).is_file():
        vox_wav = read_wav(lead_vocal_stem)
        inst_wav = read_wav(instrumental_drop_stem) if (instrumental_drop_stem and Path(instrumental_drop_stem).is_file()) else wav
        vox_bp = filter_bandpass_4th(vox_wav.left, vox_wav.sample_rate, 1000.0, 4000.0)
        inst_bp = filter_bandpass_4th(inst_wav.left, inst_wav.sample_rate, 1000.0, 4000.0)
        vocal_masking_db = round(_db(_rms(vox_bp)) - _db(_rms(inst_bp)), 2)

    # Stereo width below 150 Hz: Side / (Mid + Side)
    sub150_l = filter_lowpass_4th(wav.left, sr, 150.0)
    sub150_r = filter_lowpass_4th(wav.right, sr, 150.0)
    if np is not None and isinstance(sub150_l, np.ndarray):
        mid_rms = _rms(0.5 * (sub150_l + sub150_r))
        side_rms = _rms(0.5 * (sub150_l - sub150_r))
    else:
        mid_rms = _rms([0.5 * (a + b) for a, b in zip(sub150_l, sub150_r, strict=True)])
        side_rms = _rms([0.5 * (a - b) for a, b in zip(sub150_l, sub150_r, strict=True)])
    denom = mid_rms + side_rms
    sub_width_ratio = round(min(1.0, max(0.0, (side_rms / denom) if denom > 1e-9 else 0.0)), 4)

    # Onset grid alignment
    onset_align = _estimate_onset_alignment(wav, bpm=bpm)

    # Per-active-track RMS
    active_rms: dict[str, float] = {}
    for tname, tpath in (active_track_stems or {}).items():
        active_rms[tname] = round(measure_rms_dbfs(read_wav(tpath)), 2) if Path(tpath).is_file() else NEG_INF_DB

    # Generate actionable suggestions using exact schema enum codes
    suggestions: list[dict[str, str]] = []
    if peak_dbfs > -3.0:
        suggestions.append(
            {
                "code": "headroom_hot",
                "severity": "critical" if peak_dbfs > -0.8 else "warn",
                "detail": f"Premaster peak is {peak_dbfs:.1f} dBFS (target ~-6.0 dBFS).",
                "hint": "Trim bus faders by 2-4 dB so premaster peaks around -6 dBFS before mastering.",
            }
        )
    elif peak_dbfs < -14.0:
        suggestions.append(
            {
                "code": "headroom_low",
                "severity": "warn",
                "detail": f"Premaster peak is {peak_dbfs:.1f} dBFS (below -14 dBFS).",
                "hint": "Raise DRUMS_BUS and BASS_BUS gain staging toward -6 dBFS premaster peak.",
            }
        )

    if sub_jump_db < 4.0 and len(section_curve) >= 2:
        suggestions.append(
            {
                "code": "weak_drop_impact",
                "severity": "warn",
                "detail": f"Buildup-to-drop <120 Hz sub jump is only {sub_jump_db:.1f} dB.",
                "hint": "High-pass buildup bass/washout and raise Sub_Bass on the drop for >= 6 dB sub impact.",
            }
        )

    if vocal_masking_db is not None and vocal_masking_db < -6.0:
        suggestions.append(
            {
                "code": "vocal_masked",
                "severity": "warn",
                "detail": f"Lead vocal 1-4 kHz sits {vocal_masking_db:.1f} dB below the drop mix.",
                "hint": "Carve 2-3 dB around 2.5 kHz on Mid_Bass/SYNTH_INST_BUS or raise Lead_Vocal_Stem.",
            }
        )

    if sub_width_ratio > 0.15:
        suggestions.append(
            {
                "code": "sub_too_wide",
                "severity": "critical" if sub_width_ratio > 0.30 else "warn",
                "detail": f"Sub (<150 Hz) side ratio is {sub_width_ratio:.3f} (target < 0.10).",
                "hint": "Verify JS: WFDJ_Mono_Sub on MASTER and keep Sub_Bass mono with 120 Hz LPF.",
            }
        )

    if onset_align["within_15ms_pct"] < 70.0 and onset_align["median_abs_err_ms"] > 15.0:
        suggestions.append(
            {
                "code": "grid_drift",
                "severity": "warn",
                "detail": f"Median onset grid error is {onset_align['median_abs_err_ms']:.1f} ms.",
                "hint": "Re-align imported audio downbeats to project bar lines within ±15 ms.",
            }
        )

    for tname, rms_val in active_rms.items():
        if rms_val <= -45.0:
            suggestions.append(
                {
                    "code": "silent_track",
                    "severity": "critical",
                    "detail": f"Active track '{tname}' measured {rms_val:.1f} dBFS (silent).",
                    "hint": f"Check VST3 preset load, MIDI notes, and mute state on {tname}.",
                }
            )

    if planned_owned_solo_ms is not None:
        solo = _check_owned_solo_window(planned_owned_solo_ms, lead_vocal_stem, borrowed_bus_stem)
        if not solo["ok"]:
            suggestions.append(
                {
                    "code": "solo_window_bleed",
                    "severity": "warn",
                    "detail": f"Owned solo window measured only {solo['measured_sec']:.1f} s clean (< 3.0 s).",
                    "hint": "Mute Lead_Vocal_Stem and BORROWED_BUS cleanly across bars 9-10.",
                }
            )

    return {
        "draft_attempt": max(1, min(3, int(draft_attempt))),
        "bpm": float(bpm),
        "bars": int(bars),
        "premaster_peak_dbfs": peak_dbfs,
        "premaster_lufs_i": round(lufs_i, 2),
        "section_lufs_curve": section_curve,
        "buildup_to_drop_sub_jump_db": sub_jump_db,
        "vocal_drop_masking_1_4khz_db": vocal_masking_db,
        "stereo_width_sub150_ratio": sub_width_ratio,
        "onset_grid_alignment_ms": onset_align,
        "active_track_rms_dbfs": active_rms,
        "suggestions": suggestions[:8],
    }


def main(argv: list[str] | None = None) -> int:
    """CLI entrypoint for `wfdj-audio-qa` (exit 0 pass, 1 QA fail, 2 usage error)."""
    parser = argparse.ArgumentParser(
        prog="wfdj-audio-qa",
        description="WFDJ deterministic bass-music Audio QA gate and draft Audio Critic (§8.6, §8.8).",
    )
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_qa = sub.add_parser("qa", help="Run full §8.8 QA gate on club.wav, stream.wav, and stems.")
    p_qa.add_argument("--club", required=True)
    p_qa.add_argument("--stream", required=True)
    p_qa.add_argument("--bpm", type=float, required=True)
    p_qa.add_argument("--bars", type=int, required=True)
    p_qa.add_argument("--template", default="BassHouse_126.rpp")
    p_qa.add_argument("--lane", default=None)
    p_qa.add_argument("--gear", type=int, default=1)
    p_qa.add_argument("--commercial-tracks", default="", help="Comma-separated element commercial_track values.")
    p_qa.add_argument("--use-ffmpeg", action="store_true")

    p_critic = sub.add_parser("critic", help="Build §8.6 quantitative draft Audio-Critic report.")
    p_critic.add_argument("--premaster", required=True)
    p_critic.add_argument("--bpm", type=float, required=True)
    p_critic.add_argument("--bars", type=int, required=True)
    p_critic.add_argument("--attempt", type=int, default=1)
    p_critic.add_argument("--lead-vocal", default=None)

    try:
        args = parser.parse_args(argv)
    except SystemExit as exc:
        return int(exc.code) if isinstance(exc.code, int) else 2

    try:
        if args.cmd == "qa":
            tracks = [t.strip() for t in args.commercial_tracks.split(",") if t.strip()]
            report = run_audio_qa(
                club_wav=args.club,
                stream_wav=args.stream,
                bpm=args.bpm,
                bars=args.bars,
                template_rpp=args.template,
                lane=args.lane,
                gear=args.gear,
                elements_commercial_tracks=tracks,
                use_ffmpeg=args.use_ffmpeg,
            )
            print(json.dumps(report, indent=2))
            return 0 if report["passed"] else 1
        elif args.cmd == "critic":
            report = build_audio_critic_report(
                premaster_wav=args.premaster,
                bpm=args.bpm,
                bars=args.bars,
                draft_attempt=args.attempt,
                lead_vocal_stem=args.lead_vocal,
            )
            print(json.dumps(report, indent=2))
            return 0
    except Exception as exc:
        print(json.dumps({"ok": False, "error": str(exc)}), file=sys.stderr)
        return 2
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
