from loguru import logger

from backend.application.pipeline_steps.base import PipelineStep
from backend.core.context import PipelineContext
from backend.models.application_errors import InvalidInputError
from backend.services.workspace_outputs import completed_download, download_work_dir, publish_download


class DownloadStep(PipelineStep):
    resume_policy = "idempotent"

    def __init__(self, *, downloader, task_manager):
        self._downloader = downloader
        super().__init__(task_manager=task_manager)

    @property
    def name(self) -> str:
        return "download"

    async def execute(self, ctx: PipelineContext, params: dict, task_id: str | None = None):
        runtime = self.step_runtime(ctx, task_id)
        url = params.get("url")
        if not url:
            raise ValueError("Download step requires 'url' param")

        progress_cb = runtime.build_progress_callback()

        def check_cancel_cb():
            runtime.checkpoint()
            return False

        result = await runtime.run_blocking(lambda: completed_download(task_id))
        if result is None:
            directory = await runtime.run_blocking(lambda: download_work_dir(task_id))
            result = await self._download(params, url, task_id, progress_cb, check_cancel_cb, directory)
            if not result.success:
                runtime.checkpoint()
                if result.error_code:
                    raise InvalidInputError(result.error or "Download failed", code=result.error_code)
                raise RuntimeError(result.error or "Download failed with unknown error")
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

    async def _download(self, params, url, task_id, progress_cb, check_cancel_cb, directory):
        return await self._downloader.download(
            url, 
            proxy=params.get("proxy"),
            output_dir=str(directory),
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
