from __future__ import annotations

import hashlib
import hmac
import logging
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Dict, Optional
from urllib.parse import quote, urlparse

import httpx

logger = logging.getLogger(__name__)

R2_PATH_PREFIX = "r2:"


def is_r2_storage_path(path: Optional[str]) -> bool:
    return bool(path and path.startswith(R2_PATH_PREFIX))


def to_r2_storage_path(object_key: str) -> str:
    clean = object_key.lstrip("/")
    return clean if clean.startswith(R2_PATH_PREFIX) else f"{R2_PATH_PREFIX}{clean}"


def from_r2_storage_path(storage_path: str) -> str:
    if storage_path.startswith(R2_PATH_PREFIX):
        return storage_path[len(R2_PATH_PREFIX) :].lstrip("/")
    return storage_path.lstrip("/")


def _sha256_hex(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _hmac_sha256(key: bytes, msg: str) -> bytes:
    return hmac.new(key, msg.encode("utf-8"), hashlib.sha256).digest()


def _encode_s3_path(bucket: str, key: str) -> str:
    parts = [quote(bucket, safe="-_.~")]
    for seg in key.lstrip("/").split("/"):
        parts.append(quote(seg, safe="-_.~"))
    return "/" + "/".join(parts)


class R2StorageClient:
    """
    Lightweight AWS SigV4 client for Cloudflare R2 ($0 egress S3-compatible storage).
    Uses httpx directly so no extra boto3 dependency is required.
    """

    def __init__(
        self,
        *,
        account_id: str,
        access_key_id: str,
        secret_access_key: str,
        bucket_name: str,
        endpoint: Optional[str] = None,
    ) -> None:
        self.account_id = account_id.strip()
        self.access_key_id = access_key_id.strip()
        self.secret_access_key = secret_access_key.strip()
        self.bucket_name = bucket_name.strip()
        self.endpoint = (
            (endpoint or "").strip().rstrip("/")
            or f"https://{self.account_id}.r2.cloudflarestorage.com"
        )
        self.host = urlparse(self.endpoint).netloc

    def _build_signed_headers(
        self,
        *,
        method: str,
        object_key: str,
        payload_hash: str,
        content_type: Optional[str] = None,
        now: Optional[datetime] = None,
    ) -> tuple[str, Dict[str, str]]:
        dt = now or datetime.now(timezone.utc)
        amz_date = dt.strftime("%Y%m%dT%H%M%SZ")
        date_stamp = dt.strftime("%Y%m%d")
        region = "auto"
        service = "s3"
        scope = f"{date_stamp}/{region}/{service}/aws4_request"

        canonical_uri = _encode_s3_path(self.bucket_name, object_key)

        headers_to_sign: Dict[str, str] = {
            "host": self.host,
            "x-amz-content-sha256": payload_hash,
            "x-amz-date": amz_date,
        }
        if content_type:
            headers_to_sign["content-type"] = content_type

        sorted_keys = sorted(headers_to_sign.keys())
        signed_headers = ";".join(sorted_keys)
        canonical_headers = "".join(
            f"{k}:{headers_to_sign[k].strip()}\n" for k in sorted_keys
        )

        canonical_request = "\n".join(
            [
                method,
                canonical_uri,
                "",
                canonical_headers,
                signed_headers,
                payload_hash,
            ]
        )

        string_to_sign = "\n".join(
            [
                "AWS4-HMAC-SHA256",
                amz_date,
                scope,
                _sha256_hex(canonical_request.encode("utf-8")),
            ]
        )

        k_date = _hmac_sha256(f"AWS4{self.secret_access_key}".encode("utf-8"), date_stamp)
        k_region = _hmac_sha256(k_date, region)
        k_service = _hmac_sha256(k_region, service)
        signing_key = _hmac_sha256(k_service, "aws4_request")
        signature = hmac.new(
            signing_key, string_to_sign.encode("utf-8"), hashlib.sha256
        ).hexdigest()

        req_headers: Dict[str, str] = {
            "Authorization": (
                f"AWS4-HMAC-SHA256 Credential={self.access_key_id}/{scope}, "
                f"SignedHeaders={signed_headers}, Signature={signature}"
            ),
            "x-amz-content-sha256": payload_hash,
            "x-amz-date": amz_date,
        }
        if content_type:
            req_headers["Content-Type"] = content_type

        return f"{self.endpoint}{canonical_uri}", req_headers

    def upload_file(
        self, local_path: Path, object_key: str, content_type: str
    ) -> str:
        """Uploads a file to Cloudflare R2 and returns the `r2:...` storage path."""
        clean_key = from_r2_storage_path(object_key)
        data = local_path.read_bytes()
        payload_hash = _sha256_hex(data)
        timeout = httpx.Timeout(connect=20.0, read=120.0, write=180.0, pool=20.0)

        last_exc: Optional[Exception] = None
        for attempt in range(1, 4):
            try:
                url, headers = self._build_signed_headers(
                    method="PUT",
                    object_key=clean_key,
                    payload_hash=payload_hash,
                    content_type=content_type,
                )
                with httpx.Client(http2=False, timeout=timeout) as client:
                    resp = client.put(url, headers=headers, content=data)
                if resp.status_code in (200, 201):
                    return to_r2_storage_path(clean_key)
                raise RuntimeError(
                    f"R2 upload failed (HTTP {resp.status_code}): {resp.text[:250]}"
                )
            except Exception as exc:
                last_exc = exc
                logger.warning(
                    "R2 upload attempt %d/3 failed for %s (%s)",
                    attempt,
                    clean_key,
                    exc,
                )
                if attempt < 3:
                    time.sleep(1.5 * attempt)

        raise RuntimeError(f"R2 upload failed after 3 attempts: {last_exc}")

    def download_file(self, storage_path: str, destination: Path) -> Path:
        """Streams an object from Cloudflare R2 directly to `destination`."""
        clean_key = from_r2_storage_path(storage_path)
        destination.parent.mkdir(parents=True, exist_ok=True)
        empty_hash = _sha256_hex(b"")
        timeout = httpx.Timeout(connect=20.0, read=180.0, write=60.0, pool=20.0)

        last_exc: Optional[Exception] = None
        for attempt in range(1, 4):
            try:
                url, headers = self._build_signed_headers(
                    method="GET",
                    object_key=clean_key,
                    payload_hash=empty_hash,
                )
                with httpx.Client(http2=False, timeout=timeout) as client:
                    with client.stream("GET", url, headers=headers) as resp:
                        if resp.status_code != 200:
                            body = resp.read().decode("utf-8", errors="ignore")
                            raise RuntimeError(
                                f"R2 download failed (HTTP {resp.status_code}): {body[:250]}"
                            )
                        with destination.open("wb") as fh:
                            for chunk in resp.iter_bytes(chunk_size=1024 * 256):
                                fh.write(chunk)
                return destination
            except Exception as exc:
                last_exc = exc
                logger.warning(
                    "R2 download attempt %d/3 failed for %s (%s)",
                    attempt,
                    clean_key,
                    exc,
                )
                if attempt < 3:
                    time.sleep(1.5 * attempt)

        raise RuntimeError(f"R2 download failed after 3 attempts: {last_exc}")

    def delete_object(self, storage_path: str) -> None:
        """Deletes a single object from Cloudflare R2 (best-effort)."""
        clean_key = from_r2_storage_path(storage_path)
        empty_hash = _sha256_hex(b"")
        url, headers = self._build_signed_headers(
            method="DELETE",
            object_key=clean_key,
            payload_hash=empty_hash,
        )
        timeout = httpx.Timeout(connect=15.0, read=30.0, write=30.0, pool=15.0)
        with httpx.Client(http2=False, timeout=timeout) as client:
            client.delete(url, headers=headers)
