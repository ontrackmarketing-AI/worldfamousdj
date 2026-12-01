"""`wfdj-keydetect` — Tuning-corrected CQT chroma key detection with Krumhansl + EDM profiles.

Implements WFDJ-PRD.md v2.1 §8.2 step 7:
- Uses `librosa.estimate_tuning` + HPSS harmonic separation + tuning-corrected CQT chroma when
  `librosa` is installed.
- Falls back cleanly to a pure-Python/numpy FFT chromagram when `librosa` is unavailable
  (headless CI / lightweight unit tests), always returning `{musical_key, camelot, key_confidence}`.
"""

from __future__ import annotations

import argparse
import json
import math
import struct
import sys
import wave
from pathlib import Path
from typing import Any

PITCH_NAMES = ("C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B")

# Pitch class (0..11) -> Camelot code
MAJOR_TO_CAMELOT: dict[int, str] = {
    0: "8B",   # C major
    1: "3B",   # Db / C# major
    2: "10B",  # D major
    3: "5B",   # Eb major
    4: "12B",  # E major
    5: "7B",   # F major
    6: "2B",   # F# major
    7: "9B",   # G major
    8: "4B",   # Ab major
    9: "11B",  # A major
    10: "6B",  # Bb major
    11: "1B",  # B major
}

MINOR_TO_CAMELOT: dict[int, str] = {
    0: "5A",   # C minor
    1: "12A",  # C# minor
    2: "7A",   # D minor
    3: "2A",   # Eb minor
    4: "9A",   # E minor
    5: "4A",   # F minor
    6: "11A",  # F# minor
    7: "6A",   # G minor
    8: "1A",   # Ab minor
    9: "8A",   # A minor
    10: "3A",  # Bb minor
    11: "10A", # B minor
}

# Krumhansl-Kessler profiles (starting at tonic C=0)
KRUMHANSL_MAJOR = (6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88)
KRUMHANSL_MINOR = (6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17)

# EDM / Bass-music weighted profiles (emphasizes tonic, b3, 4, 5, b7 and Phrygian b2)
EDM_MAJOR = (6.50, 1.50, 3.20, 1.80, 4.60, 3.80, 1.90, 5.40, 1.80, 3.60, 2.10, 2.70)
EDM_MINOR = (6.80, 3.10, 3.00, 5.10, 1.80, 3.90, 2.10, 5.30, 3.70, 2.10, 4.10, 2.20)

ELECTRONIC_GENRE_HINTS = frozenset(
    {"bass-house", "dubstep-riddim", "tech-house", "open-format-bass", "edm", "dubstep", "house"}
)


def _pearson(x: list[float], y: list[float]) -> float:
    n = len(x)
    mx = sum(x) / n
    my = sum(y) / n
    dx = [v - mx for v in x]
    dy = [v - my for v in y]
    num = sum(a * b for a, b in zip(dx, dy, strict=True))
    den = math.sqrt(sum(a * a for a in dx) * sum(b * b for b in dy))
    if den <= 1e-12:
        return 0.0
    return num / den


def classify_chroma(chroma_12: list[float], electronic: bool = True) -> dict[str, Any]:
    """Correlate a 12-bin chroma vector against Krumhansl (+ EDM) major/minor profiles."""
    if len(chroma_12) != 12:
        raise ValueError(f"Expected 12-bin chroma, got {len(chroma_12)}")
    if sum(abs(v) for v in chroma_12) <= 1e-12:
        return {
            "musical_key": "A minor",
            "camelot": "8A",
            "key_confidence": 0.0,
            "uncertain": True,
        }

    if electronic:
        maj_prof = [0.5 * a + 0.5 * b for a, b in zip(KRUMHANSL_MAJOR, EDM_MAJOR, strict=True)]
        min_prof = [0.5 * a + 0.5 * b for a, b in zip(KRUMHANSL_MINOR, EDM_MINOR, strict=True)]
    else:
        maj_prof = list(KRUMHANSL_MAJOR)
        min_prof = list(KRUMHANSL_MINOR)

    scored: list[tuple[float, str, str]] = []
    for root in range(12):
        rot = chroma_12[root:] + chroma_12[:root]
        scored.append((_pearson(rot, maj_prof), f"{PITCH_NAMES[root]} major", MAJOR_TO_CAMELOT[root]))
        scored.append((_pearson(rot, min_prof), f"{PITCH_NAMES[root]} minor", MINOR_TO_CAMELOT[root]))

    scored.sort(key=lambda item: item[0], reverse=True)
    best_corr, best_key, best_cam = scored[0]
    second_corr = scored[1][0]
    margin = max(0.0, best_corr - second_corr)
    # Scale correlation margin into [0, 1] with realistic calibration (~0.25 margin -> ~1.0)
    confidence = round(min(1.0, max(0.0, margin * 3.5 + max(0.0, best_corr) * 0.15)), 3)
    if best_corr <= 0.05:
        confidence = 0.0

    return {
        "musical_key": best_key,
        "camelot": best_cam,
        "key_confidence": confidence,
        "uncertain": confidence < 0.15,
    }


