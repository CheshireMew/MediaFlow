"""Bounded functional encoder probes; compiled support alone is not readiness."""
import threading
import time
from pathlib import Path

from loguru import logger
from backend.config import settings
from backend.utils.owned_process import run_process


class EncoderCapabilities:
    _nvenc_available: bool | None = None
    _nvenc_identity: tuple | None = None
    _nvenc_checked_at = 0.0
    _lock = threading.Lock()

    @staticmethod
    def detect_nvenc() -> bool:
        with EncoderCapabilities._lock:
            return EncoderCapabilities._probe_nvenc()

    @staticmethod
    def _probe_nvenc() -> bool:
        executable = Path(settings.FFMPEG_PATH).resolve()
        try:
            stat = executable.stat()
            identity = (str(executable), stat.st_size, stat.st_mtime_ns)
        except OSError:
            identity = (str(executable), None, None)
        if (EncoderCapabilities._nvenc_available is not None
                and EncoderCapabilities._nvenc_identity == identity
                and time.monotonic() - EncoderCapabilities._nvenc_checked_at < 30):
            return EncoderCapabilities._nvenc_available
        try:
            result = run_process(
                [str(executable), "-hide_banner", "-loglevel", "error", "-nostdin",
                 "-f", "lavfi", "-i", "color=c=black:s=128x128:r=1",
                 "-frames:v", "1", "-an", "-c:v", "h264_nvenc",
                 "-profile:v", "high", "-pix_fmt", "yuv420p", "-f", "null", "-"],
                capture_output=True, text=True, encoding='utf-8', errors='replace', timeout=10
            )
            EncoderCapabilities._nvenc_available = result.returncode == 0
            logger.info(f"NVENC detection: {'available' if EncoderCapabilities._nvenc_available else 'not available'}")
        except Exception as e:
            logger.warning(f"NVENC detection failed: {e}")
            EncoderCapabilities._nvenc_available = False
        EncoderCapabilities._nvenc_identity = identity
        EncoderCapabilities._nvenc_checked_at = time.monotonic()
        return EncoderCapabilities._nvenc_available
