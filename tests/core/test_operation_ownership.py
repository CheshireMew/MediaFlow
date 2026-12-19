import asyncio
import threading
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from backend.api.v1.settings import create_router
from backend.application.request_work import await_connected
from backend.application.editor_service import EditorApplicationService
from backend.application.settings_service import SettingsApplicationService
from backend.core.container import ServiceContainer, Services
from backend.core.owned_work import OwnedWorkRegistry, check_work_control
from backend.core.shutdown import ShutdownError
from backend.core.ws_notifier import WebSocketNotifier
from backend.models.editor_contracts import EditorPreviewMediaRequest
from backend.models.application_errors import RequestDisconnectedError
from backend.runtime.application_runtime import ApplicationRuntime
from backend.runtime.backend_bootstrap import BackendBootstrap
from backend.services.runtime_tools.downloads import download_with_resume
from backend.services.task_lifecycle_coordinator import TaskLifecycleCoordinator


async def test_preview_lane_is_available_while_background_tasks_are_saturated_and_shutdown_owns_both(tmp_path, monkeypatch):
    registry = OwnedWorkRegistry()
    started = [threading.Event(), threading.Event()]
    release = threading.Event()
    finished = []

    def work(index):
        started[index].set()
        try:
            assert release.wait(3)
        finally:
            finished.append(index)

    background = [asyncio.create_task(registry.run(work, index)) for index in range(2)]
    try:
        assert all(await asyncio.gather(*(asyncio.to_thread(event.wait, 2) for event in started)))
        source = tmp_path / "preview.mp4"
        source.write_bytes(b"media")
        monkeypatch.setattr("backend.application.waveform_service.resolve_waveform_binary", lambda *_args, **_kwargs: b"cached waveform")
        editor = EditorApplicationService(highlight_application=None, settings_application=None, work_registry=registry)
        preview = EditorPreviewMediaRequest.model_validate({"video_ref": {"path": str(source), "name": source.name}})
        assert await asyncio.wait_for(editor.resolve_waveform(preview, max_points=10), .5) == b"cached waveform"
        closing = asyncio.create_task(registry.close())
        await asyncio.sleep(0)
        assert not closing.done()
    finally:
        release.set()
    await asyncio.wait_for(closing, 2)
    await asyncio.gather(*background, return_exceptions=True)
    assert sorted(finished) == [0, 1]
    assert not registry._active


async def test_shutdown_attempts_all_resources_and_retains_errors_after_task_persistence_fails(monkeypatch):
    import backend.core.database as db

    closed = []
    container = ServiceContainer()

    async def fail_tasks():
        closed.append("tasks")
        raise OSError("task database write failed")

    async def close_work():
        closed.append("work")

    def close_asr():
        closed.append("asr")

    def fail_translator():
        closed.append("translator")
        raise OSError("client close failed")

    async def close_browser():
        closed.append("browser")

    database_close = AsyncMock()
    monkeypatch.setattr(db, "shutdown_db", database_close)
    for key, instance in (
        (Services.TASK_MANAGER, SimpleNamespace(shutdown_async=fail_tasks)),
        (Services.OWNED_WORK, SimpleNamespace(close=close_work)),
        (Services.ASR, SimpleNamespace(close=close_asr)),
        (Services.LLM_TRANSLATOR, SimpleNamespace(close=fail_translator)),
        (Services.BROWSER, SimpleNamespace(stop=close_browser)),
    ):
        container.override(key, instance)
    with pytest.raises(ShutdownError, match="task database write failed.*client close failed"):
        await ApplicationRuntime(container).stop()
    assert closed == ["tasks", "work", "asr", "translator", "browser"]
    database_close.assert_awaited_once()
    assert not container.is_instantiated(Services.OWNED_WORK)


async def test_failed_hydration_recovers_from_health_only_startup_without_task_api_requests(monkeypatch):
    import backend.services.task_lifecycle_coordinator as lifecycle

    failed = asyncio.Event()
    loads = 0

    async def load():
        nonlocal loads
        loads += 1
        if loads == 1:
            failed.set()
            raise OSError("temporary recovery read failure")
        return {}

    monkeypatch.setattr(lifecycle, "init_db", AsyncMock())
    coordinator = TaskLifecycleCoordinator(repository=SimpleNamespace(load_runtime_tasks=load),
        event_publisher=SimpleNamespace(publish_snapshot=AsyncMock()), get_tasks=lambda: {}, merge_tasks=lambda _: None,
        get_snapshot=lambda: [], start_workers=lambda: None)

    class Manager:
        @property
        def runtime_health_error(self):
            return coordinator.load_error

    container = ServiceContainer()
    container.override(Services.TASK_MANAGER, Manager())
    bootstrap = BackendBootstrap()
    bootstrap.configure(container)
    bootstrap._runtime = SimpleNamespace()
    bootstrap._health_status = "ready"
    await coordinator.warm_start()
    try:
        await asyncio.wait_for(failed.wait(), 1)
        assert bootstrap.health_snapshot()[0] == "starting"
        # No wait_until_loaded(), init(), or task HTTP call triggers this retry.
        await asyncio.wait_for(coordinator._tasks_loaded.wait(), 2)
        assert bootstrap.health_snapshot() == ("ready", None)
        assert loads == 2
    finally:
        await coordinator.stop()


