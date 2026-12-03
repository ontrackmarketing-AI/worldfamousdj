"""Presigned-URL HTTP download/upload client with SHA-256 verification.

Implements WFDJ-PRD.md v2.1 §6.7–§6.8 and Amendment #1:
- Zero standing R2/S3 credentials on the pod.
- Every download streams to an atomic `.part` file, enforces a size ceiling,
  and verifies SHA-256 before moving into place.
- Every upload computes SHA-256 + exact byte length for `media_objects`.
- Includes deterministic `StubMediaTransferClient` for offline/CI runs.
"""

from __future__ import annotations

import hashlib
import os
import shutil
from dataclasses import dataclass
from pathlib import Path
from typing import Protocol

import httpx

DEFAULT_MAX_DOWNLOAD_BYTES = 419_430_400  # 400 MiB (HYDRATION_MAX_BYTES)
CHUNK_SIZE = 1024 * 1024  # 1 MiB


class MediaTransferError(RuntimeError):
    """Base error for presigned media transfers."""


class ChecksumMismatchError(MediaTransferError):
    """Raised when a downloaded file's SHA-256 does not match the expected digest."""


class SizeLimitExceededError(MediaTransferError):
    """Raised when a download exceeds max_bytes."""


@dataclass(frozen=True)
class DownloadResult:
    path: Path
    sha256: str
    num_bytes: int


@dataclass(frozen=True)
class UploadResult:
    uri: str
    sha256: str
    num_bytes: int
    status_code: int


class MediaTransferClient(Protocol):
    """Dependency-injected presigned URL transfer interface."""

    def download_verified(
        self,
        url: str,
        dest: Path,
        expected_sha256: str | None = None,
        max_bytes: int = DEFAULT_MAX_DOWNLOAD_BYTES,
    ) -> DownloadResult: ...

    def upload_file(
        self,
        url: str,
        src: Path,
        storage_uri: str,
        content_type: str = "application/octet-stream",
    ) -> UploadResult: ...


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as fh:
        while True:
            chunk = fh.read(CHUNK_SIZE)
            if not chunk:
                break
            digest.update(chunk)
    return digest.hexdigest()


class HttpPresignedMediaClient:
    """Production presigned URL HTTP client using httpx (no standing R2 secrets)."""

    def __init__(
        self,
        client: httpx.Client | None = None,
        timeout_sec: float = 300.0,
    ) -> None:
        self._owns_client = client is None
        self._client = client or httpx.Client(
            timeout=httpx.Timeout(timeout_sec, connect=15.0),
            follow_redirects=True,
        )

    def close(self) -> None:
        if self._owns_client:
            self._client.close()

    def download_verified(
        self,
        url: str,
        dest: Path,
        expected_sha256: str | None = None,
        max_bytes: int = DEFAULT_MAX_DOWNLOAD_BYTES,
    ) -> DownloadResult:
        dest.parent.mkdir(parents=True, exist_ok=True)
        tmp_path = dest.with_name(f".{dest.name}.part.{os.getpid()}")
        digest = hashlib.sha256()
        total = 0

        try:
            with self._client.stream("GET", url) as resp:
                resp.raise_for_status()
                with tmp_path.open("wb") as out:
                    for chunk in resp.iter_bytes(chunk_size=CHUNK_SIZE):
                        if not chunk:
                            continue
                        total += len(chunk)
                        if total > max_bytes:
                            raise SizeLimitExceededError(
                                f"Download exceeded max_bytes={max_bytes} for {dest.name}"
                            )
                        digest.update(chunk)
                        out.write(chunk)

            actual = digest.hexdigest()
            if expected_sha256 is not None and actual.lower() != expected_sha256.lower():
                raise ChecksumMismatchError(
                    f"SHA-256 mismatch for {dest.name}: expected {expected_sha256}, got {actual}"
                )

            os.replace(tmp_path, dest)
            return DownloadResult(path=dest, sha256=actual, num_bytes=total)
        except httpx.HTTPError:
            tmp_path.unlink(missing_ok=True)
            raise MediaTransferError("Media download failed") from None
        except Exception:
            tmp_path.unlink(missing_ok=True)
            raise

    def upload_file(
        self,
        url: str,
        src: Path,
        storage_uri: str,
        content_type: str = "application/octet-stream",
    ) -> UploadResult:
        if not src.is_file():
            raise FileNotFoundError(f"Upload source does not exist: {src}")

        digest = sha256_file(src)
        num_bytes = src.stat().st_size

        def _file_chunks():
            with src.open("rb") as fh:
                while True:
                    chunk = fh.read(CHUNK_SIZE)
                    if not chunk:
                        break
                    yield chunk

        try:
            resp = self._client.put(
                url,
                content=_file_chunks(),
                headers={
                    "Content-Type": content_type,
                    "Content-Length": str(num_bytes),
                },
            )
            resp.raise_for_status()
        except httpx.HTTPError:
            raise MediaTransferError("Media upload failed") from None
        return UploadResult(
            uri=storage_uri,
            sha256=digest,
            num_bytes=num_bytes,
            status_code=resp.status_code,
        )


class StubMediaTransferClient:
    """Offline deterministic transfer client for WFDJ_STUB=1 and unit tests."""

    def __init__(self, fixtures: dict[str, bytes | Path] | None = None) -> None:
        self.fixtures: dict[str, bytes | Path] = dict(fixtures or {})
        self.uploads: dict[str, tuple[str, bytes]] = {}  # storage_uri -> (sha256, content)

    def register_fixture(self, url: str, data_or_path: bytes | Path) -> None:
        self.fixtures[url] = data_or_path

    def download_verified(
        self,
        url: str,
        dest: Path,
        expected_sha256: str | None = None,
        max_bytes: int = DEFAULT_MAX_DOWNLOAD_BYTES,
    ) -> DownloadResult:
        dest.parent.mkdir(parents=True, exist_ok=True)
        if url in self.fixtures:
            source = self.fixtures[url]
            data = source.read_bytes() if isinstance(source, Path) else source
        elif url.startswith("file://"):
            local_path = Path(url.removeprefix("file://"))
            data = local_path.read_bytes()
        elif Path(url).is_file():
            data = Path(url).read_bytes()
        else:
            raise MediaTransferError(f"Stub fixture not found for URL: {url}")

        if len(data) > max_bytes:
            raise SizeLimitExceededError(f"Download exceeded max_bytes={max_bytes}")

        actual = sha256_bytes(data)
        if expected_sha256 is not None and actual.lower() != expected_sha256.lower():
            raise ChecksumMismatchError(
                f"SHA-256 mismatch for {dest.name}: expected {expected_sha256}, got {actual}"
            )

        dest.write_bytes(data)
        return DownloadResult(path=dest, sha256=actual, num_bytes=len(data))

    def upload_file(
        self,
        url: str,
        src: Path,
        storage_uri: str,
        content_type: str = "application/octet-stream",
    ) -> UploadResult:
        if not src.is_file():
            raise FileNotFoundError(f"Upload source does not exist: {src}")
        data = src.read_bytes()
        digest = sha256_bytes(data)
        self.uploads[storage_uri] = (digest, data)
        if url.startswith("file://"):
            target = Path(url.removeprefix("file://"))
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src, target)
        return UploadResult(
            uri=storage_uri,
            sha256=digest,
            num_bytes=len(data),
            status_code=200,
        )
