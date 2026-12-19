from loguru import logger

from backend.application.pipeline_steps.base import PipelineStep
from backend.core.context import PipelineContext
from backend.core.task_runtime import TaskRuntimeContext
from backend.services.workspace_outputs import completed_download, download_work_dir, publish_download


class DownloadStep(PipelineStep):
    resume_policy = "idempotent"

    def __init__(self, *, downloader, task_manager):
        self._downloader = downloader
        self._task_manager = task_manager

    @property
    def name(self) -> str:
        return "download"

    async def execute(self, ctx: PipelineContext, params: dict, task_id: str = None):
        ctx.begin_step(self.name)
        url = params.get("url")
        if not url:
            raise ValueError("Download step requires 'url' param")
        
        runtime = TaskRuntimeContext(
            task_id,
            task_manager=self._task_manager,
            progress_transform=ctx.project_step_progress,
        )
        tm = runtime.task_manager
        
        # Callbacks for sync code
        progress_cb = runtime.build_progress_callback()

        def check_cancel_cb():
            if task_id:
                tm.raise_if_control_requested(task_id)
            return False

        # Run download async (it handles thread pool internally)
        result = await runtime.run_blocking(lambda: completed_download(task_id))
        if result is None:
            result = await self._download(params, url, task_id, progress_cb, check_cancel_cb)
            if not result.success:
                runtime.checkpoint()
                raise Exception(result.error or "Download failed with unknown error")
            result = await runtime.run_blocking(lambda: publish_download(result, task_id))
        download_output = result.outputs.download
        if download_output is None:
            raise RuntimeError("Download succeeded without a typed download output")

        media_artifact = next((a for a in result.artifacts if a.kind in {"video", "audio"}), None)
        if media_artifact is None:
            raise RuntimeError("Download succeeded but no media file was returned")
        key = "audio_ref" if media_artifact.kind == "audio" else "video_ref"
        ctx.set_media(key, media_artifact.ref, kind=media_artifact.kind)
        ctx.publish_download(download_output)
        for artifact in result.artifacts:
            if artifact.kind == "subtitle":
                ctx.set_media("subtitle_ref", artifact.ref, kind="subtitle")
        logger.success(f"Step Download finished. Path: {media_artifact.ref.path}")

    async def _download(self, params, url, task_id, progress_cb, check_cancel_cb):
        return await self._downloader.download(
            url, 
            proxy=params.get("proxy"),
            output_dir=str(download_work_dir(task_id)),
            playlist_title=params.get("playlist_title"),
            playlist_items=params.get("playlist_items"),
            progress_callback=progress_cb,
            check_cancel_callback=check_cancel_cb,
            download_subs=(
                False
                if params.get("media_kind") == "audio"
                else params.get("download_subs", False)
            ),
            resolution=(
                "audio"
                if params.get("media_kind") == "audio"
                else params.get("resolution", "best")
            ),
            task_id=task_id,
            cookie_file=params.get("cookie_file"),
            filename=params.get("filename") or params.get("suggested_filename"),
            codec=params.get("codec", "best")
        )
