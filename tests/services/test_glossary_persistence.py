import json
from unittest.mock import patch
from types import SimpleNamespace

import pytest

from backend.config import settings
from backend.models.application_errors import ApplicationError
from backend.services.translator.glossary_service import GlossaryService
from backend.application.glossary_service import GlossaryApplicationService
from backend.runtime.backend_bootstrap import _create_fastapi_app
from fastapi.testclient import TestClient


@pytest.mark.parametrize("operation", ["add", "update", "delete"])
def test_glossary_failed_commit_preserves_file_and_memory(tmp_path, operation):
    path = tmp_path / "glossary.json"
    service = GlossaryService(path)
    term = service.add_term("source", "target")
    before = path.read_bytes()
    with patch("backend.utils.atomic_files.os.replace", side_effect=PermissionError("controlled failure")):
        with pytest.raises(ApplicationError, match="No changes were committed") as failure:
            if operation == "add":
                service.add_term("new", "new target")
            elif operation == "update":
                service.update_term(term.id, {"target": "changed"})
            else:
                service.delete_term(term.id)
        assert failure.value.code == "glossary_save_failed"
    assert path.read_bytes() == before
    assert service.list_terms() == [term]
    assert GlossaryService(path).list_terms() == [term]
    assert service.update_term(term.id, {"target": "retry"}).target == "retry"
    assert GlossaryService(path).list_terms()[0].target == "retry"


def test_corrupt_glossary_is_preserved_and_not_replaced_with_empty_state(tmp_path):
    path = tmp_path / "glossary.json"
    path.write_text("{incomplete", encoding="utf-8")
    with pytest.raises(ApplicationError) as failure:
        GlossaryService(path)
    assert failure.value.code == "glossary_read_failed"
    assert path.read_text(encoding="utf-8") == "{incomplete"


def test_glossary_api_reports_commit_failure_without_claiming_success(tmp_path):
    service = GlossaryService(tmp_path / "glossary.json")
    dependencies = SimpleNamespace(**dict.fromkeys([
        "audio", "transcription", "translation", "task_orchestrator", "download",
        "websocket_notifier", "task_manager", "settings", "asr_service", "editor",
    ], object()), glossary=GlossaryApplicationService(service))
    app, _ = _create_fastapi_app(dependencies)
    with TestClient(app, raise_server_exceptions=False) as client:
        with patch("backend.utils.atomic_files.os.replace", side_effect=PermissionError("controlled failure")):
            response = client.post("/api/v1/glossary/", json={"source": "source", "target": "target"})
        assert response.status_code == 500
        assert response.json()["code"] == "glossary_save_failed"
        assert client.get("/api/v1/glossary/").json() == []


def test_legacy_glossary_upgrades_once_and_current_file_wins(tmp_path, monkeypatch):
    # The legacy producer wrote this same unversioned list schema at data/glossary.json.
    legacy_path = tmp_path / "data" / "glossary.json"
    legacy_producer = GlossaryService(legacy_path)
    original = legacy_producer.add_term("legacy source", "legacy target")
    monkeypatch.setattr(settings, "RUNTIME_DIR", tmp_path)
    monkeypatch.setattr(settings, "USER_DATA_DIR", tmp_path / "user_data")
    service = GlossaryService()
    assert service.list_terms() == [original]
    assert json.loads((tmp_path / "user_data" / "glossary.json").read_text("utf-8"))[0]["id"] == original.id
    service.update_term(original.id, {"target": "current target"})
    legacy_producer.update_term(original.id, {"target": "conflicting legacy"})
    assert GlossaryService().list_terms()[0].target == "current target"
    assert legacy_path.is_file()
