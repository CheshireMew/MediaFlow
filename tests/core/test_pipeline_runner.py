import pytest
from unittest.mock import AsyncMock, MagicMock
from backend.core.pipeline import PipelineRunner
from backend.core.context import PipelineContext
from backend.core.task_control import TaskCancelRequested
from backend.models.media_contracts import MediaReference
from backend.models.pipeline_contracts import DownloadParams, PipelineStepRequest, TranslateParams
from backend.models.task_result_contracts import DownloadOutput
from backend.models.task_result_contracts import TranscriptionOutput
from backend.models.subtitle_contracts import SubtitleSegment


def test_pipeline_step_request_resolves_params_from_the_step_catalog():
    request = PipelineStepRequest(
        step_name="translate",
        params={
            "target_language": "Japanese",
            "mode": "proofread",
        },
    )

    assert isinstance(request.params, TranslateParams)
    assert request.params.target_language.value == "Japanese"
    assert request.params.mode == "proofread"

@pytest.mark.asyncio
async def test_pipeline_runner_success(tmp_path):
    # Setup
    mock_tm = AsyncMock()
    mock_tm.raise_if_control_requested = MagicMock(return_value=None)
    mock_step = AsyncMock()
    video = tmp_path / "video.mp4"
    video.write_bytes(b"completed video")
    async def execute(ctx, _params, _task_id):
        ctx.publish_download(
            DownloadOutput(
                id="download-1",
                title="Video",
                duration=1,
                filename="video.mp4",
                source_url="https://example.com/video",
            )
        )
        ctx.set_media(
            "video_ref",
            MediaReference(path=str(video), name="video.mp4"),
            kind="video",
        )

    mock_step.execute = AsyncMock(side_effect=execute)
    mock_step.name = "download"
    registry = MagicMock()
    registry.get_step.return_value = mock_step
    runner = PipelineRunner(task_manager=mock_tm, step_registry=registry)
    params = DownloadParams(url="https://example.com/video")
    step_req = PipelineStepRequest(step_name="download", params=params)

    result = await runner.run([step_req], task_id="task-123")

    assert result["status"] == "completed"
    assert "download" in result["history"]
    registry.get_step.assert_called_with("download")
    mock_step.execute.assert_called_once()
    call_args = mock_step.execute.call_args
    assert isinstance(call_args[0][0], PipelineContext)
    assert call_args[0][1] == params.model_dump(mode="json")
    assert call_args[0][2] == "task-123"

@pytest.mark.asyncio
async def test_pipeline_runner_cancellation():
    # Setup
    mock_tm = AsyncMock()
    mock_tm.raise_if_control_requested = MagicMock(
        side_effect=TaskCancelRequested("Task cancelled by user")
    )
    runner = PipelineRunner(task_manager=mock_tm, step_registry=MagicMock())

    params = DownloadParams(url="https://example.com/video")
    step_req = PipelineStepRequest(step_name="download", params=params)
    steps = [step_req]

    result = await runner.run(steps, task_id="task-123")

    assert result["status"] == "cancelled"
    mock_tm.mark_controlled_stop.assert_any_call(
        "task-123",
        "cancel",
        "cancelled",
        {},
    )

@pytest.mark.asyncio
async def test_pipeline_runner_step_failure():
    # Setup
    mock_tm = AsyncMock()
    mock_tm.raise_if_control_requested = MagicMock(return_value=None)
    mock_step = AsyncMock()
    mock_step.execute.side_effect = Exception("Step Failed!")
    registry = MagicMock()
    registry.get_step.return_value = mock_step
    runner = PipelineRunner(task_manager=mock_tm, step_registry=registry)
    params = DownloadParams(url="https://example.com/video")
    step_req = PipelineStepRequest(step_name="download", params=params)

    with pytest.raises(Exception, match="Step Failed!"):
        await runner.run([step_req], task_id="task-123")

    failure_call = mock_tm.update_task.call_args_list[-1]
    assert failure_call.kwargs["status"] == "failed"
    assert "Step Failed" in failure_call.kwargs["error"]


@pytest.mark.asyncio
async def test_pipeline_runner_resume_skips_steps_captured_by_the_checkpoint(tmp_path):
    mock_tm = AsyncMock()
    mock_tm.raise_if_control_requested = MagicMock(return_value=None)
    completed_download = AsyncMock()
    resumed_transcription = AsyncMock()
    video = tmp_path / "video.mp4"
    video.write_bytes(b"completed video")

    async def execute_transcription(ctx, _params, _task_id):
        video.with_suffix(".srt").write_text("hello")
        subtitle = MediaReference(path=str(video.with_suffix(".srt")), name="video.srt")
        ctx.publish_transcription(
            TranscriptionOutput(
                task_id="task-123",
                language="en",
                duration=1,
                segments=[SubtitleSegment(id=0, start=0, end=1, text="hello")],
                text="hello",
            )
        )
        ctx.set_media("subtitle_ref", subtitle, kind="subtitle")

    resumed_transcription.execute = AsyncMock(side_effect=execute_transcription)
    registry = MagicMock()
    registry.get_step.side_effect = lambda name: {
        "download": completed_download,
        "transcribe": resumed_transcription,
    }[name]
    runner = PipelineRunner(task_manager=mock_tm, step_registry=registry)
    steps = [
        PipelineStepRequest(
            step_name="download",
            params=DownloadParams(url="https://example.com/video"),
        ),
        PipelineStepRequest(
            step_name="transcribe",
            params={
                "audio_ref": {"path": "/tmp/video.mp4", "name": "video.mp4"},
                "model": "base",
                "device": "cpu",
            },
        ),
    ]
    context = PipelineContext()
    context.begin_step("download")
    context.publish_download(
        DownloadOutput(
            id="download-1",
            title="Video",
            duration=1,
            filename="video.mp4",
            source_url="https://example.com/video",
        )
    )
    context.set_media(
        "video_ref",
        MediaReference(path=str(video), name="video.mp4"),
        kind="video",
    )
    context.history.append("download")
    checkpoint = context.to_checkpoint(next_step_index=1)

    assert checkpoint["scope"] == "completed_steps"
    assert checkpoint["resume_semantics"] == "restart_incomplete_step"

    result = await runner.run(steps, task_id="task-123", checkpoint=checkpoint)

    assert result["status"] == "completed"
    completed_download.execute.assert_not_called()
    resumed_transcription.execute.assert_awaited_once()
    assert result["history"] == ["download", "transcribe"]


