"""Time-axis mapping for the N-to-M intelligent translation response."""
import math

from backend.models.subtitle_contracts import SubtitleSegment
from backend.services.translator.translation_models import IntelligentTranslationResponse
from backend.services.translator.text_normalizer import normalize_text_for_target_language
from backend.services.translator.translation_batch_runner import checkpoint


def map_intelligent_timing(resp, segments, target_language, cancel_check=None):
    resp = IntelligentTranslationResponse.model_validate(
        resp.model_dump() if isinstance(resp, IntelligentTranslationResponse) else resp
    )
    if not segments or any(not math.isfinite(s.start) or not math.isfinite(s.end)
                           or s.start < 0 or s.end <= s.start for s in segments):
        raise ValueError("Intelligent translation requires a valid source timeline")
    total_start = segments[0].start
    total_end = segments[-1].end
    start_ms = math.floor(total_start * 1000 + 0.5)
    end_ms = math.floor(total_end * 1000 + 0.5)
    if end_ms - start_ms < len(resp.segments):
        raise ValueError("Too many translated segments for the source duration")
    total_pct = math.fsum(segment.time_percentage for segment in resp.segments)
    start_id = int(segments[0].id) if str(segments[0].id).isdigit() else 0

    new_segments = []
    current_ms = start_ms
    cumulative = 0.0
    for index, segment in enumerate(resp.segments):
        checkpoint(cancel_check)
        cumulative += segment.time_percentage
        remaining = len(resp.segments) - index - 1
        boundary = start_ms + math.floor((end_ms - start_ms) * cumulative / total_pct + 0.5)
        next_ms = end_ms if remaining == 0 else min(end_ms - remaining, max(current_ms + 1, boundary))
        new_segments.append(
            SubtitleSegment(
                id=str(start_id + index),
                text=normalize_text_for_target_language(
                    segment.text,
                    target_language=target_language,
                    source_text=None,
                ),
                start=current_ms / 1000,
                end=next_ms / 1000,
            )
        )
        current_ms = next_ms
    return new_segments
