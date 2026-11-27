import hashlib
import json
import time
from typing import Dict, Optional

from loguru import logger

from backend.config import settings
from backend.core.task_control import TaskControlRequested
from backend.utils.atomic_files import write_json_atomic
from backend.utils.cache_maintenance import CacheMaintenance

CACHE_DIR = settings.TEMP_DIR / "translation_cache"
CACHE_MAX_AGE_DAYS = 7
CACHE_MAX_BYTES = 256 * 1024 * 1024
CACHE_PRUNE_INTERVAL_SECONDS = 5 * 60
CACHE_SCHEMA_VERSION = 3

_cache_maintenance = CacheMaintenance()



class TranslationCache:
    """Disk-based translation cache keyed by content hash, model, language, and mode."""

    def __init__(self):
        CACHE_DIR.mkdir(parents=True, exist_ok=True)

    @staticmethod
    def _key(texts: Dict[str, str], model: str, language: str, mode: str, request_identity: str = "") -> str:
        payload = json.dumps(texts, sort_keys=True, ensure_ascii=False)
        raw = f"v{CACHE_SCHEMA_VERSION}|{payload}|{model}|{language}|{mode}|{request_identity}"
        return hashlib.sha256(raw.encode("utf-8")).hexdigest()

    def get(self, texts: Dict[str, str], model: str, language: str, mode: str, *, request_identity: str = "") -> Optional[Dict[str, str]]:
        key = self._key(texts, model, language, mode, request_identity)
        path = CACHE_DIR / f"{key}.json"
        if not path.exists():
            return None

        try:
            age_days = (time.time() - path.stat().st_mtime) / 86400
            if age_days > CACHE_MAX_AGE_DAYS:
                path.unlink(missing_ok=True)
                return None
            data = json.loads(path.read_text("utf-8"))
            path.touch()
            logger.debug(f"[Cache] HIT for {len(texts)} segments ({key[:12]}...)")
            return data
        except Exception:
            return None

    def put(self, texts: Dict[str, str], model: str, language: str, mode: str, result: Dict[str, str], *, request_identity: str = ""):
        key = self._key(texts, model, language, mode, request_identity)
        path = CACHE_DIR / f"{key}.json"
        try:
            write_json_atomic(path, result)
        except TaskControlRequested:
            raise
        except Exception as exc:
            logger.warning(f"[Cache] Failed to write: {exc}")

    def cleanup(self):
        _cache_maintenance.maybe_prune(
            CACHE_DIR, max_bytes=CACHE_MAX_BYTES,
            max_age_seconds=CACHE_MAX_AGE_DAYS * 86400,
            interval_seconds=CACHE_PRUNE_INTERVAL_SECONDS,
        )
