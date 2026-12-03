from __future__ import annotations

import shutil
import wave
from pathlib import Path
from subprocess import CompletedProcess

from wfdj_pod.mastering import ProductionMasteringBackend


def test_finalizer_attaches_pcm_and_produces_fixed_reaper_invocation(tmp_path: Path, monkeypatch):
    premaster = tmp_path / "tone matched.wav"
    with wave.open(str(premaster), "wb") as pcm:
        pcm.setparams((1, 2, 8000, 0, "NONE", "not compressed"))
        pcm.writeframes(b"\x01\x00" * 4000)
    output = tmp_path / "stream.wav"
    template = Path(__file__).resolve().parents[1] / "templates" / "Master_Finalize.rpp"

    def render(argv, **kwargs):
        assert argv == ["sudo", "-n", "-u", "reaperd", "--", "/usr/local/bin/wfdj-master-reaper"]
        assert set(kwargs["env"]) == {"PATH", "LANG"}
        project = Path(kwargs["input"].strip()).read_text(encoding="utf-8")
        assert f'FILE "{premaster.resolve()}"' in project
        assert 'RENDER_PATTERN "stream"' in project
        assert "LENGTH 0.500000000" in project
        assert "RENDER_NORMALIZE_TARGET -14.00" in project
        assert 'BYPASS 1 0 0\n    <VST "VST3: Airwindows Clipper"' in project
        assert "{{WFDJ_" not in project
        shutil.copyfile(premaster, output)
        return CompletedProcess(argv, 0, "", "")

    monkeypatch.setattr("wfdj_pod.mastering.subprocess.run", render)
    finalizer = ProductionMasteringBackend()
    assert finalizer.render_master_finalize(premaster, output, -14, -1, False, template) == output
