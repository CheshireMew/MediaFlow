from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from backend.core.container import ServiceContainer, Services
from backend.runtime.application_runtime import ApplicationRuntime


class FakeRuntimeContainer:
    def __init__(self, services):
        self._services = services
        self.accessed = []

    def has(self, name):
        return name in self._services

    def get(self, name):
        self.accessed.append(name)
        return self._services[name]


def test_app_runtime_starts_cli_prewarm_from_saved_asr_preferences():
    asr_service = SimpleNamespace(calls=[])
    asr_service.start_cli_prewarm = lambda **kwargs: asr_service.calls.append(kwargs) or True
    settings_manager = SimpleNamespace(
        get_asr_execution_preferences=lambda: SimpleNamespace(
            engine="cli",
            model="large-v2",
            device="cuda",
        )
    )
    container = FakeRuntimeContainer(
        {
            Services.SETTINGS_MANAGER: settings_manager,
            Services.ASR: asr_service,
        }
    )

    ApplicationRuntime(container)._start_asr_cli_prewarm()

    assert asr_service.calls == [{"model_name": "large-v2", "device": "cuda"}]


def test_app_runtime_does_not_start_cli_prewarm_for_builtin_engine():
    asr_service = SimpleNamespace(calls=[])
    asr_service.start_cli_prewarm = lambda **kwargs: asr_service.calls.append(kwargs) or True
    settings_manager = SimpleNamespace(
        get_asr_execution_preferences=lambda: SimpleNamespace(
            engine="builtin",
            model="large-v2",
            device="cuda",
        )
    )
    container = FakeRuntimeContainer(
        {
            Services.SETTINGS_MANAGER: settings_manager,
            Services.ASR: asr_service,
        }
    )

    ApplicationRuntime(container)._start_asr_cli_prewarm()

    assert asr_service.calls == []


@pytest.mark.asyncio
async def test_app_runtime_reaches_ready_boundary_only_after_task_runtime_is_warm():
    task_manager = SimpleNamespace(warm_start_async=AsyncMock())
    container = FakeRuntimeContainer({Services.TASK_MANAGER: task_manager})
    runtime = ApplicationRuntime(container)
    runtime.register_services = lambda: 17
    runtime.validate_runtime_contracts = lambda: None
    prewarm_calls: list[str] = []
    runtime._start_asr_cli_prewarm = lambda: prewarm_calls.append("prewarm")

    registered_count = await runtime.start()

    assert registered_count == 17
    task_manager.warm_start_async.assert_awaited_once()
    assert prewarm_calls == []
    await runtime._prewarm
    assert prewarm_calls == ["prewarm"]


@pytest.mark.asyncio
async def test_app_runtime_does_not_prewarm_asr_when_task_runtime_startup_fails():
    task_manager = SimpleNamespace(
        warm_start_async=AsyncMock(side_effect=RuntimeError("database unavailable"))
    )
    container = FakeRuntimeContainer({Services.TASK_MANAGER: task_manager})
    runtime = ApplicationRuntime(container)
    runtime.register_services = lambda: 17
    runtime.validate_runtime_contracts = lambda: None
    prewarm_calls: list[str] = []
    runtime._start_asr_cli_prewarm = lambda: prewarm_calls.append("prewarm")

    with pytest.raises(RuntimeError, match="database unavailable"):
        await runtime.start()

    assert prewarm_calls == []


def test_runtime_contract_validation_does_not_resolve_registered_services():
    class ValidationOnlyContainer:
        def get(self, _name):
            raise AssertionError("runtime validation must not instantiate services")

    ApplicationRuntime(ValidationOnlyContainer()).validate_runtime_contracts()


def test_api_dependency_wiring_keeps_heavy_services_lazy():
    container = ServiceContainer()
    instantiated: list[str] = []

    def register(name, instance):
        container.register(name, lambda: instance)

    register(Services.SETTINGS_MANAGER, SimpleNamespace())
    from backend.core.owned_work import OwnedWorkRegistry

    register(Services.OWNED_WORK, OwnedWorkRegistry())
    register(Services.TASK_MANAGER, SimpleNamespace())
    register(Services.WS_NOTIFIER, SimpleNamespace())
    for service in (
        Services.TASK_ORCHESTRATOR,
        Services.ANALYZER,
        Services.COOKIE_MANAGER,
        Services.ASR,
        Services.LLM_TRANSLATOR,
        Services.LLM_CLIENTS,
        Services.GLOSSARY,
    ):
        service_name = service.name

        def create_heavy(name=service_name):
            instantiated.append(name)
            return SimpleNamespace()

        container.register(service, create_heavy)

    dependencies = ApplicationRuntime(container).build_api_dependencies()

    assert dependencies.task_manager is container.get(Services.TASK_MANAGER)
    assert instantiated == []


async def test_translation_and_highlights_share_clients_closed_after_owned_work(tmp_path, monkeypatch):
    import instructor
    import openai

    from backend.application.highlight_service import LlmHighlightResponse
    from backend.models.subtitle_contracts import SubtitleSegment
    from backend.services.translator import translation_cache
    from backend.services.video.media_prober import MediaProber

    events, created = [], []

    class Client:
        def __init__(self, **_kwargs):
            self.chat = SimpleNamespace(completions=SimpleNamespace(create=lambda **_: LlmHighlightResponse()))
            self.close_calls = 0
            created.append(self)

        def close(self):
            self.close_calls += 1
            events.append("clients closed")

    monkeypatch.setattr(openai, "OpenAI", Client)
    monkeypatch.setattr(instructor, "patch", lambda client: client)
    monkeypatch.setattr(translation_cache, "CACHE_DIR", tmp_path / "cache")
    monkeypatch.setattr(MediaProber, "get_duration", lambda _: 30)
    provider = SimpleNamespace(id="provider", api_key="key", base_url="https://example.invalid", model="model")
    container = ServiceContainer()
    runtime = ApplicationRuntime(container)
    runtime.register_services()
    container.override(Services.SETTINGS_MANAGER, SimpleNamespace(get_active_llm_provider=lambda: provider))
    container.override(Services.GLOSSARY, SimpleNamespace())
    dependencies = runtime.build_api_dependencies()
    translator = container.get(Services.LLM_TRANSLATOR)
    shared = container.get(Services.LLM_CLIENTS)
    assert translator._client_factory is shared
    assert translator._client_factory.get_client()[0] is shared.get_client()[0]
    for _ in range(2):
        dependencies.editor._highlight.detect(video_path="memory.mp4",
            subtitle_segments=[SubtitleSegment(id="1", start=0, end=1, text="text")],
            max_candidates=1, min_duration=1, max_duration=30)
    assert len(created) == 1
    translator.close()
    assert created[0].close_calls == 0
    work = container.get(Services.OWNED_WORK)
    close_work = work.close

    async def drain():
        await close_work()
        events.append("work drained")

    monkeypatch.setattr(work, "close", drain)
    await runtime.stop()
    assert events == ["work drained", "clients closed"]
    assert created[0].close_calls == 1
    shared.close()
    assert created[0].close_calls == 1
    with pytest.raises(RuntimeError, match="closed"):
        shared.get_client()
