import io
import subprocess
import sys
import time
from types import SimpleNamespace

import pytest

from backend.config import settings
from backend.runtime.desktop_control import start_desktop_control
from backend.services.asr.cli_prewarm import CliPrewarmManager


def test_desktop_control_requests_shutdown_on_command_or_parent_eof():
    for text in ['{"version":1,"command":"shutdown"}\n', ""]:
        server = SimpleNamespace(should_exit=False)
        listener = start_desktop_control(server, io.StringIO(text))
        listener.join(1)
        assert not listener.is_alive()
        assert server.should_exit


@pytest.mark.skipif(sys.platform != "win32", reason="Windows standard handle inheritance")
def test_desktop_control_allows_spawn_while_waiting_for_shutdown():
    # Only change stdin in an isolated backend process. Keep the writer open
    # until the worker has exited, just as the desktop does during a download.
    script = r"""
import multiprocessing
import os
import sys
from types import SimpleNamespace
from backend.runtime.desktop_control import start_desktop_control

reader, writer = os.pipe()
os.dup2(reader, sys.stdin.fileno())
os.close(reader)
server = SimpleNamespace(should_exit=False)
listener = start_desktop_control(server, sys.stdin)
try:
    worker = multiprocessing.get_context("spawn").Process(target=os.getpid)
    worker.start()
    worker.join(5)
    assert worker.exitcode == 0, "worker blocked while the control pipe was open"
    assert listener.is_alive() and not server.should_exit
    os.write(writer, b'{"version":1,"command":"shutdown"}\n')
    listener.join(2)
    assert not listener.is_alive() and server.should_exit
finally:
    os.close(writer)
    listener.join(2)
"""
    subprocess.run([sys.executable, "-B", "-c", script], stdin=subprocess.DEVNULL, check=True, timeout=15)


def test_prewarm_close_waits_for_owned_process_and_thread(tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "TEMP_DIR", tmp_path)
    for field in ("_threads", "_processes", "_completed_profiles"):
        monkeypatch.setattr(CliPrewarmManager, field, {})
    monkeypatch.setattr(CliPrewarmManager, "_cancelled_profiles", set())
    monkeypatch.setattr(CliPrewarmManager, "profile_key", lambda *_args: (sys.executable, "base", "cpu"))
    model_dir = tmp_path / "cached-model"
    model_dir.mkdir()
    (model_dir / "model.bin").write_bytes(b"ok")
    (model_dir / "config.json").write_text('{"n_mels":80}')
    from backend.services.asr.model_download_service import ModelDownloadService
    ModelDownloadService._write_model_provenance(model_dir, source="modelscope",
        repository=ModelDownloadService().model_map["base"], revision="r1")
    manager = CliPrewarmManager(
        model_manager=SimpleNamespace(clear_loaded_model=lambda: None, get_cached_model_path=lambda _name: model_dir),
        adapter=SimpleNamespace(build_command=lambda _config: [sys.executable, "-B", "-c", "import time; time.sleep(30)"]),
    )
    assert manager.start()
    process = None
    try:
        deadline = time.monotonic() + 2
        while time.monotonic() < deadline:
            with manager._lock:
                process = next(iter(manager._processes.values()), None)
            if process:
                break
            time.sleep(0.01)
        assert process is not None
        manager.stop()
        assert process.poll() is not None
        assert not manager._threads
        assert not manager._processes
    finally:
        manager.stop()


def test_runtime_excludes_contending_process_before_recovery(tmp_path):
    from backend.runtime.desktop_control import own_runtime

    check = [sys.executable, "-B", "-c", (
        "import sys\nfrom pathlib import Path\n"
        "from backend.runtime.desktop_control import own_runtime\n"
        "with own_runtime(Path(sys.argv[1])): print('ready')"
    ), str(tmp_path)]
    with own_runtime(tmp_path):
        contender = subprocess.run(check, capture_output=True, text=True, timeout=10)
        assert contender.returncode != 0 and "runtime is busy" in contender.stderr
        assert not contender.stdout
        with own_runtime(tmp_path / "another"):
            pass
    assert subprocess.check_output(check, text=True, timeout=10).strip() == "ready"
