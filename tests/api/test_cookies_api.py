from types import SimpleNamespace
from unittest.mock import MagicMock

from fastapi.testclient import TestClient

from backend.runtime.backend_bootstrap import _create_fastapi_app


class FakeDownloadApplication:
    def __init__(self) -> None:
        self.saved: tuple[str, list[dict]] | None = None

    def save_cookies(self, domain: str, cookies: list[dict]):
        self.saved = (domain, cookies)
        return self.cookie_status(domain)

    def cookie_status(self, domain: str) -> dict[str, str | bool]:
        return {
            "domain": domain,
            "has_valid_cookies": self.saved is not None,
            "cookie_path": f"D:/cookies/{domain}.txt",
        }

    def clear_cookies(self, domain: str) -> bool:
        return True


def test_bootstrapped_api_registers_cookie_save_and_status_routes():
    download = FakeDownloadApplication()
    dependencies = SimpleNamespace(
        audio=MagicMock(),
        download=download,
        editor=MagicMock(),
        transcription=MagicMock(),
        translation=MagicMock(),
        websocket_notifier=MagicMock(),
        task_manager=MagicMock(),
        task_orchestrator=MagicMock(),
        settings=MagicMock(),
        glossary=MagicMock(),
        asr_service=MagicMock(),
    )
    api_app, _router_count = _create_fastapi_app(dependencies)

    with TestClient(api_app) as client:
        save_response = client.post(
            "/api/v1/cookies/save",
            json={
                "domain": "example.com",
                "cookies": [{"name": "session", "value": "redacted"}],
            },
        )
        status_response = client.get("/api/v1/cookies/status/example.com")

    assert save_response.status_code == 200
    assert download.saved == (
        "example.com",
        [{"name": "session", "value": "redacted"}],
    )
    assert status_response.status_code == 200
    assert save_response.json() == status_response.json()
    assert status_response.json() == {
        "domain": "example.com",
        "has_valid_cookies": True,
        "cookie_path": "D:/cookies/example.com.txt",
    }


def test_analysis_exposes_auth_domain_only_for_login(isolated_api_client, monkeypatch):
    from backend.core.container import Services
    from backend.services.download_errors import classify_download_error, DownloadExtractionError
    analyzer = isolated_api_client.app.state.service_container.get(Services.ANALYZER)
    for message, code in [("Private video. Sign in", "auth_required"), ("HTTP Error 403: Forbidden. Sign in", "access_denied")]:
        async def analyze(url):
            raise DownloadExtractionError(classify_download_error(message, url=url))
        monkeypatch.setattr(analyzer, "analyze", analyze)
        response = isolated_api_client.post("/api/v1/analyze/", json={"url": "https://www.example.com/clip"})
        assert response.status_code == 400
        assert response.json()["code"] == code
        assert response.json()["details"] == ({"cookie_domain": "example.com"} if code == "auth_required" else {})
