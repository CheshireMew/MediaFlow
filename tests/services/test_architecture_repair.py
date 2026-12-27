"""Regression boundaries from architecture audit A04–A13 and A18–A19."""
import asyncio
import json
import subprocess
import sys
import threading
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine
from sqlalchemy.orm import sessionmaker

from backend.application.pipeline_steps.synthesize import SynthesizeStep
from backend.application.pipeline_steps.download import DownloadStep
from backend.application.request_work import await_connected
from backend.config import settings
from backend.core.context import PipelineContext
from backend.core.owned_work import OwnedWorkRegistry, check_work_control
from backend.core.task_schema_migrations import _migrate_task_execution_spec_v11_to_v12
from backend.models.application_errors import ConflictError, DependencyUnavailableError, RequestDisconnectedError
from backend.models.glossary_contracts import GlossaryTerm
from backend.models.pipeline_contracts import PipelineRequest
from backend.models.settings_contracts import LLMProvider
from backend.models.subtitle_contracts import SubtitleSegment
from backend.models.task_model import Task
from backend.models.media_contracts import TaskResult, TaskArtifact, MediaReference
from backend.models.task_result_contracts import PipelineOutputs, DownloadOutput
from backend.runtime.backend_bootstrap import _create_fastapi_app
from backend.services.browser_service import BrowserService
from backend.services.downloader.config_builder import YtDlpConfigBuilder
from backend.services.downloader.service import DownloaderService
from backend.models.download_contracts import AnalyzeResult
from backend.services.platforms.douyin import DouyinPlatform
from backend.services.task_assets import file_identity, task_output_path
from backend.services.task_execution_planner import TaskExecutionPlanner, verify_execution_spec
from backend.services.task_lifecycle_coordinator import TaskLifecycleCoordinator
from backend.services.task_queue_runner import TaskQueueRunner
from backend.services.task_queue_view import TaskQueueView
from backend.services.task_repository import TaskRepository
from backend.services.task_runtime_state import TaskRuntimeState
from backend.services.translator.llm_translator import LLMTranslator
from backend.services.translator.translation_models import TranslationOutcome
from backend.services.translator.translation_session import capture_translation_settings
from backend.utils import atomic_files
from backend.utils.owned_process import run_process


@pytest.fixture
async def repository(tmp_path, monkeypatch):
    import backend.core.database as db
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'tasks.db'}")
    monkeypatch.setattr(db, "engine", engine)
    monkeypatch.setattr(db, "async_session_maker", sessionmaker(engine, class_=AsyncSession, expire_on_commit=False))
    await db.init_db()
    yield TaskRepository()
    await engine.dispose()


def ref(path):
    return {"path": str(path), "name": Path(path).name}


def test_download_names_are_readable_and_tasks_isolate_staging(tmp_path):
    builder = YtDlpConfigBuilder(tmp_path, runtime_options=SimpleNamespace(build_base=lambda **_: {}))
    variants = [builder.build_media_download(url=url, filename="Same title", resolution=resolution, codec=codec)["outtmpl"]
                for url, resolution, codec in [("https://x/a", "best", "best"), ("https://x/b", "best", "best"),
                                              ("https://x/a", "720", "best"), ("https://x/a", "best", "h264")]]
    assert {Path(path).name for path in variants} == {"Same title.%(ext)s"}


async def test_download_execution_resolves_a_fresh_direct_url_each_time(monkeypatch):
    page = "https://douyin.com/video/123"
    handler = SimpleNamespace(analyze=AsyncMock(side_effect=[
        AnalyzeResult(type="single", platform="test", id="123", title="same", url=page, direct_src=url)
        for url in ["https://cdn.invalid/first.mp4", "https://cdn.invalid/second.mp4"]]))
    downloader = DownloaderService(platform_factory=SimpleNamespace(get_handler=AsyncMock(return_value=handler)), cookie_manager=Mock())
    perform = Mock(return_value=object())
    monkeypatch.setattr(downloader.executor, "execute", perform)
    await downloader.download(page)
    await downloader.download(page)
    assert [call.kwargs["start_url"] for call in perform.call_args_list] == [page, page]
    assert [call.kwargs["url"] for call in perform.call_args_list] == ["https://cdn.invalid/first.mp4", "https://cdn.invalid/second.mp4"]


