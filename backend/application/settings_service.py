from backend.core.owned_work import run_owned
from backend.models.settings_contracts import (
    CudaReadinessResponse,
    LLMProvider,
    UiStatePatch,
    UserPreferencesPatch,
    UserSettings,
)
from backend.services.llm_clients import temporary_llm_client
from backend.services.llm_io_logger import log_llm_messages, log_llm_response
from backend.services.runtime_diagnostics import RuntimeDiagnosticsService
from backend.services.runtime_tool_installer import RuntimeToolInstaller

OpenAI = None


class SettingsApplicationService:
    def __init__(self, settings_manager, work_registry=None):
        self._settings_manager = settings_manager
        self._tool_installer = RuntimeToolInstaller(settings_manager)
        self._work_registry = work_registry

    async def run_tool_update(self, tool: str):
        worker = {"yt-dlp": self.update_yt_dlp, "faster-whisper-cli": self.install_faster_whisper_cli}[tool]
        return await run_owned(worker, registry=self._work_registry, lane="tools")

    def get_settings(self) -> UserSettings:
        return self._settings_manager.get_settings()

    def get_cuda_readiness(self) -> CudaReadinessResponse:
        return RuntimeDiagnosticsService().cuda_readiness()

    def patch_preferences(self, patch: UserPreferencesPatch) -> UserSettings:
        return self._settings_manager.patch_preferences(patch)

    def patch_ui_state(self, patch: UiStatePatch) -> UserSettings:
        return self._settings_manager.patch_ui_state(patch)

    def set_active_provider(self, provider_id: str) -> dict[str, str]:
        self._settings_manager.set_active_provider(provider_id)
        return {"status": "success", "active_provider_id": provider_id}

    def test_provider_connection(
        self,
        *,
        base_url: str,
        api_key: str,
        model: str,
        name: str | None = None,
    ) -> dict[str, str]:
        if not base_url.strip():
            raise ValueError("Base URL is required")
        if not api_key.strip():
            raise ValueError("API key is required")
        if not model.strip():
            raise ValueError("Model is required")
        provider = LLMProvider(
            id="test-provider",
            name=name or "Test Provider",
            base_url=base_url,
            api_key=api_key,
            model=model,
            is_active=False,
        )
        with temporary_llm_client(provider, client_factory=OpenAI) as client:
            messages = [{"role": "user", "content": "Reply with OK."}]
            log_llm_messages("Provider connection test", messages)
            response = client.chat.completions.create(
                model=provider.model, messages=messages, max_tokens=3,
            )
            log_llm_response("Provider connection test", response)
        return {"status": "success", "message": "Connection successful"}

    def update_yt_dlp(self) -> dict[str, str | None]:
        return self._tool_installer.update_yt_dlp()

    def install_faster_whisper_cli(self) -> dict[str, str | None]:
        return self._tool_installer.install_faster_whisper_cli()
