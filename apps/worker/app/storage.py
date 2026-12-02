"""Shared object storage abstraction for Nunexa Python worker (Local + S3/R2)."""

from __future__ import annotations

import hashlib
import hmac
import http.client
import os
import shutil
import tempfile
import urllib.parse
from abc import ABC, abstractmethod
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator

try:
    import boto3  # type: ignore
    from botocore.config import Config as BotoConfig  # type: ignore
    from botocore.exceptions import ClientError  # type: ignore

    _HAS_BOTO3 = True
except ModuleNotFoundError:  # pragma: no cover - fallback active in minimal envs
    boto3 = None  # type: ignore
    BotoConfig = None  # type: ignore
    ClientError = Exception  # type: ignore
    _HAS_BOTO3 = False

CHUNK_SIZE = 64 * 1024


class StorageError(RuntimeError):
    code = "STORAGE_ERROR"


class StorageObjectNotFoundError(StorageError, FileNotFoundError):
    code = "STORAGE_OBJECT_MISSING"


class InvalidStorageKeyError(StorageError, ValueError):
    code = "INVALID_STORAGE_KEY"


class StorageConfigurationError(StorageError):
    code = "STORAGE_NOT_CONFIGURED"


class StorageUnavailableError(StorageError):
    code = "STORAGE_UNAVAILABLE"


def normalize_storage_key(raw_key: str) -> str:
    if not raw_key or not isinstance(raw_key, str):
        raise InvalidStorageKeyError("Storage key is required")
    trimmed = raw_key.strip()
    if not trimmed or trimmed == "pending":
        raise InvalidStorageKeyError("Storage key is not finalized")
    if "\x00" in trimmed or "\\" in trimmed or trimmed.startswith("/"):
        raise InvalidStorageKeyError("Storage key contains invalid path characters")
    parts = trimmed.split("/")
    if any(not p or p in {".", ".."} for p in parts):
        raise InvalidStorageKeyError("Storage key contains disallowed path segment")
    return "/".join(parts)


def upload_root() -> Path:
    raw = os.environ.get("LOCAL_UPLOAD_DIR", "./.tmp/uploads")
    p = Path(raw)
    if p.is_absolute():
        return p.resolve()
    return (Path.cwd() / ".." / ".." / raw).resolve()


class StorageProvider(ABC):
    kind: str

    @abstractmethod
    def head_object(self, key: str) -> dict[str, Any] | None: ...

    @abstractmethod
    def exists(self, key: str) -> bool: ...

    @abstractmethod
    def download_to_path(self, key: str, dest_path: Path) -> Path: ...

    @abstractmethod
    def put_bytes(
        self, key: str, data: bytes, content_type: str = "application/octet-stream"
    ) -> None: ...

    @abstractmethod
    def delete_object(self, key: str) -> bool: ...


class LocalStorageProvider(StorageProvider):
    kind = "local"

    def __init__(self, root_dir: Path | None = None) -> None:
        self.root_dir = (root_dir or upload_root()).resolve()

    def resolve_path(self, raw_key: str) -> Path:
        key = normalize_storage_key(raw_key)
        resolved = (self.root_dir / key).resolve()
        try:
            resolved.relative_to(self.root_dir)
        except ValueError as err:
            raise InvalidStorageKeyError("Storage key escapes upload root") from err
        return resolved

    def head_object(self, key: str) -> dict[str, Any] | None:
        path = self.resolve_path(key)
        if not path.is_file():
            return None
        stat = path.stat()
        return {"key": normalize_storage_key(key), "content_length": stat.st_size}

    def exists(self, key: str) -> bool:
        return self.resolve_path(key).is_file()

    def download_to_path(self, key: str, dest_path: Path) -> Path:
        src = self.resolve_path(key)
        if not src.is_file():
            raise StorageObjectNotFoundError(f"Missing local upload: {normalize_storage_key(key)}")
        dest_path.parent.mkdir(parents=True, exist_ok=True)
        with src.open("rb") as f_in, dest_path.open("wb") as f_out:
            shutil.copyfileobj(f_in, f_out, length=CHUNK_SIZE)
        return dest_path

    def put_bytes(
        self, key: str, data: bytes, content_type: str = "application/octet-stream"
    ) -> None:
        dest = self.resolve_path(key)
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(data)

    def delete_object(self, key: str) -> bool:
        path = self.resolve_path(key)
        existed = path.exists()
        path.unlink(missing_ok=True)
        cur = path.parent
        while cur != self.root_dir and self.root_dir in cur.parents:
            if not cur.exists() or any(cur.iterdir()):
                break
            cur.rmdir()
            cur = cur.parent
        return existed