async def test_download_resume_reuses_only_the_current_tasks_directory(tmp_path, output_workspace):
    roots = []
    async def download(url, **kwargs):
        directory = Path(kwargs["output_dir"])
        roots.append(directory)
        directory.mkdir(parents=True, exist_ok=True)
        output = directory / "same-title.mp4"
        if not output.exists():
            output.write_text(kwargs["task_id"])
        return TaskResult(success=True, artifacts=[TaskArtifact(kind="video", role="output", ref=MediaReference(**ref(output)))],
            outputs=PipelineOutputs(download=DownloadOutput(id=kwargs["task_id"], title="same", duration=1, filename=output.name, source_url=url)))
    step = DownloadStep(downloader=SimpleNamespace(download=download), task_manager=SimpleNamespace())
    outputs = []
    for task_id in ("first", "first", "second"):
        ctx = PipelineContext()
        await step.execute(ctx, {"url": "https://example.invalid/media", "output_dir": str(tmp_path)}, task_id)
        outputs.append(Path(ctx.video_ref.path))
    assert len(roots) == 2 and roots[0] != roots[1]
    assert outputs[0] == outputs[1] and outputs[0] != outputs[2]
    assert outputs[0].parent == outputs[2].parent == tmp_path
    assert outputs[0].read_text() == "first" and outputs[2].read_text() == "second"


async def test_input_snapshots_and_execution_settings_survive_database_reload(tmp_path, monkeypatch, repository):
    monkeypatch.setattr(settings, "USER_DATA_DIR", tmp_path / "runtime")
    source, watermark, video = (tmp_path / name for name in ("input.srt", "watermark.png", "video.mp4"))
    for path, content in [(source, "submitted subtitles"), (watermark, "original watermark"), (video, "large media")]:
        path.write_text(content)
    provider = LLMProvider(id="p", name="Provider", base_url="https://test.invalid/v1", api_key="test-key", model="old-model")
    term = GlossaryTerm(id="t", source="term", target="原术语")
    manager = SimpleNamespace(get_active_llm_provider=lambda: provider)
    glossary = SimpleNamespace(list_terms=lambda: [term])
    request = PipelineRequest(steps=[
        {"step_name": "translate", "params": {"context_ref": ref(source)}},
        {"step_name": "synthesize", "params": {"video_ref": ref(video), "watermark_ref": ref(watermark)}}])
    task = await repository.create_task(task_type="pipeline", request_params=request.model_dump(mode="json"))
    spec = TaskExecutionPlanner(manager, glossary).prepare(task.id, request)
    await repository.update_task(task.id, execution_spec=spec)
    source.write_text("later subtitles")
    watermark.write_text("later watermark")
    provider.model = "new-model"
    term.target = "新术语"
    restored = await TaskRepository().get_task(task.id)
    verify_execution_spec(restored.execution_spec)
    submitted_ref = restored.execution_spec["request"]["steps"][0]["params"]["context_ref"]
    assert Path(submitted_ref["path"]).read_text() == "submitted subtitles"
    assert restored.execution_spec["translation"]["provider"]["model"] == "old-model"
    assert restored.execution_spec["translation"]["terms"][0]["target"] == "原术语"
    # Private persisted execution settings never become public task payloads.
    assert "execution_spec" not in TaskQueueView().serialize_task(restored, running_ids=set(), queued_ids=set(), queued_order=[]).model_dump()
    video.write_text("changed large media")
    with pytest.raises(ConflictError, match="changed"):
        verify_execution_spec(restored.execution_spec)


def test_checkpoint_detects_changed_subtitle_with_same_size_and_timestamp(tmp_path):
    output = tmp_path / "result.srt"
    output.write_text("old")
    identity = file_identity(output, content=True)
    output.write_text("new")
    import os
    os.utime(output, ns=(identity["mtime_ns"], identity["mtime_ns"]))
    with pytest.raises(ConflictError):
        verify_execution_spec({"format": "mediaflow-execution-v1", "inputs": []}, {"artifact_identities": [identity]})


