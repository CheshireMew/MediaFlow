import pytest

from backend.api.v1.settings import ProviderConnectionRequest
from backend.application.settings_service import SettingsApplicationService
from backend.services.runtime_diagnostics import (
    CudaReadinessResponse,
    RuntimeDependencyCheck,
)


def test_test_provider_connection_requires_fields():
    service = SettingsApplicationService(object())
    try:
        request = ProviderConnectionRequest(base_url="", api_key="key", model="gpt-4o")
        service.test_provider_connection(
            name=request.name,
            base_url=request.base_url,
            api_key=request.api_key,
            model=request.model,
        )
    except ValueError as exc:
        assert "Base URL is required" in str(exc)
    else:
        raise AssertionError("Expected ValueError for empty base URL")


def test_test_provider_connection_uses_openai_client(monkeypatch):
    service = SettingsApplicationService(object())
    calls = {}

    class FakeCompletions:
        def create(self, **kwargs):
            calls["kwargs"] = kwargs
            return {"id": "ok"}

    class FakeChat:
        def __init__(self):
            self.completions = FakeCompletions()

    class FakeClient:
        def __init__(self, **kwargs):
            calls["client_kwargs"] = kwargs
            self.chat = FakeChat()

        def close(self):
            calls["closed"] = True

    monkeypatch.setattr("backend.application.settings_service.OpenAI", FakeClient)

    request = ProviderConnectionRequest(
        name="Test",
        base_url="https://api.example.com/v1",
        api_key="secret",
        model="gpt-test",
    )
    service.test_provider_connection(
        name=request.name,
        base_url=request.base_url,
        api_key=request.api_key,
        model=request.model,
    )

    assert calls["client_kwargs"]["base_url"] == "https://api.example.com/v1"
    assert calls["client_kwargs"]["api_key"] == "secret"
    assert calls["kwargs"]["model"] == "gpt-test"
    assert calls["kwargs"]["max_tokens"] == 3
    assert calls["closed"] is True


def test_provider_connection_closes_the_client_when_the_request_fails(monkeypatch):
    from types import SimpleNamespace
    closed = []

    class Client:
        def __init__(self, **_kwargs):
            self.chat = SimpleNamespace(completions=SimpleNamespace(create=self.fail))

        def fail(self, **_kwargs):
            raise RuntimeError("provider failed")

        def close(self):
            closed.append(True)

    monkeypatch.setattr("backend.application.settings_service.OpenAI", Client)
    with pytest.raises(RuntimeError, match="provider failed"):
        SettingsApplicationService(object()).test_provider_connection(
            base_url="https://example.invalid", api_key="key", model="model",
        )
    assert closed == [True]


def test_cuda_readiness_endpoint(client, monkeypatch):
    readiness = CudaReadinessResponse(
        status="ready",
        summary="CUDA is ready.",
        gpu_name="GPU",
        driver_version="595.79",
        driver_cuda_capability="13.2",
        dependencies=[
            RuntimeDependencyCheck(
                key="cublas",
                label="cuBLAS",
                status="ready",
                detail="ok",
            )
        ],
        install_guidance=["CUDA is ready."],
    )
    monkeypatch.setattr(
        SettingsApplicationService,
        "get_cuda_readiness",
        lambda _self: readiness,
    )

    response = client.get("/api/v1/settings/cuda-readiness")

    assert response.status_code == 200
    assert response.json()["status"] == "ready"


def test_settings_writes_use_explicit_patch_endpoints(isolated_api_client):
    preference_response = isolated_api_client.patch(
        "/api/v1/settings/preferences",
        json={
            "language": "ja",
            "auto_execute_flow": True,
            "auto_trim_silence": True,
        },
    )
    assert preference_response.status_code == 200
    assert preference_response.json()["language"] == "ja"
    assert preference_response.json()["auto_trim_silence"] is True

    ui_state_response = isolated_api_client.patch(
        "/api/v1/settings/ui-state",
        json={"updates": {"editor": {"zoom": 1.25}}},
    )
    assert ui_state_response.status_code == 200
    assert ui_state_response.json()["language"] == "ja"
    assert ui_state_response.json()["ui_state"]["editor"] == {"zoom": 1.25}

    full_replace_response = isolated_api_client.post(
        "/api/v1/settings/",
        json={"language": "zh"},
    )
    assert full_replace_response.status_code == 405


def test_cli_preferences_reject_missing_file_and_report_live_availability(
    isolated_api_client, tmp_path, monkeypatch
):
    from backend.config import settings

    monkeypatch.setattr(settings, "TOOL_DIR", tmp_path / "tools")
    monkeypatch.setattr(settings, "BIN_DIR", tmp_path / "bin")
    cli = tmp_path / "faster-whisper-xxl.exe"
    invalid = isolated_api_client.patch(
        "/api/v1/settings/preferences", json={"faster_whisper_cli_path": str(cli)}
    )
    assert invalid.status_code == 400
    assert "executable is missing or invalid" in invalid.json()["message"]

    monkeypatch.setattr("backend.services.runtime_tool_readiness.validate_faster_whisper_cli", lambda *_: None)
    cli.write_bytes(b"test executable")
    saved = isolated_api_client.patch(
        "/api/v1/settings/preferences", json={"faster_whisper_cli_path": str(cli)}
    )
    assert saved.status_code == 200
    assert saved.json()["faster_whisper_cli_available"] is True

    cli.rename(tmp_path / "moved.exe")
    loaded = isolated_api_client.get("/api/v1/settings/")
    assert loaded.status_code == 200
    assert loaded.json()["faster_whisper_cli_available"] is False
