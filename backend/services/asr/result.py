from __future__ import annotations

import math
from pathlib import Path

from loguru import logger

from backend.models.media_contracts import TaskArtifact, TaskResult
from backend.models.task_result_contracts import PipelineOutputs, TranscriptionOutput
from backend.services.media_refs import create_media_ref
from backend.utils.segment_refiner import SegmentRefiner
from backend.utils.subtitle_writer import SubtitleWriter
from backend.services.task_assets import task_output_path


def build_transcription_result(
    segments,
    *,
    audio_path,
    duration,
    language,
    task_id,
    progress_callback,
) -> TaskResult:
    segments = sorted(segments, key=lambda segment: (segment.start, segment.end))
    normalized = SegmentRefiner.normalize_segments(segments, rebalance=False) if segments else []
    # Word alignment can extend the last word a few frames beyond the media.
    # Never publish negative, non-finite, or out-of-range subtitle times.
    bounded = []
    for segment in normalized:
        if not math.isfinite(segment.start) or not math.isfinite(segment.end):
            raise ValueError("Transcription contains non-finite timestamps")
        start = max(0.0, segment.start)
        end = max(0.0, segment.end)
        if duration > 0:
            start = min(start, duration)
            end = min(end, duration)
        if end > start and segment.text.strip():
            bounded.append(segment.model_copy(update={
                "id": str(len(bounded) + 1), "start": start, "end": end,
            }))
    normalized = bounded
    full_text = "\n".join(segment.text for segment in normalized)
    if progress_callback:
        progress_callback(95, "transcription_progress", {"percent": 100})

    target = task_output_path(Path(audio_path).with_suffix(".srt"), task_id, "transcribe")
    srt_path = SubtitleWriter.save_srt(normalized, str(target))
    subtitle_ref = create_media_ref(
        str(srt_path),
        "application/x-subrip",
        role="output",
        source_path=audio_path,
    )
    if not srt_path or subtitle_ref is None:
        return TaskResult(success=False, error="Transcription output could not be referenced")

    if progress_callback:
        progress_callback(100, "transcription_completed", {})

    logger.success("Transcription complete. Total segments: {}", len(normalized))
    return TaskResult(
        success=True,
        artifacts=[TaskArtifact(kind="subtitle", role="output", ref=subtitle_ref)],
        outputs=PipelineOutputs(
            transcription=TranscriptionOutput(
                task_id=task_id or "sync_task",
                language=language or "auto",
                duration=duration,
                segments=normalized,
                text=full_text,
            )
        ),
    )