async def test_distinct_task_outputs_preserve_history_and_explicit_alias(tmp_path, output_workspace):
    from backend.services.task_assets import media_version
    alias = tmp_path / "chosen.mp4"
    alias.write_text("confirmed target")
    work = OwnedWorkRegistry()
    manager = SimpleNamespace(work_registry=work, update_task=AsyncMock(), raise_if_control_requested=lambda _: None)

    def synthesize(**kwargs):
        target = Path(kwargs["output_path"])
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(target.stem)
        return str(target)

    paths = []
    for task_id in ("first", "second"):
        ctx = PipelineContext()
        await SynthesizeStep(synthesis=SimpleNamespace(synthesize=synthesize), task_manager=manager).execute(
            ctx, {"video_ref": ref(tmp_path / "input.mp4"), "output_ref": ref(alias),
                  "overwrite_version": media_version(alias), "options": {"skip_subtitles": True}}, task_id)
        paths.append(Path(ctx.get_media("video_ref").path))
    assert paths[0] != paths[1]
    assert paths[0].read_text() != paths[1].read_text()
    assert alias.read_text() == paths[1].read_text()
    assert task_output_path(alias, "second", "synthesize") == paths[1]
    request = PipelineRequest(steps=[{"step_name": "synthesize", "params": {"video_ref": ref(tmp_path / "in.mp4"),
                                                                                   "output_ref": ref(alias)}}])
    TaskExecutionPlanner.check_output_conflicts(request, [Task(id="owner", type="pipeline", status="paused",
                                                              request_params=request.model_dump(mode="json"))])
    request.steps[0].params.overwrite_version = media_version(alias)
    with pytest.raises(ConflictError) as error:
        TaskExecutionPlanner.check_output_conflicts(request, [Task(id="owner", type="pipeline", status="paused", request_params=request.model_dump(mode="json"))])
    assert error.value.code == "task_output_conflict"
    for target in (paths[0], tmp_path / "in.mp4"):
        request.steps[0].params.output_ref.path = str(target)
        with pytest.raises(ConflictError, match="source or reserved"):
            TaskExecutionPlanner.check_output_conflicts(request, [])
    await work.close()


@pytest.mark.asyncio
async def test_copying_a_confirmed_export_does_not_block_other_reservations(output_workspace, monkeypatch):
    from backend.services import workspace_outputs
    from backend.services.task_assets import media_version

    copying, proceed = threading.Event(), threading.Event()
    target, source = output_workspace / "chosen.mp4", output_workspace / "render.mp4"
    target.write_bytes(b"old")
    source.write_bytes(b"new")
    def wait_before_publish(_):
        copying.set()
        assert proceed.wait(4)
    monkeypatch.setattr(workspace_outputs.os, "fsync", wait_before_publish)
    publishing = asyncio.create_task(asyncio.to_thread(
        workspace_outputs.publish_export_alias, str(source), str(target), [],
        expected_version=media_version(target)))
    try:
        assert await asyncio.to_thread(copying.wait, 2)
        other = await asyncio.wait_for(asyncio.to_thread(
            workspace_outputs.reserve_output, output_workspace / "another.mp4", "other", "synthesize"), 2)
        assert other.name == "another.mp4" and target.read_bytes() == b"old"
    finally:
        proceed.set()
        await publishing
    assert target.read_bytes() == b"new"


def test_render_intent_preserves_existing_and_changed_destinations(output_workspace):
    from backend.services.workspace_outputs import render_video
    from backend.services.task_assets import media_version
    target = output_workspace / "video_synthesized.mp4"
    target.write_text("previous")
    made = render_video(lambda p: Path(p).write_text("new"), str(target), "new", [], None)
    assert target.read_text() == "previous" and Path(made).read_text() == "new"
    def edited_while_encoding(path):
        Path(path).write_text("export")
        target.write_text("a newer external edit")
    with pytest.raises(ConflictError):
        render_video(edited_while_encoding, str(target), "other", [], media_version(target))
    assert target.read_text() == "a newer external edit"


def test_required_media_and_late_fallback_cannot_bypass_version_checks(output_workspace):
    missing = output_workspace / "input.mp4"
    planner = TaskExecutionPlanner(None, None)
    request = PipelineRequest(steps=[{"step_name": "transcribe", "params": {"audio_ref": ref(missing)}}])
    with pytest.raises(ConflictError, match="missing"):
        planner.prepare("missing", request)
    auto = PipelineRequest(steps=[{"step_name": "download", "params": {"url": "https://example.invalid/file"}},
                                  *request.steps])
    spec = planner.prepare("fallback", auto)
    missing.write_text("new")
    assert not planner.can_reuse(spec)
    with pytest.raises(ConflictError, match="recorded version"):
        verify_execution_spec(spec, {}, step_index=1)


