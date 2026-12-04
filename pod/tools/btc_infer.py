"""Guarded BTC large-vocabulary inference adapter.

The confidence is the arithmetic mean of upstream model softmax values for the
predicted label in a segment. It is not a calibrated correctness probability.
Upstream: jayg996/BTC-ISMIR19 commit 2682317be668032e6e4b269ded36adaa2ad57df0.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import subprocess
import sys
from pathlib import Path
from typing import Any

BTC_COMMIT = "2682317be668032e6e4b269ded36adaa2ad57df0"
BTC_SHA256 = "1673d23f8f9a55ae7f9e8b80a51da616debb22675b8d8b67ea6ce0ef37b0ab51"


def segments_from_frames(
    frame_labels: list[int],
    frame_scores: list[float],
    labels: Any,
    frame_seconds: float,
    duration: float,
) -> list[dict[str, Any]]:
    """Group adjacent predictions; preserve mean *uncalibrated* class softmax."""
    if len(frame_labels) != len(frame_scores) or not math.isfinite(duration) or duration <= 0:
        raise ValueError("invalid BTC frames or audio duration")
    if not math.isfinite(frame_seconds) or frame_seconds <= 0:
        raise ValueError("invalid BTC frame duration")
    segments: list[dict[str, Any]] = []
    first = 0
    while first < len(frame_labels) and first * frame_seconds < duration:
        label = frame_labels[first]
        end = first + 1
        while (
            end < len(frame_labels)
            and frame_labels[end] == label
            and end * frame_seconds < duration
        ):
            end += 1
        scores = frame_scores[first:end]
        if any(not math.isfinite(score) or score < 0 or score > 1 for score in scores):
            raise ValueError("invalid BTC model softmax")
        start_ms = int(round(first * frame_seconds * 1000))
        end_ms = int(round(min(end * frame_seconds, duration) * 1000))
        if end_ms > start_ms:
            segments.append(
                {
                    "start_ms": start_ms,
                    "end_ms": end_ms,
                    "chord_symbol": labels[label],
                    "confidence": sum(scores) / len(scores),
                }
            )
        first = end
    return segments


def infer(audio: Path, source: Path, checkpoint: Path) -> list[dict[str, Any]]:
    if not source.is_dir() or not checkpoint.is_file():
        raise RuntimeError("BTC source checkout or large-vocabulary checkpoint is missing")
    revision = subprocess.run(
        ["git", "-C", str(source), "rev-parse", "HEAD"], check=True, capture_output=True, text=True
    ).stdout.strip()
    if revision != BTC_COMMIT:
        raise RuntimeError("BTC source checkout revision does not match the pinned commit")
    dirty = subprocess.run(
        ["git", "-C", str(source), "status", "--porcelain", "--untracked-files=all"],
        check=True,
        capture_output=True,
        text=True,
    ).stdout
    if dirty:
        raise RuntimeError("BTC source checkout contains unverified changes")
    digest = hashlib.sha256(checkpoint.read_bytes()).hexdigest()
    if digest != BTC_SHA256:
        raise RuntimeError("BTC checkpoint digest mismatch")

    # Imports are delayed so non-GPU/CI fixtures can test segmentation alone.
    sys.path.insert(0, str(source))
    import librosa
    import numpy as np
    import torch
    from btc_model import BTC_model
    from utils.hparams import HParams
    from utils.mir_eval_modules import idx2voca_chord

    config = HParams.load(str(source / "run_config.yaml"))
    config.feature["large_voca"] = True
    config.model["num_chords"] = 170
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    model = BTC_model(config=config.model).to(device)
    # The pinned legacy checkpoint stores NumPy scalar normalization values.
    # Permit only NumPy scalar/dtype constructors; never disable weights-only
    # loading or fall back to general pickle execution.
    allowed = [
        np.core.multiarray.scalar,
        np.dtype,
        type(np.dtype("float32")),
        type(np.dtype("float64")),
    ]
    with torch.serialization.safe_globals(allowed):
        weights = torch.load(str(checkpoint), map_location=device, weights_only=True)
    model.load_state_dict(weights["model"])
    model.eval()
    waveform, rate = librosa.load(str(audio), sr=config.mp3["song_hz"], mono=True)
    if len(waveform) == 0:
        raise ValueError("BTC input audio is empty")
    duration = len(waveform) / rate
    # Match upstream ten-second CQT chunks, including clips shorter than ten
    # seconds (the upstream helper leaves its feature variable uninitialized).
    chunk_samples = int(config.mp3["song_hz"] * config.mp3["inst_len"])
    chunks = [
        librosa.cqt(
            waveform[start : start + chunk_samples],
            sr=rate,
            n_bins=config.feature["n_bins"],
            bins_per_octave=config.feature["bins_per_octave"],
            hop_length=config.feature["hop_length"],
        )
        for start in range(0, len(waveform), chunk_samples)
    ]
    feature = np.log(np.abs(np.concatenate(chunks, axis=1)) + 1e-6).T
    mean = float(weights["mean"])
    std = float(weights["std"])
    if not math.isfinite(mean) or not math.isfinite(std) or std <= 0:
        raise ValueError("BTC checkpoint normalization is invalid")
    feature = (feature - mean) / std
    n_frames = len(feature)
    timestep = config.model["timestep"]
    feature = np.pad(feature, ((0, (-n_frames) % timestep), (0, 0)), mode="constant")
    predictions: list[int] = []
    probabilities: list[float] = []
    with torch.no_grad():
        inputs = torch.tensor(feature, dtype=torch.float32, device=device).unsqueeze(0)
        for start in range(0, len(feature), timestep):
            hidden, _ = model.self_attn_layers(inputs[:, start : start + timestep, :])
            logits = model.output_layer.output_projection(hidden)
            score, index = torch.softmax(logits, dim=-1).max(dim=-1)
            predictions.extend(index.squeeze(0).cpu().tolist())
            probabilities.extend(score.squeeze(0).cpu().tolist())
    frame_seconds = config.mp3["inst_len"] / timestep
    return segments_from_frames(
        predictions[:n_frames], probabilities[:n_frames], idx2voca_chord(), frame_seconds, duration
    )


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--audio", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    source = Path(os.environ.get("WFDJ_BTC_SOURCE_DIR", "/opt/studio/vendor/btc"))
    checkpoint = Path(
        os.environ.get(
            "WFDJ_BTC_CHECKPOINT", "/workspace/hf/checkpoints/btc/btc_model_large_voca.pt"
        )
    )
    rows = infer(args.audio, source, checkpoint)
    args.out.write_text(json.dumps(rows), encoding="utf-8")


if __name__ == "__main__":
    main()
