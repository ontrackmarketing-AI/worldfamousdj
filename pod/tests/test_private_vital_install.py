import hashlib
import importlib.util
import io
import os
from pathlib import Path
import tarfile

import pytest


spec = importlib.util.spec_from_file_location("private_vital", Path(__file__).parents[1] / "tools/install_private_vital.py")
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


def archive(path: Path, name: str) -> str:
    with tarfile.open(path, "w:gz") as tar:
        data = b"module"
        member = tarfile.TarInfo(name)
        member.size = len(data)
        tar.addfile(member, io.BytesIO(data))
    return hashlib.sha256(path.read_bytes()).hexdigest()


def test_private_bundle_installs_and_rejects_tampering(tmp_path: Path) -> None:
    source = tmp_path / "input.tar.gz"
    digest = archive(source, "Vital.vst3/Contents/x86_64-linux/Vital.so")
    dest = tmp_path / "plugins/Vital.vst3"
    dest.mkdir(parents=True)
    module.install(source, digest, dest)
    assert (dest / "Contents/x86_64-linux/Vital.so").read_bytes() == b"module"
    if os.name == "posix":
        assert not ((dest / "Contents/x86_64-linux/Vital.so").stat().st_mode & 0o022)
    with pytest.raises(ValueError, match="SHA-256 mismatch"):
        module.install(source, "0" * 64, tmp_path / "plugins/another.vst3")


def test_private_bundle_rejects_traversal(tmp_path: Path) -> None:
    source = tmp_path / "input.tar.gz"
    digest = archive(source, "Vital.vst3/../../escape")
    with pytest.raises(ValueError, match="invalid path"):
        module.install(source, digest, tmp_path / "plugins/Vital.vst3")
