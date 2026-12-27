import asyncio
import threading
import time
from pathlib import Path

import pytest

from backend.core.owned_work import OwnedWorkRegistry
from backend.core.task_control import TaskPauseRequested
from backend.services.downloader.worker import run_download


def _silent_child(pipe):
    with pipe:
        pipe.recv()
        pipe.send(("progress", (1, "started", {})))
        time.sleep(60)


@pytest.mark.asyncio
async def test_silent_download_stops_without_another_progress_hook(tmp_path):
    started = threading.Event()
    registry = OwnedWorkRegistry()

    def check():
        if started.is_set():
            raise TaskPauseRequested("paused")

    try:
        with pytest.raises(TaskPauseRequested):
            await asyncio.wait_for(
                registry.run(
                    run_download,
                    tmp_path,
                    {},
                    lambda *_: started.set(),
                    check,
                    target=_silent_child,
                    checkpoint=check,
                ),
                timeout=10,
            )
        assert started.is_set() and not registry._active
    finally:
        await registry.close()


def test_download_worker_returns_typed_result_without_network(tmp_path):
    original = tmp_path / "source.mp4"
    original.write_bytes(b"test video")
    output = tmp_path / "output"
    output.mkdir()
    result = run_download(
        tmp_path / "cookies",
        {
            "url": "https://example.invalid/local",
            "filename": "example",
            "local_source": str(original),
            "output_dir": str(output),
        },
        None,
        None,
    )
    assert result.success and Path(result.artifacts[0].ref.path).is_file()
    assert original.read_bytes() == b"test video"


def test_worker_preserves_error_code_without_persisting_it():
    from backend.models.media_contracts import TaskResult
    from backend.services.downloader.worker import encode_worker_result, decode_worker_result

    failure = TaskResult(success=False, error="Connection lost", error_code="network")
    received = decode_worker_result(encode_worker_result(failure))
    assert received.error_code == "network" and received.error == failure.error
    assert "error_code" not in received.model_dump(mode="json")
