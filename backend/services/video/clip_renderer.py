from __future__ import annotations

from backend.utils.owned_process import run_process

import math
import threading
from pathlib import Path

from loguru import logger

from backend.config import settings
from backend.models.editor_contracts import ClipExportSegment
from backend.models.media_contracts import MediaReference
from backend.models.synthesis_contracts import SynthesisRuntimeOptions
from backend.services.video.media_prober import MediaProber

CLIP_DURATION_TOLERANCE_SECONDS = 0.15
_source_reencode_slots = threading.BoundedSemaphore(1)


def render_clip(
    *,
    video_synthesis,
    source_path: str,
    srt_path: str | None,
    output_path: str,
    watermark_ref: MediaReference | None,
    options: SynthesisRuntimeOptions,
    segment: ClipExportSegment,
    render_mode: str,
    progress_callback=None,
) -> None:
    render_options = options.model_copy(
        update={
            "trim_start": float(segment.start),
            "trim_end": float(segment.end),
            "disable_auto_trim": True,
        }
    )
    effective_srt_path = srt_path
    effective_watermark_ref = watermark_ref
    if render_mode == "source":
        render_options = render_options.model_copy(
            update={"skip_subtitles": True, "preserve_frame_rate": True}
        )
        effective_srt_path = None
        effective_watermark_ref = None

        transforms = render_options.crop_w is not None or render_options.target_resolution != "original"
        if not transforms and _try_stream_copy(source_path, output_path, segment):
            return

    reencode_guard = _source_reencode_slots if render_mode == "source" else None
    if reencode_guard is not None:
        reencode_guard.acquire()
    try:
        video_synthesis.synthesize(
            video_path=source_path,
            srt_path=effective_srt_path,
            output_path=output_path,
            watermark_path=(
                effective_watermark_ref.path if effective_watermark_ref else None
            ),
            options=render_options,
            progress_callback=progress_callback,
        )
    finally:
        if reencode_guard is not None:
            reencode_guard.release()
    _validate_rendered_clip(Path(output_path), segment)


def _try_stream_copy(
    source_path: str,
    output_path: str,
    segment: ClipExportSegment,
) -> bool:
    if not _starts_on_keyframe(source_path, segment.start):
        return False
    duration = segment.end - segment.start
    command = [
        settings.FFMPEG_PATH,
        "-hide_banner",
        "-v",
        "error",
        "-y",
        "-ss",
        f"{segment.start:.6f}",
        "-i",
        source_path,
        "-t",
        f"{duration:.6f}",
        "-map",
        "0:v:0",
        "-map",
        "0:a?",
        "-c",
        "copy",
        "-avoid_negative_ts",
        "make_zero",
        "-movflags",
        "+faststart",
        output_path,
    ]
    completed = run_process(
        command,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=False,
    )
    if completed.returncode != 0:
        logger.info(
            "Source clip stream copy fell back to exact rendering for {}: {}",
            segment.id,
            completed.stderr[-500:],
        )
        return False
    try:
        _validate_rendered_clip(Path(output_path), segment)
    except RuntimeError as exc:
        logger.info(
            "Source clip stream copy did not meet the duration contract for {}: {}",
            segment.id,
            exc,
        )
        return False
    return True


def _starts_on_keyframe(source_path: str, start: float) -> bool:
    if start <= CLIP_DURATION_TOLERANCE_SECONDS:
        return True
    interval_start = max(0.0, start - 5.0)
    command = [
        settings.FFPROBE_PATH,
        "-v",
        "error",
        "-skip_frame",
        "nokey",
        "-select_streams",
        "v:0",
        "-read_intervals",
        f"{interval_start:.6f}%{start + CLIP_DURATION_TOLERANCE_SECONDS:.6f}",
        "-show_entries",
        "frame=best_effort_timestamp_time",
        "-of",
        "csv=p=0",
        source_path,
    ]
    completed = run_process(
        command,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=False,
    )
    if completed.returncode != 0:
        return False
    for raw_value in completed.stdout.splitlines():
        try:
            timestamp = float(raw_value.strip().split(",", 1)[0])
        except (TypeError, ValueError):
            continue
        if abs(timestamp - start) <= CLIP_DURATION_TOLERANCE_SECONDS:
            return True
    return False


def _validate_rendered_clip(output_path: Path, segment: ClipExportSegment) -> None:
    if not output_path.is_file() or output_path.stat().st_size <= 0:
        raise RuntimeError(f"Clip export produced no output: {output_path.name}")

    actual_duration = MediaProber.get_duration(str(output_path))
    expected_duration = segment.end - segment.start
    if (
        not math.isfinite(actual_duration)
        or actual_duration <= 0
        or abs(actual_duration - expected_duration) > CLIP_DURATION_TOLERANCE_SECONDS
    ):
        raise RuntimeError(
            f"Clip export duration mismatch for {segment.id}: "
            f"expected {expected_duration:.3f}s, got {actual_duration:.3f}s"
        )
