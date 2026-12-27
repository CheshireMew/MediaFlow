"""Real HTTP submission, queue, SQLite and file ownership; controlled encoder."""
import threading
import time
import asyncio
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock
import pytest

from backend.config import settings
from backend.core.container import Services
from backend.models.settings_contracts import LLMProvider
from backend.services.translator.llm_translator import LLMTranslator


@pytest.mark.parametrize("case", ["unreadable_glossary", "provider_configured_during_download", "glossary_repaired_during_download"])
def test_unrelated_or_later_dependencies_do_not_block_downloads(isolated_api_client, monkeypatch, case):
    from backend.models.media_contracts import MediaReference, TaskArtifact, TaskResult
    from backend.models.subtitle_contracts import SubtitleSegment
    from backend.models.task_result_contracts import DownloadOutput, PipelineOutputs, TranscriptionOutput

    client = isolated_api_client
    container = client.app.state.service_container
    preferences = container.get(Services.SETTINGS_MANAGER)
    provider = [None]
    monkeypatch.setattr(preferences, "get_active_llm_provider", lambda: provider[0])
    glossary = settings.USER_DATA_DIR / "glossary.json"
    if case in {"unreadable_glossary", "glossary_repaired_during_download"}:
        glossary.write_text("not valid json", encoding="utf-8")
    if case == "glossary_repaired_during_download":
        provider[0] = LLMProvider(id="early", name="Early provider", model="early-model", api_key="test", base_url="https://example.invalid/v1")
    started, release = threading.Event(), threading.Event()
    downloads = []

    async def download(url, **kwargs):
        started.set()
        if case != "unreadable_glossary":
            assert await asyncio.to_thread(release.wait, 5)
        target = Path(kwargs["output_dir"]) / "input.wav"
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(b"downloaded audio")
        downloads.append(target)
        return TaskResult(success=True,
            artifacts=[TaskArtifact(kind="audio", role="output", ref=MediaReference(path=str(target), name=target.name, media_kind="audio"))],
            outputs=PipelineOutputs(download=DownloadOutput(id="download", title="Audio", duration=1,
                filename=target.name, source_url=url)))

    def transcribe(**kwargs):
        target = Path(kwargs["audio_path"]).with_suffix(".srt")
        target.write_text("1\n00:00:00,000 --> 00:00:01,000\nsource", encoding="utf-8")
        return TaskResult(success=True,
            artifacts=[TaskArtifact(kind="subtitle", role="output", ref=MediaReference(path=str(target), name=target.name))],
            outputs=PipelineOutputs(transcription=TranscriptionOutput(task_id=kwargs["task_id"], language="en",
                duration=1, text="source", segments=[SubtitleSegment(id="1", start=0, end=1, text="source")])))

    def translate(segments, **kwargs):
        assert provider[0] is not None
        assert "execution_settings" not in kwargs
        return [segment.model_copy(update={"text": "translated"}) for segment in segments]

    container.override(Services.DOWNLOADER, SimpleNamespace(download=download))
    container.override(Services.ASR, SimpleNamespace(transcribe=transcribe, close=lambda: None))
    container.override(Services.LLM_TRANSLATOR, SimpleNamespace(translate_segments=translate, close=lambda: None))
    steps = [{"step_name": "download", "params": {"url": "https://example.invalid/audio", "media_kind": "audio"}}]
    if case != "unreadable_glossary":
        steps.extend([{"step_name": "transcribe", "params": {}}, {"step_name": "translate", "params": {}}])
    try:
        response = client.post("/api/v1/pipeline/run", json={"steps": steps})
        assert response.status_code == 200, response.text
        assert started.wait(3)
        provider[0] = LLMProvider(id="late", name="Late provider", model="late-model", api_key="test", base_url="https://example.invalid/v1")
        if case == "glossary_repaired_during_download":
            glossary.write_text("[]", encoding="utf-8")
        release.set()
        completed = wait_completed(client, response.json()["task_id"])
        media = next(a for a in completed["result"]["artifacts"] if a["kind"] == "audio")
        assert len(downloads) == 1 and Path(media["ref"]["path"]).read_bytes() == b"downloaded audio"
        if case == "unreadable_glossary":
            error = client.get("/api/v1/glossary/")
            assert error.status_code == 500 and error.json()["code"] == "glossary_read_failed"
            assert glossary.read_text(encoding="utf-8") == "not valid json"
        else:
            assert completed["result"]["outputs"]["translation"]["segments"][0]["text"] == "translated"
    finally:
        release.set()


