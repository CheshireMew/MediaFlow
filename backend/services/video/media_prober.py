"""The only media metadata probing entry point."""
import json

from loguru import logger
from backend.config import settings
from backend.core.task_control import TaskControlRequested
from backend.utils.owned_process import run_process
from backend.services.video.media_metadata import MediaInfo, metadata_from_ffprobe, metadata_from_ffmpeg


class MediaProbeError(RuntimeError):
    pass


class MediaProber:
    @staticmethod
    def _probe(video_path: str) -> dict:
        result = run_process(
            [settings.FFPROBE_PATH, "-show_format", "-show_streams", "-of", "json", video_path],
            capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=30, check=True,
        )
        return json.loads(result.stdout)


    @staticmethod
    def _ffmpeg_probe_output(video_path: str) -> str:
        """Inspect media headers with ffmpeg when ffprobe is unavailable."""
        result = run_process(
            [settings.FFMPEG_PATH, "-hide_banner", "-i", video_path],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=10,
            check=False,
        )
        return "\n".join(part for part in (result.stdout, result.stderr) if part)


    @staticmethod
    def probe_media(media_path: str) -> MediaInfo:
        try:
            return metadata_from_ffprobe(MediaProber._probe(media_path))
        except TaskControlRequested:
            raise
        except Exception as error:
            logger.debug("Metadata probe failed, trying ffmpeg headers: {}", error)
        try:
            return metadata_from_ffmpeg(MediaProber._ffmpeg_probe_output(media_path))
        except TaskControlRequested:
            raise
        except Exception as error:
            raise MediaProbeError(f"Cannot read media metadata: {media_path}") from error

    @staticmethod
    def get_duration(media_path: str) -> float:
        return MediaProber.probe_media(media_path).duration

    @staticmethod
    def has_audio(media_path: str) -> bool:
        return MediaProber.probe_media(media_path).has_audio

    @staticmethod
    def probe_resolution(media_path: str) -> tuple[int, int]:
        info = MediaProber.probe_media(media_path)
        return info.width, info.height
