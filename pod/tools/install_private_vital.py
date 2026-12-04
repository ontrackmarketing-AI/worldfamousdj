#!/usr/bin/env python3
"""Install one owner-supplied, digest-pinned VST3 bundle into the container."""
import argparse
import hashlib
import os
import re
import shutil
import stat
import tarfile
import tempfile
from pathlib import Path, PurePosixPath


def inventory(bundle: Path, *, check_access: bool = False) -> dict[str, tuple[str, str]]:
    result = {}
    for root, dirs, files in os.walk(bundle, followlinks=False):
        for path in [Path(root), *(Path(root) / name for name in dirs + files)]:
            info = path.lstat()
            if not (stat.S_ISDIR(info.st_mode) or stat.S_ISREG(info.st_mode)):
                raise ValueError("existing Vital bundle contains a link or special file")
            if check_access and os.name == "posix" and (info.st_uid != os.geteuid() or info.st_mode & 0o022):
                raise ValueError("existing Vital bundle has unsafe ownership or permissions")
            relative = str(path.relative_to(bundle))
            if stat.S_ISDIR(info.st_mode):
                result[relative] = ("dir", "")
            elif stat.S_ISREG(info.st_mode):
                with path.open("rb") as stream:
                    result[relative] = ("file", hashlib.file_digest(stream, "sha256").hexdigest())
    return result


def install(archive: Path, expected: str, destination: Path, module_sha256: str) -> None:
    if not re.fullmatch(r"[0-9a-f]{64}", expected) or not re.fullmatch(r"[0-9a-f]{64}", module_sha256):
        raise ValueError("expected lowercase archive SHA-256")
    if not archive.is_file() or archive.stat().st_size > 1_073_741_824:
        raise ValueError("archive missing or larger than 1 GiB")
    destination.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=".vital-", dir=destination.parent) as tmp:
        stage = Path(tmp)
        local_archive = stage / "input.tar.gz"
        shutil.copyfile(archive, local_archive)
        with local_archive.open("rb") as stream:
            digest = hashlib.file_digest(stream, "sha256").hexdigest()
        if digest != expected:
            raise ValueError("archive SHA-256 mismatch")
        unpack = stage / "unpack"
        unpack.mkdir(mode=0o700)
        with tarfile.open(local_archive, "r:gz") as tar:
            members = tar.getmembers()
            if not members or len(members) > 10000 or sum(m.size for m in members) > 2_147_483_648:
                raise ValueError("invalid archive size")
            for member in members:
                path = PurePosixPath(member.name)
                if path.is_absolute() or ".." in path.parts or not path.parts or path.parts[0] != "Vital.vst3":
                    raise ValueError("archive contains an invalid path")
                if not (member.isfile() or member.isdir()):
                    raise ValueError("archive contains a link or special file")
            tar.extractall(unpack, members=members, filter="data")
        bundle = unpack / "Vital.vst3"
        binary = bundle / "Contents/x86_64-linux/Vital.so"
        if not binary.is_file() or not binary.stat().st_size:
            raise ValueError("missing Vital Linux module")
        with binary.open("rb") as stream:
            if hashlib.file_digest(stream, "sha256").hexdigest() != module_sha256:
                raise ValueError("Vital module does not match the approved pin")
        for root, dirs, files in os.walk(bundle):
            os.chmod(root, 0o755)  # noqa: S103 - REAPER runs as a separate unprivileged UID; no write access.
            for name in dirs:
                os.chmod(Path(root) / name, 0o755)  # noqa: S103 - allow REAPER traversal without write access.
            for name in files:
                os.chmod(Path(root) / name, 0o755 if name.endswith(".so") else 0o644)
        if destination.is_symlink():
            raise ValueError("existing Vital bundle is a symlink")
        if destination.exists():
            if not destination.is_dir():
                raise ValueError("existing Vital bundle is not a directory")
            existing = inventory(destination, check_access=True)
            if len(existing) > 1:
                if existing != inventory(bundle):
                    raise ValueError("existing Vital bundle does not match verified archive")
                return
            destination.rmdir()  # only the image's empty placeholder may be replaced
        os.replace(bundle, destination)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("archive", type=Path)
    parser.add_argument("sha256")
    parser.add_argument("destination", type=Path)
    parser.add_argument("module_sha256")
    args = parser.parse_args()
    install(args.archive, args.sha256, args.destination, args.module_sha256)