def _read_wav_mono_stdlib(path: Path, max_seconds: float = 90.0) -> tuple[list[float], int]:
    """Read PCM 16/24/32 WAV into mono float samples [-1, 1] using only stdlib."""
    with wave.open(str(path), "rb") as wf:
        sr = wf.getframerate()
        nch = wf.getnchannels()
        sw = wf.getsampwidth()
        nframes = min(wf.getnframes(), int(sr * max_seconds))
        raw = wf.readframes(nframes)

    samples: list[float] = []
    frame_bytes = sw * nch
    if sw == 2:
        total = nframes * nch
        unpacked = struct.unpack(f"<{total}h", raw[: total * 2])
        for i in range(0, total, nch):
            samples.append(sum(unpacked[i : i + nch]) / (nch * 32768.0))
    elif sw == 3:
        for i in range(0, nframes * frame_bytes, frame_bytes):
            acc = 0.0
            for c in range(nch):
                b0, b1, b2 = raw[i + c * 3 : i + (c + 1) * 3]
                val = b0 | (b1 << 8) | (b2 << 16)
                if val & 0x800000:
                    val -= 0x1000000
                acc += val / 8388608.0
            samples.append(acc / nch)
    elif sw == 4:
        total = nframes * nch
        unpacked = struct.unpack(f"<{total}i", raw[: total * 4])
        for i in range(0, total, nch):
            samples.append(sum(unpacked[i : i + nch]) / (nch * 2147483648.0))
    else:
        raise ValueError(f"Unsupported WAV sample width: {sw} bytes")
    return samples, sr


def _compute_chroma_fallback(path: Path) -> list[float]:
    """Compute a 12-bin chromagram using numpy FFT if installed, else Goertzel over pitch classes."""
    samples, sr = _read_wav_mono_stdlib(path)
    if not samples:
        return [0.0] * 12

    try:
        import numpy as np

        arr = np.asarray(samples, dtype=np.float64)
        n_fft = 8192
        hop = 4096
        if len(arr) < n_fft:
            arr = np.pad(arr, (0, n_fft - len(arr)))
        window = np.hanning(n_fft)
        freqs = np.fft.rfftfreq(n_fft, d=1.0 / sr)
        valid = (freqs >= 55.0) & (freqs <= 4000.0)
        valid_freqs = freqs[valid]
        midi_bins = np.round(69.0 + 12.0 * np.log2(valid_freqs / 440.0)).astype(int) % 12

        chroma = np.zeros(12, dtype=np.float64)
        for start in range(0, len(arr) - n_fft + 1, hop):
            frame = arr[start : start + n_fft] * window
            mag = np.abs(np.fft.rfft(frame))[valid]
            for pc in range(12):
                chroma[pc] += float(np.sum(mag[midi_bins == pc]))
        return [float(x) for x in chroma]
    except ImportError:
        # Pure stdlib Goertzel energy across octaves 2..5 (MIDI 36..83)
        chunk = samples[: min(len(samples), sr * 4)]
        n = len(chunk)
        chroma = [0.0] * 12
        for midi in range(36, 84):
            freq = 440.0 * (2.0 ** ((midi - 69) / 12.0))
            omega = 2.0 * math.pi * freq / sr
            coeff = 2.0 * math.cos(omega)
            s_prev = 0.0
            s_prev2 = 0.0
            for x in chunk:
                s = x + coeff * s_prev - s_prev2
                s_prev2 = s_prev
                s_prev = s
            power = s_prev2 * s_prev2 + s_prev * s_prev - coeff * s_prev * s_prev2
            chroma[midi % 12] += max(0.0, power) / max(n, 1)
        return chroma


def detect_key(audio_path: str | Path, genre_slug: str | None = None) -> dict[str, Any]:
    """Detect musical key, Camelot code, and confidence (0..1) from an audio file."""
    path = Path(audio_path)
    if not path.is_file():
        raise FileNotFoundError(f"Audio file not found: {path}")

    electronic = True if not genre_slug else genre_slug.lower() in ELECTRONIC_GENRE_HINTS

    try:
        import librosa
        import numpy as np

        y, sr = librosa.load(str(path), sr=22050, mono=True, duration=120.0)
        y_harm, _ = librosa.effects.hpss(y)
        tuning = float(librosa.estimate_tuning(y=y_harm, sr=sr))
        chroma_cqt = librosa.feature.chroma_cqt(y=y_harm, sr=sr, tuning=tuning)
        chroma_mean = [float(v) for v in np.mean(chroma_cqt, axis=1)]
        result = classify_chroma(chroma_mean, electronic=electronic)
        result["tuning_cents"] = round(tuning * 100.0, 2)
        result["engine"] = "librosa_cqt"
        return result
    except ImportError:
        chroma_mean = _compute_chroma_fallback(path)
        result = classify_chroma(chroma_mean, electronic=electronic)
        result["tuning_cents"] = 0.0
        result["engine"] = "fallback_fft"
        return result


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="wfdj-keydetect",
        description="WFDJ tuning-corrected CQT chroma key detector (§8.2 step 7).",
    )
    parser.add_argument("audio_path", help="Path to WAV/FLAC instrumental audio file.")
    parser.add_argument("--genre", default=None, help="Optional genre slug (e.g. bass-house).")
    args = parser.parse_args(argv)

    try:
        result = detect_key(args.audio_path, genre_slug=args.genre)
    except Exception as exc:
        print(json.dumps({"ok": False, "error": str(exc)}), file=sys.stderr)
        return 1

    print(json.dumps(result))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
