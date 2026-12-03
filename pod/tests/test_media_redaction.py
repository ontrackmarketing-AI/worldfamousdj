from pathlib import Path

import httpx
import pytest

from wfdj_pod.media import HttpPresignedMediaClient, MediaTransferError


def test_http_failures_do_not_expose_signed_urls(tmp_path: Path) -> None:
    def fail(request: httpx.Request) -> httpx.Response:
        return httpx.Response(403, request=request)

    client = HttpPresignedMediaClient(client=httpx.Client(transport=httpx.MockTransport(fail)))
    signed_url = "https://media.test/file?X-Amz-Signature=private-signature"
    source = tmp_path / "source"
    source.write_bytes(b"test")
    with pytest.raises(MediaTransferError) as download:
        client.download_verified(signed_url, tmp_path / "download")
    with pytest.raises(MediaTransferError) as upload:
        client.upload_file(signed_url, source, "r2://media/file")
    for error in (download.value, upload.value):
        assert "private-signature" not in str(error)
        assert "media.test" not in str(error)