def _sign_v4_headers(
    *,
    method: str,
    url: urllib.parse.ParseResult,
    region: str,
    access_key: str,
    secret_key: str,
    payload_hash: str,
    extra_headers: dict[str, str] | None = None,
) -> dict[str, str]:
    now = datetime.now(timezone.utc)
    amz_date = now.strftime("%Y%m%dT%H%M%SZ")
    date_stamp = now.strftime("%Y%m%d")
    host = url.netloc
    canonical_uri = urllib.parse.quote(url.path or "/", safe="/~-._")
    canonical_querystring = url.query

    headers: dict[str, str] = {
        "host": host,
        "x-amz-date": amz_date,
        "x-amz-content-sha256": payload_hash,
    }
    if extra_headers:
        for k, v in extra_headers.items():
            headers[k.lower()] = v

    sorted_keys = sorted(headers.keys())
    canonical_headers = "".join(f"{k}:{headers[k].strip()}\n" for k in sorted_keys)
    signed_headers = ";".join(sorted_keys)
    canonical_request = "\n".join(
        [
            method.upper(),
            canonical_uri,
            canonical_querystring,
            canonical_headers,
            signed_headers,
            payload_hash,
        ]
    )

    credential_scope = f"{date_stamp}/{region}/s3/aws4_request"
    string_to_sign = "\n".join(
        [
            "AWS4-HMAC-SHA256",
            amz_date,
            credential_scope,
            hashlib.sha256(canonical_request.encode("utf-8")).hexdigest(),
        ]
    )

    def _hmac(key: bytes, msg: str) -> bytes:
        return hmac.new(key, msg.encode("utf-8"), hashlib.sha256).digest()

    k_date = _hmac(f"AWS4{secret_key}".encode("utf-8"), date_stamp)
    k_region = _hmac(k_date, region)
    k_service = _hmac(k_region, "s3")
    k_signing = _hmac(k_service, "aws4_request")
    signature = hmac.new(k_signing, string_to_sign.encode("utf-8"), hashlib.sha256).hexdigest()

    headers["authorization"] = (
        f"AWS4-HMAC-SHA256 Credential={access_key}/{credential_scope}, "
        f"SignedHeaders={signed_headers}, Signature={signature}"
    )
    return headers


class _StdlibSigV4S3Client:
    """Minimal pure-stdlib S3/R2 HTTP streaming client using AWS Signature V4."""

    def __init__(
        self,
        *,
        bucket: str,
        region: str,
        endpoint: str | None,
        access_key: str,
        secret_key: str,
        force_path_style: bool,
    ) -> None:
        self.bucket = bucket
        self.region = region
        self.endpoint = (endpoint or f"https://s3.{region}.amazonaws.com").rstrip("/")
        self.access_key = access_key
        self.secret_key = secret_key
        self.force_path_style = force_path_style

    def _build_url(self, key: str) -> urllib.parse.ParseResult:
        parsed = urllib.parse.urlparse(self.endpoint)
        encoded_key = urllib.parse.quote(key, safe="/-._~")
        base_path = parsed.path.rstrip("/")
        if self.force_path_style:
            path = f"{base_path}/{self.bucket}/{encoded_key}"
            netloc = parsed.netloc
        else:
            path = f"{base_path}/{encoded_key}"
            netloc = f"{self.bucket}.{parsed.netloc}"
        return parsed._replace(path=path, netloc=netloc)

    def _request(
        self,
        method: str,
        key: str,
        *,
        body: bytes = b"",
        content_type: str | None = None,
    ) -> tuple[int, dict[str, str], http.client.HTTPResponse, http.client.HTTPConnection]:
        url = self._build_url(key)
        payload_hash = hashlib.sha256(body).hexdigest()
        extra: dict[str, str] = {}
        if content_type:
            extra["content-type"] = content_type
        if body or method in {"PUT"}:
            extra["content-length"] = str(len(body))
        headers = _sign_v4_headers(
            method=method,
            url=url,
            region=self.region,
            access_key=self.access_key,
            secret_key=self.secret_key,
            payload_hash=payload_hash,
            extra_headers=extra,
        )
        conn: http.client.HTTPConnection
        if url.scheme == "http":
            conn = http.client.HTTPConnection(url.hostname, url.port or 80, timeout=30)
        else:
            conn = http.client.HTTPSConnection(url.hostname, url.port or 443, timeout=30)

        target = url.path + (f"?{url.query}" if url.query else "")
        conn.request(method, target, body=body if body else None, headers=headers)
        resp = conn.getresponse()
        resp_headers = {k.lower(): v for k, v in resp.getheaders()}
        return resp.status, resp_headers, resp, conn

    def head_object(self, key: str) -> dict[str, Any] | None:
        status, hdrs, resp, conn = self._request("HEAD", key)
        try:
            resp.read()
            if status == 404:
                return None
            if status >= 400:
                raise StorageUnavailableError(f"Object head failed with HTTP {status}")
            return {
                "key": key,
                "content_length": int(hdrs.get("content-length") or 0),
                "content_type": hdrs.get("content-type"),
                "etag": (hdrs.get("etag") or "").strip('"'),
            }
        finally:
            conn.close()

    def download_to_path(self, key: str, dest_path: Path) -> Path:
        status, _hdrs, resp, conn = self._request("GET", key)
        try:
            if status == 404:
                resp.read()
                raise StorageObjectNotFoundError(f"Missing cloud object: {key}")
            if status >= 400:
                resp.read()
                raise StorageUnavailableError(f"Object download failed with HTTP {status}")
            dest_path.parent.mkdir(parents=True, exist_ok=True)
            with dest_path.open("wb") as f_out:
                while True:
                    chunk = resp.read(CHUNK_SIZE)
                    if not chunk:
                        break
                    f_out.write(chunk)
            return dest_path
        finally:
            conn.close()

    def put_bytes(self, key: str, data: bytes, content_type: str) -> None:
        status, _hdrs, resp, conn = self._request(
            "PUT", key, body=data, content_type=content_type
        )
        try:
            resp.read()
            if status >= 400:
                raise StorageUnavailableError(f"Object upload failed with HTTP {status}")
        finally:
            conn.close()

    def delete_object(self, key: str) -> bool:
        status, _hdrs, resp, conn = self._request("DELETE", key)
        try:
            resp.read()
            if status == 404:
                return False
            if status >= 400:
                raise StorageUnavailableError(f"Object delete failed with HTTP {status}")
            return True
        finally:
            conn.close()


