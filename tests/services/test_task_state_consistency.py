import asyncio
import os
import threading
from types import SimpleNamespace

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy import event

import backend.core.database as db
from backend.api.v1.tasks import create_router
from backend.application.pipeline_request_preparer import PipelineRequestPreparer
from backend.application.task_orchestrator import TaskOrchestrator
from backend.application.task_request_deduplicator import TaskRequestDeduplicator
from backend.application.task_resume_service import TaskResumeService
from backend.core.owned_work import OwnedWorkRegistry
from backend.core.context import PipelineContext
from backend.core.pipeline import PipelineRunner
from backend.models.application_errors import ConflictError, ResourceNotFoundError
from backend.models.pipeline_contracts import PipelineRequest
from backend.config import settings
from backend.models.settings_contracts import LLMProvider
from backend.models.glossary_contracts import GlossaryTerm
from backend.runtime.task_system import build_task_system
from backend.services.task_event_publisher import TaskEventPublisher
from backend.services.task_execution_planner import TaskExecutionPlanner
from backend.services.task_queue_view import TaskQueueView
from backend.services.task_repository import TaskRepository
from backend.services.task_runtime_state import TaskRuntimeState


@pytest.fixture
async def tasks(tmp_path, monkeypatch, output_workspace):
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'tasks.db'}")
    event.listen(engine.sync_engine, "connect", db._configure_sqlite_connection)
    monkeypatch.setattr(db, "engine", engine)
    monkeypatch.setattr(db, "async_session_maker", sessionmaker(engine, class_=AsyncSession, expire_on_commit=False))
    registry = OwnedWorkRegistry()
    manager = build_task_system(repository=TaskRepository(), event_publisher=TaskEventPublisher(),
                                queue_view=TaskQueueView(), runtime_state=TaskRuntimeState(), work_registry=registry)
    manager._queue_runner._max_concurrent = 1
    await manager.init_async()
    try:
        yield manager
    finally:
        try:
            await manager.shutdown_async()
        finally:
            await registry.close()
            await engine.dispose()


def request():
    return PipelineRequest.model_validate({"steps": [{"step_name": "download", "params": {"url": "https://example.invalid/video"}}]})


def orchestrator(manager):
    preferences = SimpleNamespace(get_settings=lambda: SimpleNamespace(default_download_path=None))
    planner = TaskExecutionPlanner(preferences, None)

    async def run(_steps, task_id, **_kwargs):
        await manager.update_task(task_id, status="completed", message_code="pipeline_completed", message_params={})

    service = TaskOrchestrator(manager, pipeline_request_preparer=PipelineRequestPreparer(),
                               pipeline_runner=SimpleNamespace(run=run), task_request_deduplicator=TaskRequestDeduplicator(),
                               task_resume_service=TaskResumeService(), execution_planner=planner)
    return service, planner


@pytest.mark.parametrize("at_dispatch", [False, True])
async def test_broken_admission_is_compensated_before_a_new_submission(tasks, monkeypatch, at_dispatch):
    service, _ = orchestrator(tasks)
    async def reject(*args, **kwargs):
        raise OSError("interrupted queue write")
    with monkeypatch.context() as patcher:
        if at_dispatch:
            patcher.setattr(tasks._queue_runner, "dispatch", reject)
        else:
            persist = tasks._repository.update_task

            async def fail_queue_write(*args, **kwargs):
                if kwargs.get("message_code") == "queued":
                    return await reject()
                return await persist(*args, **kwargs)

            patcher.setattr(tasks._repository, "update_task", fail_queue_write)
        with pytest.raises(OSError):
            await service.submit_pipeline(request())
    key = next(iter(tasks.tasks))
    assert (await tasks._repository.get_task(key)).status == "failed"
    assert not tasks.owns_execution(key)
    submitted = await service.submit_pipeline(request())
    assert submitted["task_id"] != key
    await asyncio.wait_for(tasks._queue_runner._queue.join(), 2)
    assert tasks.get_task(submitted["task_id"]).status == "completed"


