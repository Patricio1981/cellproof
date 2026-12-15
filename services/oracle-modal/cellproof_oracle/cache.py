"""Content-addressed workbook cache keyed by SHA-256 of the raw ``.xlsx`` bytes."""

from __future__ import annotations

import hashlib
import os
import re
import tempfile
from pathlib import Path
from typing import Optional

DEFAULT_CACHE_DIR = "/tmp/cellproof_cache"
_HASH_RE = re.compile(r"^[0-9a-fA-F]{64}$")


class InvalidWorkbookHash(ValueError):
    pass


def cache_dir() -> Path:
    path = Path(os.environ.get("CELLPROOF_CACHE_DIR", DEFAULT_CACHE_DIR))
    path.mkdir(parents=True, exist_ok=True)
    return path


def sha256_hex(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest().lower()


def validate_hash(workbook_hash: str) -> str:
    if not isinstance(workbook_hash, str) or not _HASH_RE.fullmatch(workbook_hash):
        raise InvalidWorkbookHash(
            "workbookHash must be the 64-character SHA-256 hex digest of the raw .xlsx bytes"
        )
    return workbook_hash.lower()


def cache_path(workbook_hash: str) -> Path:
    return cache_dir() / f"{validate_hash(workbook_hash)}.xlsx"


def lookup(workbook_hash: str) -> Optional[Path]:
    path = cache_path(workbook_hash)
    return path if path.is_file() else None


def store(data: bytes, workbook_hash: Optional[str] = None) -> Path:
    """Persist workbook bytes atomically and return the cache path."""
    digest = validate_hash(workbook_hash) if workbook_hash else sha256_hex(data)
    target = cache_dir() / f"{digest}.xlsx"
    if target.is_file():
        return target
    fd, tmp_name = tempfile.mkstemp(prefix=".cellproof_", suffix=".xlsx", dir=str(target.parent))
    try:
        with os.fdopen(fd, "wb") as fh:
            fh.write(data)
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp_name, target)
    finally:
        if os.path.exists(tmp_name):
            os.unlink(tmp_name)
    return target