def test_editor_snapshot_is_private_and_immutable(output_workspace):
    video = output_workspace / "clip.mp4"
    subtitle = output_workspace / "clip.srt"
    video.write_text("video")
    subtitle.write_text("<i>original</i>")
    request = PipelineRequest(steps=[{"step_name": "synthesize", "params": {
        "video_ref": ref(video), "srt_ref": ref(subtitle), "subtitle_snapshot": "unsaved"}}])
    spec = TaskExecutionPlanner(None, None).prepare("draft", request)
    private = Path(spec["request"]["steps"][0]["params"]["srt_ref"]["path"])
    assert private.read_text() == "unsaved" and subtitle.read_text() == "<i>original</i>"
    assert TaskExecutionPlanner(None, None).can_reuse(spec)


def test_atomic_text_failure_preserves_last_complete_file(tmp_path, monkeypatch):
    target = tmp_path / "saved.srt"
    target.write_text("last complete file")
    monkeypatch.setattr(atomic_files.os, "replace", Mock(side_effect=OSError("disk failure")))
    with pytest.raises(OSError):
        atomic_files.write_text_atomic(target, "new version")
    assert target.read_text() == "last complete file"
    assert not list(tmp_path.glob("*.partial.srt"))


def test_real_encoder_failure_preserves_last_complete_video(tmp_path):
    import ffmpeg
    from backend.services.video.ffmpeg_runner import FfmpegRunner
    target = tmp_path / "result.mp4"
    target.write_bytes(b"last complete video")
    with pytest.raises(RuntimeError, match="FFmpeg failed"):
        FfmpegRunner().run(ffmpeg.input(str(tmp_path / "missing.mp4")).video, None,
                           str(target), {"vcodec": "libx264"}, 1, None)
    assert target.read_bytes() == b"last complete video"


@pytest.mark.parametrize("failures", [2, 1])
def test_failed_translation_never_returns_source_as_success(failures):
    translator = LLMTranslator(settings_manager=Mock(), glossary_service=Mock())
    completion = SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content="译文"))])
    client = Mock()
    client.chat.completions.create.side_effect = [RuntimeError("malformed structured response")] * failures + [completion] * (2 - failures)
    source = [SubtitleSegment(id=str(i), start=i, end=i + 1, text="source") for i in range(2)]
    with pytest.raises(RuntimeError, match=f"{failures}/2 segments failed"):
        translator._translate_single_fallback(client, "m", source, "SimplifiedChinese", "Standard")


def test_translation_batches_use_one_frozen_provider_and_glossary(monkeypatch):
    provider = LLMProvider(id="p", name="p", base_url="https://test.invalid", api_key="test", model="old")
    term = GlossaryTerm(id="t", source="term", target="旧词")
    manager, glossary = SimpleNamespace(get_active_llm_provider=lambda: provider), SimpleNamespace(list_terms=lambda: [term])
    snapshot = json.loads(json.dumps(capture_translation_settings(manager, glossary)))
    provider.model, term.target = "new", "新词"
    translator = LLMTranslator(settings_manager=manager, glossary_service=glossary)
    fake_client = object()
    monkeypatch.setattr(translator._client_factory, "get_client_for", lambda p: (fake_client, p.model))
    monkeypatch.setattr(translator._cache, "get", lambda *a, **k: None)
    monkeypatch.setattr(translator._cache, "put", lambda *a, **k: None)
    calls = []

    def translate(client, model, prompt, segments, *args, **kwargs):
        calls.append((client, model, prompt))
        return TranslationOutcome(segments=[s.model_copy(update={"text": "译文"}) for s in segments], cacheable=True)

    monkeypatch.setattr(translator, "_translate_with_correction", translate)
    segments = [SubtitleSegment(id=str(i), start=i, end=i + 1, text="term") for i in range(3)]
    assert len(translator.translate_segments(segments, "SimplifiedChinese", batch_size=1, max_concurrency=2, execution_settings=snapshot)) == 3
    assert len(calls) == 3 and all(client is fake_client and model == "old" and "旧词" in prompt and "新词" not in prompt for client, model, prompt in calls)


