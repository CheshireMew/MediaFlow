"""Thread-safe, interval-limited maintenance for independent disk caches."""
import threading
import time
from collections.abc import Iterable
from pathlib import Path

from backend.utils.bounded_cache import prune_cache_directory


class CacheMaintenance:
    def __init__(self, *, clock=time.monotonic):
        self._clock = clock
        self._lock = threading.Lock()
        self._last_pruned: dict[Path, float] = {}

    def maybe_prune(self, directory: Path, *, max_bytes: int, max_age_seconds: float,
                    interval_seconds: float, protected: Iterable[Path] = ()) -> bool:
        key = directory.resolve()
        with self._lock:
            now = self._clock()
            previous = self._last_pruned.get(key)
            if previous is not None and now - previous < interval_seconds:
                return False
            prune_cache_directory(directory, max_bytes=max_bytes,
                                  max_age_seconds=max_age_seconds, protected=protected)
            self._last_pruned[key] = now
            return True
