from datetime import datetime, timezone

from app.storage.r2_storage import (
    R2StorageClient,
    from_r2_storage_path,
    is_r2_storage_path,
    to_r2_storage_path,
)


def test_r2_path_helpers():
    assert is_r2_storage_path("r2:clips/u1/p1/c1.mp4") is True
    assert is_r2_storage_path("u1/p1/c1.mp4") is False
    assert is_r2_storage_path(None) is False
    assert to_r2_storage_path("/clips/u1/p1/c1.mp4") == "r2:clips/u1/p1/c1.mp4"
    assert from_r2_storage_path("r2:sources/u1/p1/source.mp4") == "sources/u1/p1/source.mp4"


def test_r2_sigv4_headers():
    client = R2StorageClient(
        account_id="acc1234567890",
        access_key_id="AKIAEXAMPLEKEY",
        secret_access_key="secret-example-key-1234567890",
        bucket_name="earnybee-media",
    )
    fixed_now = datetime(2026, 12, 16, 12, 0, 0, tzinfo=timezone.utc)
    url, headers = client._build_signed_headers(
        method="PUT",
        object_key="clips/user-1/proj-1/clip-1.mp4",
        payload_hash="e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
        content_type="video/mp4",
        now=fixed_now,
    )
    assert url == "https://acc1234567890.r2.cloudflarestorage.com/earnybee-media/clips/user-1/proj-1/clip-1.mp4"
    assert headers["x-amz-date"] == "20261216T120000Z"
    assert headers["Content-Type"] == "video/mp4"
    assert headers["Authorization"].startswith(
        "AWS4-HMAC-SHA256 Credential=AKIAEXAMPLEKEY/20261216/auto/s3/aws4_request, SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date, Signature="
    )
