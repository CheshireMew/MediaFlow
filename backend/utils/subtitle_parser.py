"""Subtitle file adapters; parsing rules live in subtitle_codec."""
from pathlib import Path

from loguru import logger

from backend.models.subtitle_contracts import SubtitleSegment
from backend.utils.atomic_files import write_text_atomic
from backend.utils.subtitle_codec import parse_srt, serialize_srt


class SubtitleParser:
    @staticmethod
    def process_vtt_file(vtt_path: Path) -> Path | None:
        try:
            if not vtt_path.exists():
                return None
            # Downloaded VTT has historically also accepted cues without blank
            # separators. Keep that tolerance while sharing timestamp/text rules.
            segments = parse_srt(vtt_path.read_text(encoding="utf-8-sig"), allow_adjacent_cues=True)
            if not segments:
                return None
            target = vtt_path.with_suffix(".srt")
            write_text_atomic(target, serialize_srt(segments))
            return target
        except Exception as exc:
            logger.warning("Failed to process subtitles {}: {}", vtt_path, exc)
            return None

    @staticmethod
    def parse_srt(srt_content: str) -> list[SubtitleSegment]:
        return parse_srt(srt_content)