async def test_failed_attempt_retries_from_validated_checkpoint_with_partial_outputs(tasks, tmp_path):
    from backend.models.media_contracts import MediaReference
    from backend.services.task_assets import file_identity
    service, planner = orchestrator(tasks)
    req = request()
    prior = await tasks.create_task("pipeline", request_params=req.model_dump(mode="json"))
    await tasks.complete_preparation(prior, planner.prepare(prior, req))
    movie = tmp_path / "movie.mp4"
    movie.write_bytes(b"completed step")
    ctx = PipelineContext()
    ctx.begin_step("download")
    ctx.set_media("video_ref", MediaReference(path=str(movie), name=movie.name), kind="video")
    ctx.history.append("download")
    checkpoint = ctx.to_checkpoint(1)
    checkpoint["artifact_identities"] = [file_identity(movie)]
    await tasks.update_task(prior, status="running")
    await tasks.update_task(prior, status="failed", checkpoint=checkpoint)
    cached = tasks.get_task(prior)
    assert cached.checkpoint is cached.request_params is cached.execution_spec is cached.result is None
    assert tasks.serialize_summary(cached).can_retry
    details = tasks.serialize_task(await tasks.get_task_record(prior))
    assert details.result.success is False and details.artifacts[0].ref.path == str(movie)
    received = []
    async def run(_steps, task_id, **kwargs):
        received.append(kwargs["checkpoint"])
        await tasks.update_task(task_id, status="completed")
    service._pipeline_runner.run = run
    retried = await service.retry_task(prior)
    await asyncio.wait_for(tasks._queue_runner._queue.join(), 2)
    assert retried["task_id"] != prior and received == [checkpoint]
    movie.write_bytes(b"modified")
    with pytest.raises(ConflictError):
        await service.retry_task(prior)


@pytest.mark.parametrize("versioned", [False, True])
async def test_legacy_checkpoint_resumes_same_persisted_task_without_repeating_transcription(tasks, tmp_path, monkeypatch, versioned):
    from backend.application.pipeline_steps.translate import TranslateStep
    from backend.models.media_contracts import MediaReference
    from backend.models.subtitle_contracts import SubtitleSegment
    from backend.models.task_result_contracts import TranscriptionOutput

    monkeypatch.setattr(settings, "USER_DATA_DIR", tmp_path / "runtime")
    missing_original = tmp_path / "no-longer-needed.wav"
    req = PipelineRequest.model_validate({"steps": [
        {"step_name": "transcribe", "params": {"audio_ref": {"path": str(missing_original), "name": missing_original.name}}},
        {"step_name": "translate", "params": {"target_language": "SimplifiedChinese"}},
    ]})
    task_id = await tasks.create_task("pipeline", request_params=req.model_dump(mode="json"))
    subtitle = tmp_path / "completed.srt"
    subtitle.write_text("1\n00:00:00,000 --> 00:00:01,000\nOriginal", encoding="utf-8")
    ctx = PipelineContext()
    ctx.begin_step("transcribe")
    ctx.publish_transcription(TranscriptionOutput(task_id=task_id, language="en", duration=1,
        text="Original", segments=[SubtitleSegment(id="1", start=0, end=1, text="Original")]))
    ctx.set_media("subtitle_ref", MediaReference(path=str(subtitle), name=subtitle.name), kind="subtitle")
    ctx.history.append("transcribe")
    await tasks.update_task(task_id, status="paused", checkpoint=ctx.to_checkpoint(1))
    tasks._state.evict_task(task_id)
    await tasks.load_runtime_tasks()
    assert tasks.get_task(task_id).execution_spec is None
    service, planner = orchestrator(tasks)
    provider = LLMProvider(id="provider", name="Test", model="test", api_key="test", base_url="https://example.invalid/v1")
    planner._settings = SimpleNamespace(get_active_llm_provider=lambda: provider)
    planner._glossary = SimpleNamespace(list_terms=lambda: [])
    if versioned:
        from backend.services.task_assets import file_identity
        missing_original.write_bytes(b"original audio")
        await tasks.complete_preparation(task_id, planner.prepare(task_id, req))
        checkpoint = tasks.get_task(task_id).checkpoint
        checkpoint["artifact_identities"] = [file_identity(subtitle, content=True)]
        await tasks.update_task(task_id, status="paused", checkpoint=checkpoint)
        missing_original.write_bytes(b"the completed transcription no longer needs this changed source")
    calls = []

    def translate(segments, **kwargs):
        calls.append(kwargs)
        return [segment.model_copy(update={"text": "Recovered translation"}) for segment in segments]

    step = TranslateStep(translator=SimpleNamespace(translate_segments=translate), task_manager=tasks)
    runner = PipelineRunner(task_manager=tasks, step_registry=SimpleNamespace(
        get_step=lambda name: step if name == "translate" else pytest.fail("Completed transcription was replayed")))
    adopted = []

    async def run(steps, current_id, **kwargs):
        adopted.append(kwargs["checkpoint"])
        assert current_id == task_id
        return await runner.run(steps, current_id, **kwargs)

    service._pipeline_runner = SimpleNamespace(run=run)
    app = FastAPI()
    app.include_router(create_router(task_manager=tasks, task_orchestrator=service))
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        response = await client.post(f"/tasks/{task_id}/resume")
    assert response.status_code == 200, response.text
    await asyncio.wait_for(tasks._queue_runner._queue.join(), 3)
    restored = await tasks._repository.get_task(task_id)
    assert restored.status == "completed", restored.error
    assert restored.request_params == req.model_dump(mode="json")
    assert restored.result["outputs"]["translation"]["segments"][0]["text"] == "Recovered translation"
    assert len(calls) == 1 and calls[0]["execution_settings"]["provider"]["model"] == "test"
    assert adopted[0]["next_step_index"] == 1
    assert adopted[0]["artifact_identities"][0]["sha256"]
    assert subtitle.read_text(encoding="utf-8").endswith("Original")