async def test_failed_state_write_recovers_without_losing_worker():
    state, recovered, second = TaskRuntimeState(), asyncio.Event(), asyncio.Event()
    runner = TaskQueueRunner(state, max_concurrent=1)
    writes = []

    async def update(task_id, **kwargs):
        if not recovered.is_set():
            raise OSError("storage unavailable")
        writes.append(task_id)

    async def begin(task_id, execution):
        state.unmark_queued(task_id)
        state.mark_running(task_id)
        return True

    manager = SimpleNamespace(get_task=lambda _: SimpleNamespace(status="pending"), get_stop_request=lambda _: None,
                              update_task=update, begin_task_execution=begin)
    async def fail():
        raise RuntimeError("media failed")
    runner.start(manager)
    try:
        await runner.dispatch(runner.prepare_enqueue("bad", fail))
        await runner.dispatch(runner.prepare_enqueue("next", lambda: set_event(second)))
        for _ in range(100):
            if runner.health_error:
                break
            await asyncio.sleep(.01)
        assert runner.health_error and not runner._workers[0].done()
        recovered.set()
        await asyncio.wait_for(second.wait(), 2)
        assert writes == ["bad"] and runner.health_error is None
    finally:
        await runner.shutdown()


async def set_event(event):
    event.set()


async def test_hydration_failure_blocks_readiness_then_retries(monkeypatch):
    repo = SimpleNamespace(load_runtime_tasks=AsyncMock(side_effect=[OSError("read failed"), {"restored": Task(id="restored", type="pipeline")}]))
    tasks = {}
    coordinator = TaskLifecycleCoordinator(repository=repo, event_publisher=SimpleNamespace(publish_snapshot=AsyncMock()),
        get_tasks=lambda: tasks, merge_tasks=tasks.update, get_snapshot=lambda: [], start_workers=Mock())
    monkeypatch.setattr("backend.services.task_lifecycle_coordinator.init_db", AsyncMock())
    with pytest.raises(DependencyUnavailableError):
        await coordinator.init()
    assert not coordinator._tasks_loaded.is_set() and coordinator.load_error
    await coordinator.wait_until_loaded()
    assert "restored" in tasks and coordinator._tasks_loaded.is_set() and coordinator.load_error is None
    await coordinator.stop()


async def test_platform_analysis_does_not_close_shared_browser():
    browser = SimpleNamespace(start=AsyncMock(), stop=AsyncMock())
    slow, release = asyncio.Event(), asyncio.Event()
    async def sniff(url):
        if "111" in url:
            slow.set()
            await release.wait()
            assert browser.stop.await_count == 0
        return {"url": "https://cdn.invalid/media.mp4"}
    platform = DouyinPlatform(browser, SimpleNamespace(sniff=sniff))
    first = asyncio.create_task(platform.analyze("https://douyin.com/video/111"))
    await slow.wait()
    await platform.analyze("https://douyin.com/video/222")
    release.set()
    await first
    browser.stop.assert_not_awaited()


async def test_browser_starts_once_for_concurrent_requests(monkeypatch):
    browser = SimpleNamespace(close=AsyncMock())
    launch = AsyncMock(return_value=browser)
    playwright = SimpleNamespace(chromium=SimpleNamespace(launch=launch), stop=AsyncMock())
    monkeypatch.setattr("backend.services.browser_service.async_playwright", lambda: SimpleNamespace(start=AsyncMock(return_value=playwright)))
    service = BrowserService()
    await asyncio.gather(service.start(), service.start())
    launch.assert_awaited_once()
    await service.stop()
    browser.close.assert_awaited_once()


