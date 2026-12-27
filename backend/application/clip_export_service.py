from __future__ import annotations

import math
import re
import shutil
import uuid
from concurrent.futures import ThreadPoolExecutor, as_completed
from contextvars import copy_context
from datetime import datetime, timezone
from pathlib import Path

from backend.core.owned_work import check_work_control
from backend.models.editor_contracts import ClipExportSegment
from backend.models.media_contracts import MediaReference
from backend.models.synthesis_contracts import SynthesisOptions, SynthesisRuntimeOptions
from backend.services.media_refs import create_media_ref
from backend.services.task_publication import published_files, record_publication
from backend.services.video.media_prober import MediaProber

from backend.services.video.clip_renderer import CLIP_DURATION_TOLERANCE_SECONDS, render_clip
from backend.services.video.clip_progress import ClipBatchProgress

SOURCE_CLIP_MAX_CONCURRENCY = 4


def export_clips(
    *,
    video_synthesis,
    video_ref: MediaReference,
    segments: list[ClipExportSegment],
    render_mode: str,
    srt_ref: MediaReference | None,
    watermark_ref: MediaReference | None,
    options: SynthesisOptions | dict | None,
    output_dir: str | None,
    progress_callback=None,
    task_id: str | None = None,
) -> list[MediaReference]:
    if existing := published_files(task_id, "clip_export"):
        return [MediaReference.model_validate(create_media_ref(str(path), "video/mp4", role="output"))
                for path in existing]
    source = Path(video_ref.path)
    if render_mode not in {"burned", "source"}:
        raise ValueError(f"Unsupported clip export render mode: {render_mode}")
    if render_mode == "burned" and not _subtitles_disabled(options) and not srt_ref:
        raise ValueError("Burned clip export requires subtitles.")

    source_info = MediaProber.probe_media(str(source))
    planned_segments = plan_clip_segments(source, segments, duration=source_info.duration)
    synthesis_options = SynthesisRuntimeOptions.from_options(
        options,
        source_duration=source_info.duration,
        source_has_audio=source_info.has_audio,
        source_width=source_info.width,
        source_height=source_info.height,
    )

    target_root = Path(output_dir) if output_dir else source.with_name(f"{source.stem}_clips")
    target_root.mkdir(parents=True, exist_ok=True)
    batch_id = uuid.uuid4().hex[:8]
    batch_label = datetime.now(timezone.utc).strftime("export_%Y%m%d_%H%M%S_%f") + f"_{batch_id}"
    staging_dir = target_root / f".{batch_label}.staging"
    final_dir = target_root / batch_label
    staging_dir.mkdir(parents=False, exist_ok=False)

    total = len(planned_segments)
    progress = ClipBatchProgress(progress_callback, total)
    try:
        jobs = [
            (
                index,
                segment,
                (
                    f"{source.stem}_clip_{index:02d}_"
                    f"{'source' if render_mode == 'source' else 'rendered'}_"
                    f"{_slug(segment.title or segment.id)}.mp4"
                ),
            )
            for index, segment in enumerate(planned_segments, start=1)
        ]

        def export_one(index, segment, filename):
            return _export_planned_clip(
                video_synthesis=video_synthesis, source=source, staging_dir=staging_dir,
                index=index, segment=segment, filename=filename, render_mode=render_mode,
                srt_ref=srt_ref, watermark_ref=watermark_ref, options=synthesis_options,
                total=total, progress_callback=progress,
            )

        if render_mode == "source" and len(jobs) > 1:
            completed_names: dict[int, str] = {}
            with ThreadPoolExecutor(
                max_workers=min(SOURCE_CLIP_MAX_CONCURRENCY, len(jobs)),
                thread_name_prefix="clip-copy",
            ) as executor:
                futures = {
                    executor.submit(copy_context().run, export_one, index, segment, filename): index
                    for index, segment, filename in jobs
                }
                for future in as_completed(futures):
                    index = futures[future]
                    completed_names[index] = future.result()
            staged_names = [completed_names[index] for index, *_rest in jobs]
        else:
            staged_names = [export_one(*job) for job in jobs]

        check_work_control()
        if callable(getattr(progress_callback, "checkpoint", None)):
            progress_callback.checkpoint()
        record_publication(task_id, "clip_export", [(staging_dir / name, final_dir / name) for name in staged_names])
        staging_dir.rename(final_dir)
    except Exception:
        shutil.rmtree(staging_dir, ignore_errors=True)
        raise

    exported = [
        MediaReference.model_validate(
            create_media_ref(str(final_dir / filename), "video/mp4", role="output")
        )
        for filename in staged_names
    ]

    if progress_callback:
        progress_callback(100, "clip_export_completed", {})
    return exported


def _export_planned_clip(
    *,
    video_synthesis,
    source: Path,
    staging_dir: Path,
    index: int,
    segment: ClipExportSegment,
    filename: str,
    render_mode: str,
    srt_ref: MediaReference | None,
    watermark_ref: MediaReference | None,
    options: SynthesisRuntimeOptions,
    total: int,
    progress_callback,
) -> str:
    staged_path = staging_dir / filename
    report = progress_callback.for_clip(index)
    if report:
        report(0, "clip_exporting", {"current": index, "total": total})
    render_clip(
        video_synthesis=video_synthesis,
        source_path=str(source),
        srt_path=srt_ref.path if srt_ref else None,
        output_path=str(staged_path),
        watermark_ref=watermark_ref,
        options=options,
        segment=segment,
        render_mode=render_mode,
        progress_callback=report,
    )
    progress_callback.finish(index)
    return filename


def plan_clip_segments(
    source: Path,
    segments: list[ClipExportSegment],
    *,
    duration: float | None = None,
) -> list[ClipExportSegment]:
    if not segments:
        raise ValueError("No clip segments selected")

    duration = MediaProber.get_duration(str(source)) if duration is None else duration
    if not math.isfinite(duration) or duration <= 0:
        raise ValueError(f"Unable to determine video duration: {source}")

    planned_segments: list[ClipExportSegment] = []
    for segment in segments:
        if segment.end > duration + CLIP_DURATION_TOLERANCE_SECONDS:
            raise ValueError(
                f"Clip range for {segment.id} exceeds video duration "
                f"({segment.end:.3f}s > {duration:.3f}s)"
            )
        normalized_end = min(segment.end, duration)
        if normalized_end <= segment.start:
            raise ValueError(
                f"Clip range for {segment.id} starts at or beyond video duration "
                f"({segment.start:.3f}s >= {duration:.3f}s)"
            )
        planned_segments.append(segment.model_copy(update={"end": normalized_end}))
    return planned_segments


def _subtitles_disabled(options: SynthesisOptions | dict | None) -> bool:
    return SynthesisOptions.model_validate(options or {}).skip_subtitles


def _slug(value: str) -> str:
    cleaned = re.sub(r"[^\w\u4e00-\u9fff-]+", "_", value, flags=re.UNICODE).strip("_")
    return (cleaned or "clip")[:32]
