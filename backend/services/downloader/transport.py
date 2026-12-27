import time
from typing import Optional

import yt_dlp
from loguru import logger

from backend.core.task_control import TaskControlRequested
from backend.services.download_errors import (
    DownloadExtractionError, YtDlpErrorCapture, classify_download_error,
)
from backend.services.youtube_runtime import is_youtube_url, youtube_playback_fallback


class YtDlpTransport:
    def extract(
        self,
        *,
        url: str,
        ydl_opts: dict,
        require_prepared_path: bool,
    ) -> tuple[dict, Optional[str]]:
        try:
            with yt_dlp.YoutubeDL(ydl_opts) as ydl:
                info = ydl.extract_info(url, download=True)
                if not info:
                    raise RuntimeError("No info returned")
                # Selecting one item still returns a playlist wrapper. Its ext is
                # missing, so preparing a filename from that wrapper yields .NA.
                while info.get("_type") in {"playlist", "multi_video", "compat_list"}:
                    entries = [entry for entry in info.get("entries", []) if entry]
                    if len(entries) != 1:
                        raise ValueError(f"Expected one downloaded media item, received {len(entries)}")
                    info = entries[0]
                prepared_path = (info.get("filepath") or ydl.prepare_filename(info)) if require_prepared_path else None
            return info, prepared_path
        except TaskControlRequested:
            raise
        except Exception as exc:
            capture = ydl_opts.get("logger")
            detail = f"{capture.text}\n{exc}" if isinstance(capture, YtDlpErrorCapture) else str(exc)
            raise DownloadExtractionError(classify_download_error(detail, url=url)) from exc

    def download(
        self,
        *,
        url: str,
        ydl_opts: dict,
        require_prepared_path: bool,
        classify_url: str,
        operation_name: str,
    ) -> tuple[dict, Optional[str]]:
        max_attempts = 3
        last_error: Exception | None = None
        for attempt in range(1, max_attempts + 1):
            capture = ydl_opts.get("logger")
            if isinstance(capture, YtDlpErrorCapture):
                capture.clear()
            try:
                return self.extract(
                    url=url,
                    ydl_opts=ydl_opts,
                    require_prepared_path=require_prepared_path,
                )
            except TaskControlRequested:
                raise
            except Exception as e:
                last_error = e
                classified_error = classify_download_error(e, url=classify_url)
                if (
                    attempt < max_attempts
                    and is_youtube_url(classify_url)
                    and classified_error.code in {"no_formats", "youtube_playback", "access_denied"}
                ):
                    fallback = youtube_playback_fallback(ydl_opts)
                    if fallback is not None:
                        logger.info("YouTube 默认播放方式不可用，正在尝试移动网页播放方式。")
                        ydl_opts = fallback
                        continue
                if classified_error.code != "network" or attempt >= max_attempts:
                    break
                delay = attempt
                logger.warning(
                    f"yt-dlp {operation_name} failed [{classified_error.code}] "
                    f"on attempt {attempt}/{max_attempts}; retrying in {delay}s: {type(e).__name__}"
                )
                time.sleep(delay)

        if last_error:
            raise last_error
        raise RuntimeError("yt-dlp download failed without an error")