@pytest.mark.parametrize("remaining_export", [False, True])
async def test_legacy_completed_translation_needs_no_current_provider(tasks, tmp_path, monkeypatch, remaining_export):
    from pathlib import Path
    from backend.application.pipeline_steps.synthesize import SynthesizeStep
    from backend.models.media_contracts import MediaReference
    from backend.models.subtitle_contracts import SubtitleSegment
    from backend.models.task_result_contracts import TranslationOutput

    monkeypatch.setattr(settings, "USER_DATA_DIR", tmp_path / "runtime")
    video = tmp_path / "video.mp4"
    video.write_bytes(b"source video")
    steps = [{"step_name": "translate", "params": {"context_ref": {"path": str(tmp_path / "old-source.srt"), "name": "old-source.srt"}}}]
    if remaining_export:
        steps.append({"step_name": "synthesize", "params": {"video_ref": {"path": str(video), "name": video.name}}})
    req = PipelineRequest.model_validate({"steps": steps})
    task_id = await tasks.create_task("pipeline", request_params=req.model_dump(mode="json"))
    subtitle = tmp_path / "translated.srt"
    subtitle.write_text("1\n00:00:00,000 --> 00:00:01,000\nTranslation", encoding="utf-8")
    ctx = PipelineContext()
    ctx.begin_step("translate")
    ctx.publish_translation(TranslationOutput(language="SimplifiedChinese", mode="standard",
        segments=[SubtitleSegment(id="1", start=0, end=1, text="Translation")]))
    ctx.set_media("subtitle_ref", MediaReference(path=str(subtitle), name=subtitle.name), kind="subtitle")
    ctx.history.append("translate")
    await tasks.update_task(task_id, status="paused", checkpoint=ctx.to_checkpoint(1))
    service, _ = orchestrator(tasks)

    def encode(**kwargs):
        output = Path(kwargs["output_path"])
        output.parent.mkdir(parents=True, exist_ok=True)
        output.write_bytes(b"exported video")
        return str(output)

    synthesis = SynthesizeStep(synthesis=SimpleNamespace(synthesize=encode), task_manager=tasks)
    service._pipeline_runner = PipelineRunner(task_manager=tasks, step_registry=SimpleNamespace(
        get_step=lambda name: synthesis if name == "synthesize" else pytest.fail("Completed translation was replayed")))
    await service.resume_task(task_id)
    await asyncio.wait_for(tasks._queue_runner._queue.join(), 3)
    restored = await tasks._repository.get_task(task_id)
    assert restored.status == "completed", restored.error
    assert restored.execution_spec["translation"] is None
    assert len(tasks.tasks) == 1