async def test_failed_websocket_is_closed_so_the_client_can_reconnect():
    class Socket:
        def __init__(self, fail=False):
            self.fail, self.closed, self.messages = fail, False, []

        async def accept(self):
            pass

        async def send_json(self, message):
            if self.fail:
                raise TimeoutError("slow transport")
            self.messages.append(message)

        async def close(self, *, code):
            self.closed = code

    notifier = WebSocketNotifier()
    failed, healthy = Socket(fail=True), Socket()
    await notifier.connect(failed)
    await notifier.connect(healthy)
    await notifier.broadcast({"type": "queue_positions", "positions": {}})
    assert failed.closed == 1011
    assert failed not in notifier.active_connections
    reconnected = Socket()
    await notifier.connect(reconnected)
    await notifier.broadcast({"type": "queue_positions", "positions": {"new-task": 1}})
    assert reconnected.messages[-1]["positions"] == {"new-task": 1}
    assert healthy.messages[-1]["sequence"] == reconnected.messages[-1]["sequence"]


async def test_cancelled_tool_request_owns_and_cancels_the_physical_download(tmp_path, monkeypatch):
    import backend.services.runtime_tools.downloads as installer

    started, release, closed = threading.Event(), threading.Event(), threading.Event()
    reads = []

    class Response:
        status = 200

        def __enter__(self):
            return self

        def __exit__(self, *_args):
            closed.set()

        def read(self, _size):
            reads.append(True)
            started.set()
            assert release.wait(3)
            return b"partial download"

    monkeypatch.setattr(installer, "urlopen", lambda *_args, **_kwargs: Response())
    registry = OwnedWorkRegistry()
    application = SettingsApplicationService(SimpleNamespace(), work_registry=registry)
    monkeypatch.setattr(application, "install_faster_whisper_cli", lambda: download_with_resume(
        "https://example.invalid/tool", tmp_path / "tool.partial", expected_size=100))
    endpoint = next(route.endpoint for route in create_router(settings_application=application, asr_service=None).routes
                    if route.path.endswith("/install-faster-whisper-cli"))
    request = asyncio.create_task(endpoint(SimpleNamespace(is_disconnected=AsyncMock(return_value=False))))
    assert await asyncio.to_thread(started.wait, 2)
    try:
        request.cancel()
        await asyncio.sleep(.02)
        assert not request.done()
    finally:
        release.set()
    with pytest.raises(asyncio.CancelledError):
        await asyncio.wait_for(request, 2)
    assert closed.is_set() and len(reads) == 1
    assert not registry._active
    await registry.close()


async def test_disconnected_request_drains_owned_work_before_reporting_client_closure():
    registry = OwnedWorkRegistry()
    started, release, finished = threading.Event(), threading.Event(), threading.Event()
    detected = asyncio.Event()

    def work():
        started.set()
        try:
            assert release.wait(3)
        finally:
            finished.set()

    async def disconnected():
        if started.is_set():
            detected.set()
            return True
        return False

    request = asyncio.create_task(await_connected(disconnected, registry.run(work)))
    try:
        await asyncio.wait_for(detected.wait(), 2)
        await asyncio.sleep(0)
        assert not request.done()
        assert registry._active
    finally:
        release.set()
    with pytest.raises(RequestDisconnectedError) as failure:
        await asyncio.wait_for(request, 2)
    assert failure.value.code == "request_disconnected"
    assert finished.is_set() and not registry._active
    await registry.close()


async def test_shutdown_cancels_an_owned_installer_before_it_can_commit_settings():
    registry = OwnedWorkRegistry()
    started = threading.Event()
    committed = []

    def install():
        started.set()
        for _ in range(100):
            check_work_control()
            threading.Event().wait(.01)
        committed.append(True)

    running = asyncio.create_task(registry.run(install, lane="tools"))
    assert await asyncio.to_thread(started.wait, 2)
    await asyncio.wait_for(registry.close(), 2)
    await asyncio.gather(running, return_exceptions=True)
    assert not committed and not registry._active
