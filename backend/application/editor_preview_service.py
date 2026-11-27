from __future__ import annotations

import hashlib
import subprocess
import threading
import time
from contextlib import contextmanager
from pathlib import Path

from loguru import logger

from backend.config import settings
from backend.core.owned_work import check_work_control
from backend.models.media_contracts import MediaReference
from backend.services.media_extensions import VIDEO_EXTENSIONS
from backend.services.task_assets import file_identity, verify_identity
from backend.services.video.media_prober import MediaProber
from backend.services.video.encoder_capabilities import EncoderCapabilities
from backend.utils.atomic_files import atomic_output
from backend.utils.cache_maintenance import CacheMaintenance
from backend.utils.owned_process import run_process, own_process, iter_output, wait_process

PREVIEW_CACHE_MAX_BYTES = 2 * 1024 * 1024 * 1024
PREVIEW_CACHE_MAX_AGE_SECONDS = 30 * 24 * 60 * 60
PREVIEW_CACHE_PRUNE_INTERVAL_SECONDS = 5 * 60

_preview_remux_slots = threading.BoundedSemaphore(2)
_preview_cache_locks = tuple(threading.Lock() for _ in range(64))
_preview_cache_maintenance = CacheMaintenance()


def _preview_cache_key(source_path: Path) -> str:
    stat = source_path.stat()
    payload = f"preview-v2|{source_path.resolve()}|{stat.st_size}|{stat.st_mtime_ns}"
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()[:24]


def _preview_cache_dir() -> Path:
    cache_dir = settings.TEMP_DIR / "editor-preview-media"
    cache_dir.mkdir(parents=True, exist_ok=True)
    return cache_dir


def _media_ref(path: Path, *, role: str, origin: str) -> MediaReference:
    return MediaReference(
        path=str(path),
        name=path.name,
        type="video/mp4" if path.suffix.lower() == ".mp4" else None,
        media_kind="video",
        role=role,
        origin=origin,
    )


def _maybe_prune_preview_cache(cache_dir: Path, *, protected: Path) -> None:
    _preview_cache_maintenance.maybe_prune(
        cache_dir, max_bytes=PREVIEW_CACHE_MAX_BYTES,
        max_age_seconds=PREVIEW_CACHE_MAX_AGE_SECONDS,
        interval_seconds=PREVIEW_CACHE_PRUNE_INTERVAL_SECONDS, protected=(protected,),
    )


def _read_cached_preview(preview_path: Path) -> bool:
    try:
        if not preview_path.is_file() or preview_path.stat().st_size <= 0:
            return False
        preview_path.touch()
        return True
    except OSError:
        return False


def _preview_codecs(info):
    video = next((stream for stream in info.streams if stream.kind == "video"), None)
    audio = [stream.codec for stream in info.streams if stream.kind == "audio"]
    return video, audio


def _can_copy_to_mp4(info) -> bool:
    video, audio = _preview_codecs(info)
    supported_pixels = {"h264": {"yuv420p", "nv12"}, "av1": {"yuv420p", "yuv420p10le"},
                        "vp9": {"yuv420p", "yuv420p10le"}}
    return bool(video and video.pixel_format in supported_pixels.get(video.codec, set())
                and all(codec in {"aac", "mp3", "opus"} for codec in audio))


def _browser_playable(source: Path, info) -> bool:
    if source.suffix.lower() in {".mp4", ".m4v", ".mov"}:
        return _can_copy_to_mp4(info)
    video, audio = _preview_codecs(info)
    return bool(source.suffix.lower() == ".webm" and video and video.codec in {"vp8", "vp9", "av1"}
                and video.pixel_format in {"yuv420p", "yuv420p10le"}
                and all(codec in {"opus", "vorbis"} for codec in audio))


@contextmanager
def _preview_lock(lock):
    while not lock.acquire(timeout=0.1):
        check_work_control()
    try:
        check_work_control()
        yield
    finally:
        lock.release()