def test_pipeline_context_projects_step_progress_without_regression():
    context = PipelineContext()
    context.configure_step_progress(step_index=0, step_count=3)
    assert context.project_step_progress(100) == pytest.approx(100 / 3)
    context.configure_step_progress(step_index=1, step_count=3)
    assert context.project_step_progress(0) == pytest.approx(100 / 3)
    assert context.project_step_progress(50) == pytest.approx(50)

@pytest.mark.asyncio
async def test_paused_final_checkpoint_preserves_original_identity(tmp_path):
    from backend.models.application_errors import ConflictError
    from backend.services.task_assets import checkpoint_identities
    from backend.services.task_execution_planner import verify_execution_start

    file = tmp_path / "final.mp4"
    file.write_bytes(b"download")
    ctx = PipelineContext()
    ctx.begin_step("download")
    ctx.publish_download(DownloadOutput(id="d", title="t", duration=1, filename=file.name,
                                        source_url="https://example.com/video"))
    ctx.set_media("video_ref", MediaReference(path=str(file), name=file.name), kind="video")
    ctx.history.append("download")
    saved = ctx.to_checkpoint(1)
    refs = {str(file): False}
    saved["artifact_identities"] = checkpoint_identities(None, refs)
    step = PipelineStepRequest(step_name="download", params=DownloadParams(url="https://example.com/video"))
    spec = {"format": "mediaflow-execution-v1", "request": {"steps": [step.model_dump(mode="json")]}, "inputs": []}
    file.write_bytes(b"changed outside")
    assert checkpoint_identities(saved, refs) == saved["artifact_identities"]
    verify_execution_start(spec, saved)
    runner = PipelineRunner(task_manager=MagicMock(), step_registry=MagicMock())
    with pytest.raises(ConflictError):
        await runner.run([step], checkpoint=saved, execution_spec=spec)
    file.write_bytes(b"")
    with pytest.raises(RuntimeError, match="missing or empty"):
        await runner.run([step], checkpoint=saved, execution_spec=spec)


@pytest.mark.asyncio
async def test_download_failure_preserves_machine_code_for_localization(tmp_path, monkeypatch):
    from backend.application.pipeline_steps.download import DownloadStep
    from backend.models.application_errors import InvalidInputError
    from backend.services.downloader.service import DownloaderService
    from backend.services.cookie_manager import CookieManager
    from backend.services.platforms.factory import PlatformFactory

    service = DownloaderService(platform_factory=PlatformFactory(), cookie_manager=CookieManager())
    monkeypatch.setattr(service.executor.transport, "download",
                        MagicMock(side_effect=RuntimeError("HTTP Error 403: Forbidden")))
    monkeypatch.setattr("backend.application.pipeline_steps.download.completed_download", lambda _: None)
    monkeypatch.setattr("backend.application.pipeline_steps.download.download_work_dir", lambda _: tmp_path)
    manager = AsyncMock()
    manager.raise_if_control_requested = MagicMock()
    registry = MagicMock()
    registry.get_step.return_value = DownloadStep(downloader=service, task_manager=manager)
    runner = PipelineRunner(task_manager=manager, step_registry=registry)
    with pytest.raises(InvalidInputError):
        await runner.run([PipelineStepRequest(step_name="download", params={"url": "https://example.com/video"})],
                         task_id="task-403")
    assert manager.update_task.call_args_list[-1].kwargs["message_params"] == {
        "step": "download", "error_code": "access_denied",
    }


def test_checkpoint_refuses_absent_baseline_and_replaced_media(tmp_path):
    import os
    from backend.models.application_errors import ConflictError
    from backend.services.task_assets import checkpoint_identities, verify_identity

    file = tmp_path / "sample.mp4"
    refs = {str(file): False}
    with pytest.raises(ConflictError):
        checkpoint_identities(None, refs)
    file.write_bytes(b"before")
    identity = checkpoint_identities(None, refs)[0]
    file.rename(tmp_path / "moved.mp4")
    file.write_bytes(b"after!")
    os.utime(file, ns=(identity["mtime_ns"], identity["mtime_ns"]))
    with pytest.raises(ConflictError):
        verify_identity(identity)
