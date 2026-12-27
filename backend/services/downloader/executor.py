import time
from pathlib import Path
from typing import Optional

from loguru import logger

from backend.config import settings
from backend.core.task_control import TaskControlRequested
from backend.services.download_errors import classify_download_error
from backend.models.media_contracts import TaskResult
from backend.models.task_message import TaskProgressCallback
from backend.services.cookie_manager import CookieManager
from backend.services.ytdlp_runtime_options import YtDlpRuntimeOptions

from .artifacts import DownloadArtifactResolver, sanitize_filename
from .config_builder import YtDlpConfigBuilder
from .post_processor import DownloadPostProcessor
from .progress import CancelCheckCallback, ProgressHook
from .result import build_download_result
from .transport import YtDlpTransport


class DownloadExecutor:
    def __init__(self, *, cookie_manager: CookieManager):
        self.transport = YtDlpTransport()
        self.output_dir = settings.WORKSPACE_DIR
        self._ytdlp_options = YtDlpRuntimeOptions(cookie_manager=cookie_manager)
        self._artifact_resolver = DownloadArtifactResolver()
        self._post_processor = DownloadPostProcessor()

    def execute(
        self,
        *,
        url: str,
        start_url: Optional[str] = None,
        proxy: Optional[str] = None,
        output_dir: Optional[str] = None,
        playlist_title: Optional[str] = None,
        playlist_items: Optional[str] = None,
        progress_callback: Optional[TaskProgressCallback] = None,
        check_cancel_callback: Optional[CancelCheckCallback] = None,
        download_subs: bool = False,
        resolution: str = "best",
        task_id: Optional[str] = None,
        cookie_file: Optional[str] = None,
        filename: Optional[str] = None,
        resolved_title: Optional[str] = None,
        resolved_duration: Optional[float] = None,
        local_source: Optional[str] = None,
        codec: str = "best",
    ) -> TaskResult:
        if local_source:
            return self._handle_local_source(
                local_source=local_source,
                url=url,
                filename=filename,
                playlist_title=playlist_title,
                task_id=task_id,
                output_dir=output_dir,
            )

        target_output_dir = Path(output_dir) if output_dir else self.output_dir
        target_output_dir.mkdir(parents=True, exist_ok=True)
        config_builder = YtDlpConfigBuilder(
            target_output_dir,
            runtime_options=self._ytdlp_options,
        )

        media_progress = self._build_phase_progress_callback(
            progress_callback,
            start=0.0,
            end=90.0 if download_subs else 99.0,
        )
        media_hook = ProgressHook(
            media_progress,
            check_cancel_callback,
            stage_label="Media download",
        )
        media_opts = config_builder.build_media_download(
            url=url,
            start_url=start_url,
            proxy=proxy,
            playlist_title=playlist_title,
            playlist_items=playlist_items,
            download_subs=False,
            resolution=resolution,
            cookie_file=cookie_file,
            filename=filename,
            progress_hook=media_hook,
            codec=codec,
        )

        logger.info("Starting media download")
        try:
            media_info, prepared_path = self.transport.download(
                url=url,
                ydl_opts=media_opts,
                require_prepared_path=True,
                classify_url=start_url or url,
                operation_name="media download",
            )
        except TaskControlRequested:
            raise
        except Exception as e:
            classified_error = classify_download_error(e, url=start_url or url)
            logger.error(
                f"yt-dlp media download failed [{classified_error.code}]: {type(e).__name__}"
            )
            return TaskResult(success=False, error=classified_error.display_message, error_code=classified_error.code)

        subtitle_error: Optional[str] = None
        if download_subs:
            subtitle_progress = self._build_phase_progress_callback(
                progress_callback,
                start=90.0,
                end=99.0,
            )
            subtitle_hook = ProgressHook(
                subtitle_progress,
                check_cancel_callback,
                stage_label="Subtitle download",
            )
            subtitle_opts = config_builder.build_subtitle_download(
                url=url,
                start_url=start_url,
                proxy=proxy,
                playlist_title=playlist_title,
                playlist_items=playlist_items,
                cookie_file=cookie_file,
                filename=filename,
                progress_hook=subtitle_hook,
            )
            subtitle_opts["outtmpl"] = media_opts["outtmpl"]
            try:
                logger.info("Starting subtitle download")
                self.transport.download(
                    url=url,
                    ydl_opts=subtitle_opts,
                    require_prepared_path=False,
                    classify_url=start_url or url,
                    operation_name="subtitle download",
                )
            except TaskControlRequested:
                raise
            except Exception as e:
                subtitle_error = str(e)
                logger.warning(f"Subtitle download failed after media completed: {type(e).__name__}")
                if progress_callback:
                    progress_callback(99.0, "download_subtitle_failed", {})

        duration = media_info.get("duration") or resolved_duration or 0
        title = resolved_title or media_info.get("title") or "Unknown Title"

        try:
            artifacts = self._artifact_resolver.finalize_download(
                info=media_info,
                prepared_path=prepared_path,
                subtitle_requested=download_subs,
                preferred_stem=None,
                subtitle_error=subtitle_error,
                audio_only=resolution == "audio",
            )
        except Exception as e:
            logger.error(f"Download artifact resolution failed: {type(e).__name__}")
            return TaskResult(success=False, error=f"Download failed: {type(e).__name__}")

        if progress_callback:
            progress_callback(100.0, "download_completed", {})

        logger.success(f"Download complete: {artifacts.media_path}")
        return build_download_result(
            artifacts, task_id=task_id, title=title, duration=duration, source_url=start_url or url,
        )

    def _handle_local_source(
        self,
        *,
        local_source: str,
        url: str,
        filename: Optional[str],
        playlist_title: Optional[str],
        task_id: Optional[str],
        output_dir: Optional[str] = None,
    ) -> TaskResult:
        local_path = Path(local_source)
        if not local_path.exists():
            return TaskResult(success=False, error=f"Local source not found: {local_source}")

        base_output_dir = Path(output_dir) if output_dir else self.output_dir
        if playlist_title:
            safe_playlist_title = sanitize_filename(playlist_title).rstrip()
            dest_dir = base_output_dir / safe_playlist_title
        else:
            dest_dir = base_output_dir

        dest_dir.mkdir(parents=True, exist_ok=True)
        final_name = filename or f"Douyin_Video_{int(time.time())}"
        dest_path = self._post_processor.process_local_file(local_path, dest_dir, final_name)
        artifacts = self._artifact_resolver.finalize_existing(
            media_path=dest_path,
            preferred_stem=final_name,
        )

        return build_download_result(artifacts, task_id=task_id, title=final_name, duration=0, source_url=url)

    def _build_phase_progress_callback(
        self,
        progress_callback: Optional[TaskProgressCallback],
        *,
        start: float,
        end: float,
    ) -> Optional[TaskProgressCallback]:
        if not progress_callback:
            return None

        span = max(end - start, 0.0)

        def report(progress: float, message_code: str, message_params=None) -> None:
            bounded = max(0.0, min(100.0, float(progress)))
            progress_callback(
                start + (bounded / 100.0) * span,
                message_code,
                message_params or {},
            )

        return report
