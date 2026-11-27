import io
import sys
import time
from types import SimpleNamespace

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


def test_prewarm_close_waits_for_owned_process_and_thread(tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "TEMP_DIR", tmp_path)
    for field in ("_threads", "_processes", "_completed_profiles"):
        monkeypatch.setattr(CliPrewarmManager, field, {})
    monkeypatch.setattr(CliPrewarmManager, "_cancelled_profiles", set())
    monkeypatch.setattr(CliPrewarmManager, "profile_key", lambda *_args: (sys.executable, "base", "cpu"))
    model_dir = tmp_path / "cached-model"
    model_dir.mkdir()
    (model_dir / "config.json").write_text("{}", encoding="utf-8")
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