def _create_preview(source: Path, target: Path, *, copy_streams: bool, duration=0, progress_callback=None):
    use_gpu = not copy_streams and EncoderCapabilities.detect_nvenc()

    def command_for(gpu):
        encoder = ["-c:v", "h264_nvenc", "-preset", "p2", "-cq", "20", "-b:v", "0"] if gpu else [
            "-c:v", "libx264", "-preset", "fast", "-crf", "20"]
        codecs = ["-c", "copy"] if copy_streams else [
            *encoder, "-pix_fmt", "yuv420p", "-vf", "pad=ceil(iw/2)*2:ceil(ih/2)*2",
            "-c:a", "aac", "-b:a", "192k",
        ]
        return [
            settings.FFMPEG_PATH, "-hide_banner", "-v", "error", "-nostats", "-y", "-i", str(source),
            "-map", "0:v:0", "-map", "0:a:0?", *codecs, "-progress", "pipe:1",
            "-movflags", "+faststart", str(target),
        ]

    with _preview_lock(_preview_remux_slots):
        command = command_for(use_gpu)
        result = _run_preview_process(command, duration, progress_callback)
        if result.returncode != 0 and use_gpu:
            logger.warning("GPU preview encoding failed; retrying with the CPU encoder")
            result = _run_preview_process(command_for(False), duration, progress_callback)
        return result


def _run_preview_process(command, duration, progress_callback):
    check_work_control()
    if progress_callback is None:
        return run_process(command, capture_output=True, text=True, encoding="utf-8", errors="replace", check=False)
    errors = []
    last_report = 0.0
    with own_process(subprocess.Popen(
        command, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
        text=True, encoding="utf-8", errors="replace",
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )) as process:
        for raw in iter_output(process):
            line = raw.strip()
            if line.startswith("out_time_us="):
                try:
                    progress = min(99.0, max(0.0, float(line.split("=", 1)[1]) / 10_000 / duration)) if duration > 0 else 0
                except ValueError:
                    continue
                now = time.monotonic()
                if now - last_report >= 0.2:
                    progress_callback("converting", progress)
                    last_report = now
            elif "=" not in line and line:
                errors.append(line)
                errors = errors[-20:]
        code = wait_process(process)
    return subprocess.CompletedProcess(command, code, stdout="", stderr="\n".join(errors))


def resolve_editor_preview_media(source_path: str, *, progress_callback=None) -> tuple[MediaReference, MediaReference, bool]:
    if progress_callback:
        progress_callback("probing", 0)
    source = Path(source_path).expanduser().resolve()
    source_suffix = source.suffix.lower()
    source_ref = _media_ref(source, role="source", origin="navigation")

    if source_suffix not in VIDEO_EXTENSIONS:
        return source_ref, source_ref, False

    identity = file_identity(source)
    info = MediaProber.probe_media(str(source))
    if _browser_playable(source, info):
        return source_ref, source_ref, False

    cache_dir = _preview_cache_dir()
    preview_path = cache_dir / f"{_preview_cache_key(source)}.mp4"
    if _read_cached_preview(preview_path):
        _maybe_prune_preview_cache(cache_dir, protected=preview_path)
        return source_ref, _media_ref(preview_path, role="preview", origin="task"), True

    cache_lock = _preview_cache_locks[hash(preview_path) % len(_preview_cache_locks)]
    with _preview_lock(cache_lock):
        if _read_cached_preview(preview_path):
            _maybe_prune_preview_cache(cache_dir, protected=preview_path)
            return source_ref, _media_ref(preview_path, role="preview", origin="task"), True

        with atomic_output(preview_path) as temp_path:
            copy_streams = _can_copy_to_mp4(info)
            if progress_callback:
                progress_callback("converting", 0)
            logger.info("[EditorPreview] Creating {} preview: {}", "remuxed" if copy_streams else "H.264", source)
            result = _create_preview(source, temp_path, copy_streams=copy_streams,
                                     duration=info.duration, progress_callback=progress_callback)
            if result.returncode != 0 and copy_streams:
                result = _create_preview(source, temp_path, copy_streams=False,
                                         duration=info.duration, progress_callback=progress_callback)
            if (
                result.returncode != 0
                or not temp_path.exists()
                or temp_path.stat().st_size <= 0
            ):
                stderr_tail = "\n".join((result.stderr or "").splitlines()[-20:])
                raise RuntimeError(f"Failed to create editor preview media:\n{stderr_tail}")
            verify_identity(identity)

    _maybe_prune_preview_cache(cache_dir, protected=preview_path)
    return source_ref, _media_ref(preview_path, role="preview", origin="task"), True
