import threading
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import Mock

import pytest

from backend.utils import cache_maintenance
from backend.utils.cache_maintenance import CacheMaintenance


def test_cache_maintenance_applies_interval_per_directory_and_forwards_policy(tmp_path, monkeypatch):
    now = [100.0]
    prune = Mock()
    monkeypatch.setattr(cache_maintenance, "prune_cache_directory", prune)
    owner = CacheMaintenance(clock=lambda: now[0])
    options = dict(max_bytes=1024, max_age_seconds=60, interval_seconds=10, protected=(tmp_path / "current",))
    assert owner.maybe_prune(tmp_path, **options)
    assert not owner.maybe_prune(tmp_path, **options)
    assert owner.maybe_prune(tmp_path / "other", **options)
    now[0] += 10
    assert owner.maybe_prune(tmp_path, **options)
    assert prune.call_count == 3
    prune.assert_called_with(tmp_path, max_bytes=1024, max_age_seconds=60, protected=options["protected"])


def test_concurrent_cache_requests_share_one_successful_cleanup(tmp_path, monkeypatch):
    prune = Mock()
    monkeypatch.setattr(cache_maintenance, "prune_cache_directory", prune)
    owner = CacheMaintenance(clock=lambda: 100)
    barrier = threading.Barrier(6)

    def run():
        barrier.wait(timeout=2)
        return owner.maybe_prune(tmp_path, max_bytes=1, max_age_seconds=1, interval_seconds=5)

    with ThreadPoolExecutor(max_workers=6) as pool:
        results = list(pool.map(lambda _: run(), range(6)))
    assert sum(results) == 1
    assert prune.call_count == 1


def test_failed_maintenance_remains_retryable_without_waiting_another_interval(tmp_path, monkeypatch):
    prune = Mock(side_effect=[OSError("temporarily unavailable"), None])
    monkeypatch.setattr(cache_maintenance, "prune_cache_directory", prune)
    owner = CacheMaintenance(clock=lambda: 100)
    options = dict(max_bytes=1, max_age_seconds=1, interval_seconds=100)
    with pytest.raises(OSError):
        owner.maybe_prune(tmp_path, **options)
    assert owner.maybe_prune(tmp_path, **options)
