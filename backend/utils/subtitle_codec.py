"""Pure subtitle text/timestamp rules shared semantically with the renderer codec."""
import math
import re
from collections.abc import Iterable

from backend.models.subtitle_contracts import SubtitleSegment

_TIMESTAMP = r"(?:(\d+):)?(\d{2}):(\d{2})[,.](\d{1,3})"
_TIMING_LINE = re.compile(rf"({_TIMESTAMP})\s*-->\s*({_TIMESTAMP})(?:\s+.*)?")


def parse_timestamp(value: str) -> float | None:
    match = re.fullmatch(_TIMESTAMP, value.strip())
    if not match:
        return None
    hours, minutes, seconds, fraction = match.groups()
    return int(hours or 0) * 3600 + int(minutes) * 60 + int(seconds) + int(fraction.ljust(3, "0")) / 1000


def normalize_subtitle_text(text: str) -> str:
    text = re.sub(r"<[^>]+>", "", text)
    text = re.sub(r"\{\\[^}]*\}", "", text)
    text = re.sub(r"\\[Nn]", "\n", text)
    return "\n".join(line.strip() for line in text.splitlines() if line.strip())


def parse_srt(content: str, *, allow_adjacent_cues: bool = False) -> list[SubtitleSegment]:
    normalized = content.lstrip("\ufeff").replace("\r\n", "\n").replace("\r", "\n")
    segments = []
    for block in re.split(r"\n\s*\n", normalized.strip()):
        lines = block.split("\n")
        if re.match(r"^(?:NOTE|STYLE|REGION)(?:\s|$)", lines[0].strip()):
            continue
        timings = []
        for index, line in enumerate(lines):
            if match := _TIMING_LINE.search(line):
                timings.append((index, match))
                if not allow_adjacent_cues:
                    break
        for position, (index, match) in enumerate(timings):
            start = parse_timestamp(match.group(1))
            end = parse_timestamp(match.group(6))
            next_index = timings[position + 1][0] if position + 1 < len(timings) else len(lines)
            text = normalize_subtitle_text("\n".join(lines[index + 1:next_index]))
            if start is not None and end is not None and text:
                segments.append(SubtitleSegment(id=str(len(segments) + 1), start=start, end=end, text=text))
    return segments


def format_srt_time(seconds: float) -> str:
    if not math.isfinite(seconds):
        raise ValueError("Subtitle timestamp must be finite")
    milliseconds = math.floor(max(0.0, seconds) * 1000 + 0.5)
    hours, remainder = divmod(milliseconds, 3_600_000)
    minutes, remainder = divmod(remainder, 60_000)
    secs, millis = divmod(remainder, 1000)
    return f"{hours:02d}:{minutes:02d}:{secs:02d},{millis:03d}"


def serialize_srt(segments: Iterable[SubtitleSegment]) -> str:
    return "\n\n".join(
        f"{index}\n{format_srt_time(segment.start)} --> {format_srt_time(segment.end)}\n{segment.text}"
        for index, segment in enumerate(segments, 1)
    )
