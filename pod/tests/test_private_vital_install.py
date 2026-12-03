import hashlib
import importlib.util
import io
import os
import tarfile
from pathlib import Path

import pytest

spec = importlib.util.spec_from_file_location("private_vital", Path(__file__).parents[1] / "tools/install_private_vital.py")
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
MODULE_SHA = hashlib.sha256(b"module").hexdigest()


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
    module.install(source, digest, dest, MODULE_SHA)
    assert (dest / "Contents/x86_64-linux/Vital.so").read_bytes() == b"module"
    if os.name == "posix":
        assert not ((dest / "Contents/x86_64-linux/Vital.so").stat().st_mode & 0o022)
    with pytest.raises(ValueError, match="SHA-256 mismatch"):
        module.install(source, "0" * 64, tmp_path / "plugins/another.vst3", MODULE_SHA)
    with pytest.raises(ValueError, match="approved pin"):
        module.install(source, digest, tmp_path / "plugins/another.vst3", "0" * 64)
    module.install(source, digest, dest, MODULE_SHA)
    (dest / "Contents/x86_64-linux/Vital.so").write_bytes(b"changed")
    with pytest.raises(ValueError, match="does not match"):
        module.install(source, digest, dest, MODULE_SHA)
    assert (dest / "Contents/x86_64-linux/Vital.so").read_bytes() == b"changed"


def test_private_bundle_rejects_traversal(tmp_path: Path) -> None:
    source = tmp_path / "input.tar.gz"
    digest = archive(source, "Vital.vst3/../../escape")
    with pytest.raises(ValueError, match="invalid path"):
        module.install(source, digest, tmp_path / "plugins/Vital.vst3", MODULE_SHA)


@pytest.mark.skipif(os.name != "posix", reason="POSIX symlink and mode semantics")
def test_private_bundle_rejects_unsafe_existing_entries(tmp_path: Path) -> None:
    source = tmp_path / "input.tar.gz"
    digest = archive(source, "Vital.vst3/Contents/x86_64-linux/Vital.so")
    dest = tmp_path / "plugins/Vital.vst3"
    module.install(source, digest, dest, MODULE_SHA)
    (dest / "extra").symlink_to("Contents")
    with pytest.raises(ValueError, match="link or special file"):
        module.install(source, digest, dest, MODULE_SHA)
    assert (dest / "extra").is_symlink()
