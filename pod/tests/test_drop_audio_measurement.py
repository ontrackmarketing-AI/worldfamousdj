"""Exercise the drop gate against actual PCM, including the loud-build path."""
import numpy as np
from scipy.io import wavfile

from wfdj_pod.deconstruct import detect_drops, measure_drop_boundaries


def write_audio(tmp_path, *, louder_mix: bool, stronger_bass: bool, extra_kicks: bool):
    rate = 8000
    seconds = 16
    t = np.arange(rate * seconds) / rate
    bass_envelope = np.where(t < 8, 0.02, 0.25 if stronger_bass else 0.02)
    bass = bass_envelope * np.sin(2 * np.pi * 55 * t)
    mix_envelope = np.where(t < 8, 0.05, 0.35 if louder_mix else 0.05)
    mix = mix_envelope * np.sin(2 * np.pi * 440 * t)
    drums = np.zeros_like(t)
    starts = [1, 3, 5, 7] + ([8.5, 9.5, 10.5, 11.5, 12.5, 13.5, 14.5, 15.5] if extra_kicks else [9, 11, 13, 15])
    pulse = 0.5 * np.sin(2 * np.pi * 70 * np.arange(800) / rate) * np.hanning(800)
    for start in starts:
        index = int(start * rate)
        drums[index:index + len(pulse)] += pulse
    paths = []
    for name, values in (("mix", mix), ("bass", bass), ("drums", drums)):
        path = tmp_path / f"{name}.wav"
        wavfile.write(path, rate, np.asarray(values, dtype=np.float32))
        paths.append(path)
    return paths


SEGMENTS = [
    {"label": "break", "start_ms": 0, "end_ms": 8000},
    {"label": "chorus", "start_ms": 8000, "end_ms": 16000},
]


def test_real_pcm_rms_jump_produces_drop(tmp_path):
    paths = write_audio(tmp_path, louder_mix=True, stronger_bass=True, extra_kicks=True)
    measured = measure_drop_boundaries(SEGMENTS, *paths, bpm=120)
    assert len(measured) == 1
    assert measured[0].after_mix_rms_db - measured[0].before_mix_rms_db >= 4
    assert measured[0].after_bass_rms_db - measured[0].before_bass_rms_db >= 6
    assert detect_drops(measured, bpm=120)[0]["start_ms"] == 8000


def test_real_pcm_loud_build_sub_and_kick_path_and_flat_control(tmp_path):
    paths = write_audio(tmp_path, louder_mix=False, stronger_bass=True, extra_kicks=True)
    measured = measure_drop_boundaries(SEGMENTS, *paths, bpm=120)
    assert detect_drops(measured, bpm=120)[0]["metadata"]["trigger"] == "sub_and_kick"
    paths = write_audio(tmp_path, louder_mix=False, stronger_bass=False, extra_kicks=False)
    assert detect_drops(measure_drop_boundaries(SEGMENTS, *paths, bpm=120), bpm=120) == []