@pytest.mark.parametrize("control", ["cancel", "delete"])
async def test_legacy_resume_migration_cannot_revive_a_controlled_task(tasks, monkeypatch, control):
    task_id = await tasks.create_task("pipeline", request_params=request().model_dump(mode="json"))
    await tasks.pause_task(task_id)
    service, planner = orchestrator(tasks)
    entered, release = threading.Event(), threading.Event()
    original = planner.prepare_resume

    def prepare(*args):
        entered.set()
        assert release.wait(3)
        return original(*args)

    monkeypatch.setattr(planner, "prepare_resume", prepare)
    resume = asyncio.create_task(service.resume_task(task_id))
    try:
        assert await asyncio.to_thread(entered.wait, 2)
        assert await getattr(tasks, f"{control}_task")(task_id)
    finally:
        release.set()
    with pytest.raises((ConflictError, ResourceNotFoundError)):
        await resume
    assert not tasks._queue_runner.is_queued(task_id)
    assert not tasks.is_task_running(task_id)
    restored = await tasks._repository.get_task(task_id)
    if control == "delete":
        assert restored is None
    else:
        assert restored.status == "cancelled"


def test_legacy_v1_checkpoint_keeps_its_existing_restart_semantics():
    planner = TaskExecutionPlanner(None, None)
    spec, checkpoint = planner.prepare_resume("legacy", request(), {
        "format": "mediaflow-pipeline-checkpoint-v1", "next_step_index": 1, "history": ["download"],
    })
    assert spec["request"] == request().model_dump(mode="json")
    assert checkpoint["format"] == "mediaflow-pipeline-checkpoint-v2"
    assert checkpoint["next_step_index"] == 0 and checkpoint["history"] == []


def test_adopted_checkpoint_keeps_file_change_detection(tmp_path):
    from backend.models.media_contracts import MediaReference
    from backend.services.task_execution_planner import verify_execution_spec

    output = tmp_path / "existing.srt"
    output.write_text("Original", encoding="utf-8")
    ctx = PipelineContext()
    ctx.begin_step("download")
    ctx.set_media("subtitle_ref", MediaReference(path=str(output), name=output.name), kind="subtitle")
    ctx.history.append("download")
    old_checkpoint = ctx.to_checkpoint(1)
    spec, adopted = TaskExecutionPlanner(None, None).prepare_resume("legacy", request(), old_checkpoint)
    assert "artifact_identities" not in old_checkpoint
    verify_execution_spec(spec, adopted)
    output.write_text("Changed!", encoding="utf-8")
    with pytest.raises(ConflictError, match="changed"):
        verify_execution_spec(spec, adopted)


async def test_history_cleanup_failure_retries_without_invalidating_completion_or_occupying_worker(tasks, monkeypatch):
    cleanup_recovered = asyncio.Event()
    original = tasks._repository.trim_history
    attempts = 0

    async def trim():
        nonlocal attempts
        attempts += 1
        if attempts == 1:
            raise OSError("retention temporarily unavailable")
        result = await original()
        cleanup_recovered.set()
        return result

    monkeypatch.setattr(tasks._repository, "trim_history", trim)
    task_id = await tasks.create_task("pipeline")

    async def finish():
        await tasks.update_task(task_id, status="completed")

    await tasks.enqueue_task(task_id, finish)
    await asyncio.wait_for(cleanup_recovered.wait(), 2)
    assert not await tasks._queue_runner.wait_until_stopped({task_id}, timeout_seconds=1)
    assert (await tasks._repository.get_task(task_id)).status == "completed"
    assert tasks.runtime_health_error is None
    service, _ = orchestrator(tasks)
    receipt = await service.submit_pipeline(request())
    await asyncio.wait_for(tasks._queue_runner._queue.join(), 2)
    assert tasks.get_task(receipt["task_id"]).status == "completed"


