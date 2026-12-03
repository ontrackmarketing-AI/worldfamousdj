"""Offline checks of real-stage contracts; these do not substitute for model inference."""
from __future__ import annotations

import hashlib
import json
import subprocess
import sys
from pathlib import Path

import pytest

from wfdj_pod import deconstruct
from wfdj_pod.deconstruct import DeconstructStageRunner


def test_deconstruct_subprocess_receives_cache_paths_without_service_secrets(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv('HF_HOME', '/workspace/hf')
    monkeypatch.setenv('DATABASE_URL_MUSIC', 'db-test-value')
    monkeypatch.setenv('VLLM_API_KEY', 'vllm-test-value')
    result = deconstruct.run_isolated_stage('print-test-env', [
        sys.executable, '-c', "import os; print(os.environ['HF_HOME']); print('DATABASE_URL_MUSIC' in os.environ or 'VLLM_API_KEY' in os.environ)",
    ])
    assert result.stdout.splitlines() == ['/workspace/hf', 'False']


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
    monkeypatch.setenv('WFDJ_MIR_PYTHON', sys.executable)
    monkeypatch.setenv('WFDJ_WHISPER_DEVICE', 'cpu')
    (tmp_path / 'torch').mkdir()
    (tmp_path / 'torch' / '__init__.py').write_text(
        'from contextlib import nullcontext\nclass Cuda:\n def empty_cache(self): pass\n'
        'class Serialization:\n def safe_globals(self, values): return nullcontext()\n'
        'cuda = Cuda()\nserialization = Serialization()\n'
    )
    (tmp_path / 'torch' / 'torch_version.py').write_text('class TorchVersion: pass\n')
    (tmp_path / 'omegaconf').mkdir()
    (tmp_path / 'omegaconf' / '__init__.py').write_text('')
    (tmp_path / 'omegaconf' / 'base.py').write_text('class ContainerMetadata: pass\nclass Metadata: pass\n')
    (tmp_path / 'omegaconf' / 'listconfig.py').write_text('class ListConfig: pass\n')
    (tmp_path / 'omegaconf' / 'nodes.py').write_text('class AnyNode: pass\n')
    (tmp_path / 'pyannote' / 'audio' / 'core').mkdir(parents=True)
    for package in ('pyannote', 'pyannote/audio', 'pyannote/audio/core'):
        (tmp_path / package / '__init__.py').write_text('')
    (tmp_path / 'pyannote' / 'audio' / 'core' / 'model.py').write_text('class Introspection: pass\n')
    (tmp_path / 'pyannote' / 'audio' / 'core' / 'task.py').write_text(
        'class Problem: pass\nclass Resolution: pass\nclass Specifications: pass\n'
    )
    (tmp_path / 'assets').mkdir()
    (tmp_path / 'assets' / 'pytorch_model.bin').write_bytes(b'vad fixture')
    (tmp_path / 'whisperx.py').write_text("""def load_audio(path): return path
class Model:
 def transcribe(self, audio): return {'language': 'en', 'segments': [{'text': 'hello'}]}
def load_model(*args, **kwargs):
 assert kwargs == {'device': 'cpu', 'compute_type': 'int8'}
 return Model()
def load_align_model(*args, **kwargs): return object(), {}
def align(segments, model, metadata, audio, device, return_char_alignments=False):
 return {'segments': [{'words': [{'start': 0.25, 'word': 'hello', 'score': 0.8}]}]}
""")
    monkeypatch.setenv('PYTHONPATH', str(tmp_path))
    runner = DeconstructStageRunner(versions={'WHISPERX_VAD_SHA256': hashlib.sha256(b'vad fixture').hexdigest()})
    result = runner.transcribe_whisperx(tmp_path / 'vocal.wav', tmp_path)
    assert result == {'language': 'en', 'full_text': 'hello', 'words': [{'t_ms': 250, 'word': 'hello', 'conf': 0.8}], 'confidence': 0.8}
    assert json.loads((tmp_path / 'whisperx.json').read_text()) == result
    runner.versions['WHISPERX_VAD_SHA256'] = '0' * 64
    with pytest.raises(RuntimeError, match='VAD checkpoint digest mismatch'):
        runner.transcribe_whisperx(tmp_path / 'vocal.wav', tmp_path)


def test_whisper_refuses_missing_configured_snapshot(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv('WFDJ_WHISPER_MODEL_PATH', str(tmp_path / 'missing-model'))
    with pytest.raises(RuntimeError, match='seeded model is missing'):
        DeconstructStageRunner().transcribe_whisperx(tmp_path / 'voice.wav', tmp_path)


def test_whisper_uses_seeded_snapshot(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    model = tmp_path / 'model'
    model.mkdir()
    for filename in ('model.bin', 'config.json', 'tokenizer.json'):
        (model / filename).write_text('fixture')
    monkeypatch.setenv('WFDJ_WHISPER_MODEL_PATH', str(model))
    seen: list[list[str]] = []

    def fake_stage(_stage: str, cmd: list[str], **_kwargs: object) -> subprocess.CompletedProcess[str]:
        seen.append(cmd)
        (tmp_path / 'whisperx.json').write_text('{}')
        return subprocess.CompletedProcess(cmd, 0, '', '')

    monkeypatch.setattr(deconstruct, 'run_isolated_stage', fake_stage)
    DeconstructStageRunner().transcribe_whisperx(tmp_path / 'voice.wav', tmp_path)
    assert seen[0][-4] == str(model)


def test_allin1_uses_pinned_offline_checkpoint(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    package = tmp_path / 'allin1'
    (package / 'models').mkdir(parents=True)
    (package / 'models' / '__init__.py').write_text('')
    (package / 'models' / 'loaders.py').write_text(
        "def hf_hub_download(*args, **kw):\n"
        " assert kw['revision'] == '379e5fd010b3fdd0ee8381ff8cbcfa51d70b5c19'\n"
        " assert kw['local_files_only'] is True\n"
    )
    (package / '__init__.py').write_text(
        "from .models import loaders\n"
        "def analyze(path, device):\n"
        " assert device == 'cpu'\n"
        " import os; assert os.path.basename(os.getcwd()).startswith('allin1-')\n"
        " assert os.path.isabs(path)\n"
        " loaders.hf_hub_download(repo_id='taejunkim/allinone', filename='fixture.pth')\n"
        " return type('Result', (), dict(bpm=120, beats=[.5], downbeats=[.5], beat_positions=[1], segments=[]))()\n"
    )
    monkeypatch.setenv('PYTHONPATH', str(tmp_path))
    monkeypatch.setenv('WFDJ_ALLIN1_PYTHON', sys.executable)
    result = DeconstructStageRunner().analyze_structure_allin1(tmp_path / 'input.wav', tmp_path)
    assert result['beats_ms'] == [500]
    assert result['bpm'] == 120