async def test_browser_shutdown_waits_for_the_active_request_context():
    listeners = {}
    context = SimpleNamespace(add_init_script=AsyncMock(), set_extra_http_headers=AsyncMock(),
                              on=lambda name, callback: listeners.update({name: callback}))
    # Real Playwright contexts are identity-hashable.
    class Context:
        add_init_script = context.add_init_script
        set_extra_http_headers = context.set_extra_http_headers
        on = staticmethod(context.on)
    service = BrowserService()
    service._browser = SimpleNamespace(version="142.0.1", new_context=AsyncMock(return_value=Context()), close=AsyncMock())
    browser = service._browser
    await service.get_stealth_context()
    stopping = asyncio.create_task(service.stop())
    await asyncio.sleep(0)
    assert not stopping.done()
    browser.close.assert_not_awaited()
    with pytest.raises(RuntimeError, match="shutting down"):
        await service.get_stealth_context()
    listeners["close"]()
    await stopping
    browser.close.assert_awaited_once()


async def test_disconnect_cancels_and_drains_silent_real_child(monkeypatch):
    import backend.utils.owned_process as processes
    registry, started, disconnected = OwnedWorkRegistry(1), threading.Event(), asyncio.Event()
    children, original_popen = [], subprocess.Popen
    def popen(*args, **kwargs):
        process = original_popen(*args, **kwargs)
        children.append(process)
        started.set()
        return process
    monkeypatch.setattr(processes.subprocess, "Popen", popen)
    request = asyncio.create_task(await_connected(lambda: set_if(disconnected), registry.run(
        run_process, [sys.executable, "-c", "import time; time.sleep(60)"], capture_output=True)))
    while not started.is_set():
        await asyncio.sleep(.01)
    disconnected.set()
    with pytest.raises(RequestDisconnectedError):
        await asyncio.wait_for(request, 3)
    assert children[0].poll() is not None and not registry._active
    await registry.close()


async def set_if(event):
    return event.is_set()


async def test_owned_work_is_bounded_and_shutdown_drains_threads():
    registry, lock = OwnedWorkRegistry(2), threading.Lock()
    active, maximum, finished = 0, 0, []
    def work():
        nonlocal active, maximum
        with lock:
            active += 1
            maximum = max(maximum, active)
        try:
            while True:
                check_work_control()
                import time
                time.sleep(.01)
        finally:
            with lock:
                active -= 1
                finished.append(True)
    tasks = [asyncio.create_task(registry.run(work)) for _ in range(4)]
    while maximum < 2:
        await asyncio.sleep(.01)
    await asyncio.wait_for(registry.close(), 3)
    await asyncio.gather(*tasks, return_exceptions=True)
    assert maximum == 2 and active == 0 and len(finished) == 2


def test_model_validation_returns_original_json_safe_422():
    deps = SimpleNamespace(**{name: Mock() for name in ("transcription", "translation", "task_orchestrator", "download", "websocket_notifier",
        "task_manager", "settings", "asr_service", "audio", "glossary", "editor")})
    app, _ = _create_fastapi_app(deps)
    with TestClient(app, raise_server_exceptions=False) as client:
        response = client.post("/api/v1/pipeline/run", json={"steps": [{"step_name": "synthesize", "params": {
            "video_ref": ref("E:/test.mp4"), "options": {"trim_start": 5, "trim_end": 2}}}]})
    assert response.status_code == 422
    assert "trim_end" in response.text and "Unable to serialize" not in response.text


def test_v11_message_migration_preserves_task_row(tmp_path):
    engine = create_engine(f"sqlite:///{tmp_path / 'legacy.db'}")
    with engine.begin() as connection:
        connection.execute(text("CREATE TABLE task (id TEXT PRIMARY KEY, status TEXT, message_code TEXT, message_params JSON, revision INTEGER)"))
        connection.execute(text("INSERT INTO task VALUES ('keep', 'paused', 'execution_spec_missing', '{}', 7)"))
        _migrate_task_execution_spec_v11_to_v12(connection)
        row = connection.execute(text("SELECT * FROM task")).mappings().one()
        assert row["id"] == "keep" and row["message_code"] == "paused" and row["revision"] == 8 and row["execution_spec"] is None
    engine.dispose()


async def test_failed_history_summary_exposes_retry_without_private_request(repository):
    task = await repository.create_task(task_type="pipeline", request_params={"steps": [{"step_name": "download", "params": {"url": "https://example.invalid"}}]})
    await repository.update_task(task.id, status="failed")
    summaries = await repository.load_history_summaries()
    summary = TaskQueueView().serialize_summary(summaries[0], running_ids=set(), queued_ids=set(), queued_order=[])
    assert summary.can_retry and "request_params" not in summary.model_dump()
