"""Offline checks of real-stage contracts; these do not substitute for model inference."""
from __future__ import annotations

import json
import subprocess
from pathlib import Path

import pytest

from wfdj_pod import deconstruct
from wfdj_pod.deconstruct import DeconstructStageRunner


def test_separator_invokes_main_and_rejects_missing_outputs(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    seen: list[list[str]] = []

    def fake_stage(_stage: str, cmd: list[str], **_kwargs: object) -> subprocess.CompletedProcess[str]:
        seen.append(cmd)
        return subprocess.CompletedProcess(cmd, 0, '', '')

    monkeypatch.setattr(deconstruct, 'run_isolated_stage', fake_stage)
    (tmp_path / 'vocals.wav').write_text('old')
    (tmp_path / 'instrumental.wav').write_text('old')
    with pytest.raises(RuntimeError, match='did not produce exactly one'):
        DeconstructStageRunner().separate_vocals_roformer(tmp_path / 'in.wav', tmp_path)
    assert seen[0][1:3] == ['-c', 'from audio_separator.utils.cli import main; main()']


def test_missing_ffmpeg_is_not_a_stub(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    def fail_stage(*_args: object, **_kwargs: object) -> subprocess.CompletedProcess[str]:
        raise FileNotFoundError('ffmpeg')

    monkeypatch.setattr(deconstruct, 'run_isolated_stage', fail_stage)
    with pytest.raises(FileNotFoundError):
        DeconstructStageRunner().encode_flac(tmp_path / 'in.wav', tmp_path / 'out.flac')
    assert not (tmp_path / 'out.flac').exists()


def test_whisper_script_calls_alignment_and_preserves_measured_scores(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    (tmp_path / 'torch.py').write_text('class Cuda:\n def empty_cache(self): pass\ncuda = Cuda()\n')
    (tmp_path / 'whisperx.py').write_text("""def load_audio(path): return path
class Model:
 def transcribe(self, audio): return {'language': 'en', 'segments': [{'text': 'hello'}]}
def load_model(*args, **kwargs): return Model()
def load_align_model(*args, **kwargs): return object(), {}
def align(segments, model, metadata, audio, device, return_char_alignments=False):
 return {'segments': [{'words': [{'start': 0.25, 'word': 'hello', 'score': 0.8}]}]}
""")
    monkeypatch.setenv('PYTHONPATH', str(tmp_path))
    result = DeconstructStageRunner().transcribe_whisperx(tmp_path / 'vocal.wav', tmp_path)
    assert result == {'language': 'en', 'full_text': 'hello', 'words': [{'t_ms': 250, 'word': 'hello', 'conf': 0.8}], 'confidence': 0.8}
    assert json.loads((tmp_path / 'whisperx.json').read_text()) == result