async def test_exception_after_terminal_commit_cannot_restart_failure_persistence(tasks):
    task_id = await tasks.create_task("pipeline")

    async def finish_then_fail():
        await tasks.update_task(task_id, status="completed")
        raise OSError("noncritical work after commit failed")

    await tasks.enqueue_task(task_id, finish_then_fail)
    await asyncio.wait_for(tasks._queue_runner._queue.join(), 2)
    assert tasks.get_task(task_id).status == "completed"
    assert tasks.runtime_health_error is None
    assert not tasks.is_task_running(task_id)


@pytest.mark.parametrize("control", [None, "pause", "cancel"])
async def test_runner_without_final_status_never_leaves_running_task(tasks, control):
    from backend.core.task_control import TaskPauseRequested, TaskCancelRequested
    task_id = await tasks.create_task("pipeline")

    async def run():
        if control:
            raise (TaskPauseRequested if control == "pause" else TaskCancelRequested)("stop")

    await tasks.enqueue_task(task_id, run)
    await asyncio.wait_for(tasks._queue_runner._queue.join(), 2)
    expected = {None: "failed", "pause": "paused", "cancel": "cancelled"}[control]
    assert tasks.get_task(task_id).status == expected
    assert not tasks.is_task_running(task_id)


@pytest.mark.parametrize("control", ["pause", "cancel", "delete"])
async def test_preparation_respects_control_and_only_explicit_resume_runs_the_task(tasks, monkeypatch, control):
    service, planner = orchestrator(tasks)
    entered, release = threading.Event(), threading.Event()
    original = planner.prepare

    def prepare(*args):
        entered.set()
        assert release.wait(3)
        return original(*args)

    monkeypatch.setattr(planner, "prepare", prepare)
    submission = asyncio.create_task(service.submit_pipeline(request()))
    assert await asyncio.to_thread(entered.wait, 2)
    task_id = next(iter(tasks.tasks))
    try:
        assert await getattr(tasks, f"{control}_task")(task_id)
    finally:
        release.set()
    if control == "delete":
        with pytest.raises(ResourceNotFoundError):
            await submission
        assert await tasks.get_task_record(task_id) is None
        return
    receipt = await submission
    expected = "paused" if control == "pause" else "cancelled"
    assert receipt["status"] == expected
    assert not tasks.is_task_running(task_id)
    assert not tasks._queue_runner.is_queued(task_id)
    if control == "pause":
        assert tasks.get_task(task_id).execution_spec is not None
        assert (await service.resume_task(task_id))["status"] in {"pending", "running", "completed"}
        await asyncio.wait_for(tasks._queue_runner._queue.join(), 2)
        assert tasks.get_task(task_id).status == "completed"


async def test_changed_input_can_be_resubmitted_as_new_task_instead_of_deduplicating_to_paused_attempt(tasks, tmp_path):
    source = tmp_path / "input.wav"
    source.write_bytes(b"version one")
    req = PipelineRequest.model_validate({"steps": [{"step_name": "transcribe", "params": {
        "audio_ref": {"path": str(source), "name": source.name}}}]})
    service, planner = orchestrator(tasks)
    old_id = await tasks.create_task("pipeline", request_params=req.model_dump(mode="json"))
    spec = planner.prepare(old_id, req)
    await tasks.complete_preparation(old_id, spec)
    await tasks.pause_task(old_id)
    assert (await service.submit_pipeline(req))["task_id"] == old_id
    source.write_bytes(b"a different input version")
    new = await service.submit_pipeline(req)
    assert new["task_id"] != old_id
    assert tasks.get_task(old_id).status == "paused"
    assert tasks.get_task(new["task_id"]).execution_spec["inputs"][0] != spec["inputs"][0]