class S3StorageProvider(StorageProvider):
    def __init__(
        self,
        *,
        kind: str,
        bucket: str,
        region: str,
        endpoint: str | None,
        access_key_id: str,
        secret_access_key: str,
        force_path_style: bool = True,
        client_override: Any = None,
    ) -> None:
        if not bucket or not access_key_id or not secret_access_key:
            raise StorageConfigurationError("Missing S3/R2 bucket or credentials")
        if kind == "r2" and not endpoint:
            raise StorageConfigurationError("STORAGE_ENDPOINT is required when STORAGE_PROVIDER=r2")

        self.kind = kind
        self.bucket = bucket
        self._client = client_override
        self._stdlib_client: _StdlibSigV4S3Client | None = None

        if self._client is None and _HAS_BOTO3:
            boto_cfg = BotoConfig(
                s3={"addressing_style": "path" if force_path_style else "virtual"}
            )
            self._client = boto3.client(
                "s3",
                region_name=region,
                endpoint_url=endpoint,
                aws_access_key_id=access_key_id,
                aws_secret_access_key=secret_access_key,
                config=boto_cfg,
            )
        elif self._client is None:
            self._stdlib_client = _StdlibSigV4S3Client(
                bucket=bucket,
                region=region,
                endpoint=endpoint,
                access_key=access_key_id,
                secret_key=secret_access_key,
                force_path_style=force_path_style,
            )

    @staticmethod
    def _is_not_found(err: Exception) -> bool:
        resp = getattr(err, "response", None) or {}
        code = str((resp.get("Error") or {}).get("Code") or "")
        status = (resp.get("ResponseMetadata") or {}).get("HTTPStatusCode")
        return status == 404 or code in {"NoSuchKey", "404", "NotFound"}

    def head_object(self, key: str) -> dict[str, Any] | None:
        norm = normalize_storage_key(key)
        if self._stdlib_client is not None:
            return self._stdlib_client.head_object(norm)
        try:
            res = self._client.head_object(Bucket=self.bucket, Key=norm)
            return {
                "key": norm,
                "content_length": int(res.get("ContentLength") or 0),
                "content_type": res.get("ContentType"),
                "etag": str(res.get("ETag") or "").strip('"'),
            }
        except ClientError as err:
            if self._is_not_found(err):
                return None
            raise StorageUnavailableError("Cloud storage head_object failed") from err

    def exists(self, key: str) -> bool:
        return self.head_object(key) is not None

    def download_to_path(self, key: str, dest_path: Path) -> Path:
        norm = normalize_storage_key(key)
        if self._stdlib_client is not None:
            return self._stdlib_client.download_to_path(norm, dest_path)
        try:
            res = self._client.get_object(Bucket=self.bucket, Key=norm)
            body = res["Body"]
            dest_path.parent.mkdir(parents=True, exist_ok=True)
            with dest_path.open("wb") as f_out:
                if hasattr(body, "iter_chunks"):
                    for chunk in body.iter_chunks(chunk_size=CHUNK_SIZE):
                        if chunk:
                            f_out.write(chunk)
                else:
                    while True:
                        chunk = body.read(CHUNK_SIZE)
                        if not chunk:
                            break
                        f_out.write(chunk)
            return dest_path
        except ClientError as err:
            if self._is_not_found(err):
                raise StorageObjectNotFoundError(f"Missing cloud object: {norm}") from err
            raise StorageUnavailableError("Cloud storage download failed") from err

    def put_bytes(
        self, key: str, data: bytes, content_type: str = "application/octet-stream"
    ) -> None:
        norm = normalize_storage_key(key)
        if self._stdlib_client is not None:
            self._stdlib_client.put_bytes(norm, data, content_type)
            return
        try:
            self._client.put_object(
                Bucket=self.bucket,
                Key=norm,
                Body=data,
                ContentType=content_type,
            )
        except Exception as err:
            raise StorageUnavailableError("Cloud storage put_bytes failed") from err

    def delete_object(self, key: str) -> bool:
        norm = normalize_storage_key(key)
        if self._stdlib_client is not None:
            return self._stdlib_client.delete_object(norm)
        try:
            self._client.delete_object(Bucket=self.bucket, Key=norm)
            return True
        except ClientError as err:
            if self._is_not_found(err):
                return False
            raise StorageUnavailableError("Cloud storage delete failed") from err


