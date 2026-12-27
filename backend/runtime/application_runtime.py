import asyncio

from loguru import logger

from backend.core.container import Services
from backend.core.shutdown import finish_shutdown


class ApplicationRuntime:
    def __init__(self, container):
        self._container = container
        self._prewarm = None

    def register_services(self) -> int:
        from backend.runtime.service_registry import register_all_services

        return register_all_services(self._container)

    def validate_runtime_contracts(self) -> None:
        from backend.contracts import pipeline_step_names
        from backend.models.pipeline_contracts import PIPELINE_STEP_PARAM_MODELS
        from backend.runtime.service_registry import configured_pipeline_step_names

        configured_steps = configured_pipeline_step_names()
        catalog_steps = pipeline_step_names()
        model_steps = set(PIPELINE_STEP_PARAM_MODELS)
        if configured_steps != catalog_steps or configured_steps != model_steps:
            raise RuntimeError(
                "Pipeline step model/catalog mismatch: "
                f"registered={sorted(configured_steps)}, "
                f"catalog={sorted(catalog_steps)}, models={sorted(model_steps)}"
            )

    async def start(self) -> int:
        registered_count = self.register_services()
        self.validate_runtime_contracts()
        # Readiness means the database and task queue can accept work. Task
        # history hydration may continue in the background after this boundary.
        await self._container.get(Services.TASK_MANAGER).warm_start_async()
        self._prewarm = asyncio.create_task(self._prewarm_background())
        return registered_count

    async def _prewarm_background(self):
        try:
            if self._container.has(Services.OWNED_WORK):
                await self._container.get(Services.OWNED_WORK).run(self._start_asr_cli_prewarm, lane="tools")
            else:
                await asyncio.to_thread(self._start_asr_cli_prewarm)
        except Exception as exc:
            logger.warning("Optional transcription prewarm skipped: {}", exc)

    def build_api_dependencies(self):
        from backend.application.audio_service import AudioApplicationService
        from backend.application.download_service import DownloadApplicationService
        from backend.application.editor_service import EditorApplicationService
        from backend.application.glossary_service import GlossaryApplicationService
        from backend.application.highlight_service import HighlightApplicationService
        from backend.application.settings_service import SettingsApplicationService
        from backend.application.transcription_service import (
            TranscriptionApplicationService,
        )
        from backend.application.translation_service import (
            TranslationApplicationService,
        )
        from backend.runtime.api_dependencies import ApiDependencies

        task_orchestrator = self._container.lazy(Services.TASK_ORCHESTRATOR)
        settings_manager = self._container.get(Services.SETTINGS_MANAGER)
        work_registry = self._container.get(Services.OWNED_WORK)
        settings_application = SettingsApplicationService(settings_manager, work_registry=work_registry)
        highlight_application = HighlightApplicationService(self._container.lazy(Services.LLM_CLIENTS))
        return ApiDependencies(
            audio=AudioApplicationService(work_registry=work_registry),
            download=DownloadApplicationService(
                analyzer=self._container.lazy(Services.ANALYZER),
                cookie_manager=self._container.lazy(Services.COOKIE_MANAGER),
            ),
            transcription=TranscriptionApplicationService(
                self._container.lazy(Services.ASR), work_registry=work_registry,
            ),
            translation=TranslationApplicationService(
                self._container.lazy(Services.LLM_TRANSLATOR), work_registry=work_registry,
            ),
            task_manager=self._container.get(Services.TASK_MANAGER),
            task_orchestrator=task_orchestrator,
            websocket_notifier=self._container.get(Services.WS_NOTIFIER),
            settings=settings_application,
            glossary=GlossaryApplicationService(
                self._container.lazy(Services.GLOSSARY)
            ),
            editor=EditorApplicationService(
                highlight_application=highlight_application,
                settings_application=settings_application,
                work_registry=work_registry,
            ),
            asr_service=self._container.lazy(Services.ASR),
        )

    def _start_asr_cli_prewarm(self) -> None:
        if not self._container.has(Services.SETTINGS_MANAGER) or not self._container.has(Services.ASR):
            return

        settings_manager = self._container.get(Services.SETTINGS_MANAGER)
        preferences = settings_manager.get_asr_execution_preferences()
        if preferences.engine != "cli":
            return

        started = self._container.get(Services.ASR).start_cli_prewarm(
            model_name=preferences.model,
            device=preferences.device,
        )
        if started:
            logger.info(
                "Faster-Whisper CLI prewarm scheduled from ASR preferences: model={} device={}",
                preferences.model,
                preferences.device,
            )

    async def stop(self) -> None:
        from functools import partial

        from backend.core.database import shutdown_db

        if self._prewarm is not None:
            self._prewarm.cancel()
            await asyncio.gather(self._prewarm, return_exceptions=True)
            self._prewarm = None
        steps = []
        for key, method, threaded in (
            (Services.TASK_MANAGER, "shutdown_async", False),
            (Services.OWNED_WORK, "close", False),
            (Services.ASR, "close", True),
            (Services.LLM_TRANSLATOR, "close", False),
            (Services.LLM_CLIENTS, "close", False),
            (Services.BROWSER, "stop", False),
        ):
            if self._container.is_instantiated(key):
                close = getattr(self._container.get(key), method)
                steps.append((key.name, partial(asyncio.to_thread, close) if threaded else close))
        steps.extend([("database", shutdown_db), ("container", self._container.reset)])
        await finish_shutdown(steps)