@pytest.mark.parametrize("changed", ["subtitle", "provider", "glossary"])
async def test_resubmission_compares_subtitle_content_and_effective_translation_settings(tasks, tmp_path, monkeypatch, changed):
    monkeypatch.setattr(settings, "USER_DATA_DIR", tmp_path / "runtime")
    source = tmp_path / "context.srt"
    source.write_text("old", encoding="utf-8")
    provider = LLMProvider(id="p", name="Provider", base_url="https://example.invalid/v1", api_key="test-key", model="model-one")
    term = GlossaryTerm(id="term", source="name", target="old")
    service, planner = orchestrator(tasks)
    planner._settings = SimpleNamespace(get_active_llm_provider=lambda: provider)
    planner._glossary = SimpleNamespace(list_terms=lambda: [term])
    req = PipelineRequest.model_validate({"steps": [{"step_name": "translate", "params": {
        "context_ref": {"path": str(source), "name": source.name},
        "segments": [{"id": "1", "start": 0, "end": 1, "text": "source"}]}}]})
    old_id = await tasks.create_task("pipeline", request_params=req.model_dump(mode="json"))
    spec = planner.prepare(old_id, req)
    await tasks.complete_preparation(old_id, spec)
    await tasks.pause_task(old_id)
    assert (await service.submit_pipeline(req))["task_id"] == old_id
    if changed == "subtitle":
        stamp = source.stat()
        source.write_text("new", encoding="utf-8")
        os.utime(source, ns=(stamp.st_atime_ns, stamp.st_mtime_ns))
    elif changed == "provider":
        provider.model = "model-two"
    else:
        term.target = "new"
    assert (await service.submit_pipeline(req))["task_id"] != old_id
    assert tasks.get_task(old_id).status == "paused"


@pytest.mark.parametrize("control", ["cancel", "delete"])
async def test_reuse_validation_rechecks_tasks_removed_or_cancelled_while_reading_inputs(tasks, monkeypatch, control):
    service, planner = orchestrator(tasks)
    req = request()
    old_id = await tasks.create_task("pipeline", request_params=req.model_dump(mode="json"))
    await tasks.complete_preparation(old_id, planner.prepare(old_id, req))
    await tasks.pause_task(old_id)
    entered, release = threading.Event(), threading.Event()
    original = planner.can_reuse

    def validate(spec):
        entered.set()
        assert release.wait(3)
        return original(spec)

    monkeypatch.setattr(planner, "can_reuse", validate)
    submission = asyncio.create_task(service.submit_pipeline(req))
    try:
        assert await asyncio.to_thread(entered.wait, 2)
        assert await getattr(tasks, f"{control}_task")(old_id)
    finally:
        release.set()
    assert (await submission)["task_id"] != old_id


@pytest.mark.parametrize("action,terminal", [("pause", "paused"), ("cancel", "cancelled")])
async def test_control_response_reports_running_until_physical_execution_stops(tasks, action, terminal):
    started, release = asyncio.Event(), asyncio.Event()
    task_id = await tasks.create_task("pipeline")

    async def work():
        started.set()
        await release.wait()
        await tasks.mark_controlled_stop(task_id, action)

    await tasks.enqueue_task(task_id, work)
    await asyncio.wait_for(started.wait(), 2)
    app = FastAPI()
    app.include_router(create_router(task_manager=tasks, task_orchestrator=None))
    try:
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            response = await client.post(f"/tasks/{task_id}/{action}")
        assert response.status_code == 200
        assert response.json()["status"] == "running"
        assert (await tasks._repository.get_task(task_id)).status == "running"
    finally:
        release.set()
    await asyncio.wait_for(tasks._queue_runner._queue.join(), 2)
    assert (await tasks._repository.get_task(task_id)).status == terminal