def test_queued_export_uses_submission_snapshot_and_preserves_previous_result(isolated_api_client):
    client = isolated_api_client
    container = client.app.state.service_container
    manager = container.get(Services.TASK_MANAGER)
    release = threading.Event()
    started = threading.Event()
    captured = []
    root = settings.WORKSPACE_DIR
    video, subtitle, watermark, alias = [root / name for name in ("source.mp4", "source.srt", "mark.png", "chosen.mp4")]
    for path, content in [(video, "video"), (subtitle, "submitted subtitles"), (watermark, "submitted watermark")]:
        path.write_text(content, encoding="utf-8")

    def encode(**kwargs):
        started.set()
        assert release.wait(5)
        captured.append((Path(kwargs["srt_path"]).read_text(encoding="utf-8"), Path(kwargs["watermark_path"]).read_text(encoding="utf-8")))
        target = Path(kwargs["output_path"])
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(captured[-1][0], encoding="utf-8")
        return str(target)

    container.override(Services.VIDEO_SYNTHESIS, SimpleNamespace(synthesize=encode))
    def media(path):
        return {"path": str(path), "name": path.name}
    from backend.services.task_assets import media_version
    alias.write_text("existing file", encoding="utf-8")
    def submit(crf):
        return client.post("/api/v1/pipeline/run", json={"pipeline_id": "snapshot-test", "steps": [{"step_name": "synthesize", "params": {
            "video_ref": media(video), "srt_ref": media(subtitle), "watermark_ref": media(watermark), "output_ref": media(alias), "overwrite_version": media_version(alias), "options": {"crf": crf}}}]})
    try:
        first = submit(18)
        assert first.status_code == 200, first.text
        first_id = first.json()["task_id"]
        assert started.wait(3)
        assert manager.get_task(first_id).execution_spec
        conflict = submit(28)
        assert conflict.status_code == 409 and conflict.json()["code"] == "task_output_conflict"
        subtitle.write_text("later subtitles", encoding="utf-8")
        watermark.write_text("later watermark", encoding="utf-8")
        release.set()
        first_task = wait_completed(client, first_id)
        first_path = Path(next(a["ref"]["path"] for a in first_task["result"]["artifacts"] if a["kind"] == "video"))
        assert captured == [("submitted subtitles", "submitted watermark")]
        assert first_path.read_text(encoding="utf-8") == "submitted subtitles"
        second = submit(28)
        assert second.status_code == 200, second.text
        second_task = wait_completed(client, second.json()["task_id"])
        second_path = Path(next(a["ref"]["path"] for a in second_task["result"]["artifacts"] if a["kind"] == "video"))
        assert second_path != first_path and alias.read_text(encoding="utf-8") == "later subtitles"
        assert first_path.read_text(encoding="utf-8") == "submitted subtitles"
        assert "execution_spec" not in first_task
        # Reload via public HTTP detail and history projection.
        assert client.get(f"/api/v1/tasks/{first_id}").json()["result"] == first_task["result"]
        assert len(client.get("/api/v1/tasks/").json()) == 2
    finally:
        release.set()


def wait_completed(client, task_id):
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline:
        task = client.get(f"/api/v1/tasks/{task_id}").json()
        if task["status"] in {"failed", "completed"}:
            assert task["status"] == "completed", task
            return task
        time.sleep(.02)
    raise AssertionError("Task completion timed out")


def test_translation_failure_stops_automatic_synthesis(isolated_api_client, monkeypatch):
    client = isolated_api_client
    container = client.app.state.service_container
    settings_manager = container.get(Services.SETTINGS_MANAGER)
    provider = LLMProvider(id="local", name="Test", base_url="https://test.invalid", api_key="test", model="test")
    monkeypatch.setattr(settings_manager, "get_active_llm_provider", lambda: provider)
    translator = LLMTranslator(settings_manager=settings_manager, glossary_service=container.get(Services.GLOSSARY))
    provider_client = Mock()
    provider_client.chat.completions.create.side_effect = RuntimeError("provider unavailable")
    monkeypatch.setattr(translator._client_factory, "get_client_for", lambda _: (provider_client, "test"))
    monkeypatch.setattr(translator._response_parser, "recover_structured_response_from_exception", lambda *a, **k: None)
    monkeypatch.setattr(translator._response_parser, "request_raw_structured_response", lambda *a, **k: None)
    monkeypatch.setattr(translator._cache, "get", lambda *a, **k: None)
    synthesize = Mock()
    container.override(Services.LLM_TRANSLATOR, translator)
    container.override(Services.VIDEO_SYNTHESIS, SimpleNamespace(synthesize=synthesize))
    source = settings.WORKSPACE_DIR / "translation.srt"
    source.write_text("1\n00:00:00,000 --> 00:00:01,000\nsource\n", encoding="utf-8")
    request = {"steps": [
        {"step_name": "translate", "params": {"segments": [{"id": "1", "start": 0, "end": 1, "text": "source"}],
            "context_ref": {"path": str(source), "name": source.name}, "target_language": "SimplifiedChinese"}},
        {"step_name": "synthesize", "params": {}}]}
    receipt = client.post("/api/v1/pipeline/run", json=request)
    assert receipt.status_code == 200, receipt.text
    task_id = receipt.json()["task_id"]
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline:
        task = client.get(f"/api/v1/tasks/{task_id}").json()
        if task["status"] == "failed":
            break
        time.sleep(.02)
    assert task["status"] == "failed" and "Translation service call failed" in task["error"]
    provider_client.chat.completions.create.assert_called_once()
    synthesize.assert_not_called()
    assert task["result"] is None
