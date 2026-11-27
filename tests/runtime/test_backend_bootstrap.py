import asyncio
from unittest.mock import AsyncMock, MagicMock

import pytest

from backend.runtime.backend_bootstrap import BackendBootstrap


@pytest.mark.asyncio
async def test_bootstrap_reports_ready_only_after_runtime_and_routes_are_loaded(monkeypatch):
    bootstrap = BackendBootstrap()
    bootstrap.configure(object())

    class RuntimeStub:
        def build_api_dependencies(self):
            return object()

    runtime = RuntimeStub()
    start_runtime = AsyncMock(return_value=runtime)

    async def load_api_app(_dependencies):
        bootstrap._api_app = object()

    monkeypatch.setattr(bootstrap, "_start_runtime", start_runtime)
    monkeypatch.setattr(bootstrap, "_load_api_app", load_api_app)
    console_logger = MagicMock()
    monkeypatch.setattr("backend.runtime.backend_bootstrap.logger", console_logger)

    assert bootstrap.health_snapshot() == ("starting", None)
    await bootstrap.ensure_ready()

    assert bootstrap.health_snapshot() == ("ready", None)
    start_runtime.assert_awaited_once()
    await bootstrap.ensure_ready()
    console_logger.bind.assert_called_once_with(console_notice=True)
    console_logger.bind.return_value.info.assert_called_once()


@pytest.mark.asyncio
async def test_real_runtime_closes_resources_created_before_start_failure(monkeypatch):
    from types import SimpleNamespace
    from backend.core.container import ServiceContainer, Services
    from backend.core.owned_work import OwnedWorkRegistry
    from backend.runtime.application_runtime import ApplicationRuntime

    container = ServiceContainer()
    close_asr = MagicMock()
    work = OwnedWorkRegistry()

    async def fail_warm_start():
        container.get(Services.ASR)
        container.get(Services.OWNED_WORK)
        raise RuntimeError("warm start failed after resource creation")

    task_manager = SimpleNamespace(warm_start_async=fail_warm_start, shutdown_async=AsyncMock())

    def register(self):
        container.register(Services.TASK_MANAGER, lambda: task_manager)
        container.register(Services.ASR, lambda: SimpleNamespace(close=close_asr))
        container.register(Services.OWNED_WORK, lambda: work)
        return 3

    monkeypatch.setattr(ApplicationRuntime, "register_services", register)
    close_database = AsyncMock()
    monkeypatch.setattr("backend.core.database.shutdown_db", close_database)
    bootstrap = BackendBootstrap()
    bootstrap.configure(container)
    with pytest.raises(RuntimeError, match="warm start failed after resource creation"):
        await bootstrap.ensure_ready()
    task_manager.shutdown_async.assert_awaited_once()
    close_asr.assert_called_once()
    close_database.assert_awaited_once()
    assert not container.is_instantiated(Services.TASK_MANAGER)
    assert bootstrap._runtime is None


@pytest.mark.asyncio
@pytest.mark.parametrize("cancel", [False, True])
async def test_partial_runtime_start_is_closed_and_retryable(monkeypatch, cancel):
    import backend.runtime.application_runtime as runtime_module

    started, closed = asyncio.Event(), asyncio.Event()

    class PartialRuntime:
        def __init__(self, container):
            self.container = container

        async def start(self):
            started.set()
            if cancel:
                await asyncio.Event().wait()
            raise RuntimeError("partial startup")

        async def stop(self):
            closed.set()

    monkeypatch.setattr(runtime_module, "ApplicationRuntime", PartialRuntime)
    bootstrap = BackendBootstrap()
    bootstrap.configure(object())
    loading = asyncio.create_task(bootstrap.ensure_ready())
    await started.wait()
    if cancel:
        loading.cancel()
        with pytest.raises(asyncio.CancelledError):
            await loading
    else:
        with pytest.raises(RuntimeError, match="partial startup"):
            await loading
    assert closed.is_set(), "partially started resources have no cleanup owner"
    assert bootstrap._runtime is None
    await bootstrap.stop()
    monkeypatch.setattr(bootstrap, "_start_runtime", AsyncMock(return_value=MagicMock()))
    monkeypatch.setattr(bootstrap, "_load_api_app", AsyncMock())
    await bootstrap.ensure_ready()
    assert bootstrap.health_snapshot() == ("ready", None)


@pytest.mark.asyncio
async def test_bootstrap_keeps_a_stable_failure_for_process_level_recovery(monkeypatch):
    bootstrap = BackendBootstrap()
    bootstrap.configure(object())
    start_runtime = AsyncMock(side_effect=RuntimeError("dependency startup failed"))
    monkeypatch.setattr(bootstrap, "_start_runtime", start_runtime)

    with pytest.raises(RuntimeError, match="dependency startup failed"):
        await bootstrap.ensure_ready()

    assert bootstrap.health_snapshot() == ("failed", "dependency startup failed")
    with pytest.raises(RuntimeError, match="dependency startup failed"):
        await bootstrap.ensure_ready()
    start_runtime.assert_awaited_once()