def is_legacy_local_fallback_enabled() -> bool:
    return os.environ.get("ALLOW_LEGACY_LOCAL_FALLBACK", "true").strip().lower() != "false"


def get_storage_provider() -> StorageProvider:
    raw = os.environ.get("STORAGE_PROVIDER", "").strip().lower()
    is_prod = os.environ.get("NODE_ENV", "").strip().lower() == "production" or (
        os.environ.get("NUNEXA_ENV", "").strip().lower() == "production"
    )

    if not raw:
        if is_prod and os.environ.get("ALLOW_LOCAL_STORAGE_IN_PROD", "").strip().lower() != "true":
            raise StorageConfigurationError(
                "STORAGE_PROVIDER must be set to r2 or s3 in production"
            )
        return LocalStorageProvider()

    if raw == "local":
        if is_prod and os.environ.get("ALLOW_LOCAL_STORAGE_IN_PROD", "").strip().lower() != "true":
            raise StorageConfigurationError(
                "STORAGE_PROVIDER=local is disallowed in production"
            )
        return LocalStorageProvider()

    if raw not in {"s3", "r2"}:
        raise StorageConfigurationError(f"Unsupported STORAGE_PROVIDER: {raw}")

    bucket = os.environ.get("STORAGE_BUCKET", "").strip()
    endpoint = os.environ.get("STORAGE_ENDPOINT", "").strip() or None
    region = (
        os.environ.get("STORAGE_REGION", "").strip()
        or os.environ.get("AWS_REGION", "").strip()
        or ("auto" if raw == "r2" else "us-east-1")
    )
    access_key = (
        os.environ.get("STORAGE_ACCESS_KEY_ID", "").strip()
        or os.environ.get("AWS_ACCESS_KEY_ID", "").strip()
    )
    secret_key = (
        os.environ.get("STORAGE_SECRET_ACCESS_KEY", "").strip()
        or os.environ.get("AWS_SECRET_ACCESS_KEY", "").strip()
    )
    force_raw = os.environ.get("STORAGE_FORCE_PATH_STYLE", "").strip().lower()
    force_path_style = (
        True if force_raw == "true" else False if force_raw == "false" else bool(endpoint)
    )

    return S3StorageProvider(
        kind=raw,
        bucket=bucket,
        region=region,
        endpoint=endpoint,
        access_key_id=access_key,
        secret_access_key=secret_key,
        force_path_style=force_path_style,
    )


@contextmanager
def open_storage_temp_file(storage_key: str, file_name: str | None = None) -> Iterator[Path]:
    """
    Download stored object (with optional legacy local fallback) to a secure temporary file
    and guarantee cleanup once extraction/parsing finishes.
    """
    norm_key = normalize_storage_key(storage_key)
    provider = get_storage_provider()
    safe_name = Path(file_name or norm_key).name or "document.bin"

    with tempfile.TemporaryDirectory(prefix="nunexa_doc_") as tmpdir:
        dest = Path(tmpdir) / safe_name
        try:
            provider.download_to_path(norm_key, dest)
        except StorageObjectNotFoundError:
            if provider.kind != "local" and is_legacy_local_fallback_enabled():
                LocalStorageProvider().download_to_path(norm_key, dest)
            else:
                raise
        yield dest


def delete_storage_object(storage_key: str) -> bool:
    if not storage_key or storage_key == "pending":
        return False
    norm_key = normalize_storage_key(storage_key)
    provider = get_storage_provider()
    deleted = False
    try:
        deleted = provider.delete_object(norm_key)
    finally:
        if provider.kind != "local" and is_legacy_local_fallback_enabled():
            local_deleted = LocalStorageProvider().delete_object(norm_key)
            deleted = deleted or local_deleted
    return deleted
