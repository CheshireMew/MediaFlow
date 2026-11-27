"""Typed source metadata and deterministic parsing for both probe backends."""
import math
import re
from dataclasses import dataclass


@dataclass(frozen=True)
class MediaStream:
    kind: str
    channels: int | None = None
    sample_rate: int | None = None
    codec: str | None = None
    pixel_format: str | None = None


@dataclass(frozen=True)
class MediaInfo:
    duration: float
    width: int
    height: int
    has_audio: bool
    channels: int | None = None
    sample_rate: int | None = None
    rotation: int = 0
    streams: tuple[MediaStream, ...] = ()


def _positive_int(value) -> int | None:
    try:
        parsed = int(value)
        return parsed if parsed > 0 else None
    except (TypeError, ValueError):
        return None


def _duration(value) -> float:
    try:
        duration = float(value)
        return duration if math.isfinite(duration) and duration >= 0 else 0.0
    except (TypeError, ValueError):
        return 0.0


def metadata_from_ffprobe(payload: dict) -> MediaInfo:
    streams = payload.get("streams", [])
    if not streams:
        raise ValueError("No readable media streams")
    video = next((stream for stream in streams if stream.get("codec_type") == "video"), {})
    audio = next((stream for stream in streams if stream.get("codec_type") == "audio"), None)
    rotation = int(float(video.get("tags", {}).get("rotate") or 0))
    if rotation == 0:
        rotation = int(next((item.get("rotation") or 0 for item in video.get("side_data_list", [])
                             if item.get("side_data_type") == "Display Matrix"), 0))
    width = _positive_int(video.get("width")) or 1920
    height = _positive_int(video.get("height")) or 1080
    if abs(rotation) % 180 == 90:
        width, height = height, width
    duration = _duration(payload.get("format", {}).get("duration"))
    if duration == 0:
        duration = max((_duration(stream.get("duration")) for stream in streams), default=0.0)
    return MediaInfo(
        duration, width, height, audio is not None,
        _positive_int((audio or {}).get("channels")),
        _positive_int((audio or {}).get("sample_rate")), rotation,
        tuple(MediaStream(stream.get("codec_type", "unknown"), _positive_int(stream.get("channels")),
                          _positive_int(stream.get("sample_rate")), stream.get("codec_name"),
                          stream.get("pix_fmt")) for stream in streams),
    )


def metadata_from_ffmpeg(output: str) -> MediaInfo:
    video = re.search(r"Stream #\S+[^\n]*:\s*Video:[^\n]*", output)
    audio = re.search(r"Stream #\S+[^\n]*:\s*Audio:[^\n]*", output)
    if video is None and audio is None:
        raise ValueError("No readable media headers")
    duration_match = re.search(r"Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)", output)
    duration = 0.0
    if duration_match:
        hours, minutes, seconds = duration_match.groups()
        duration = int(hours) * 3600 + int(minutes) * 60 + float(seconds)
    resolution = re.search(r"(\d{2,5})x(\d{2,5})", video.group() if video else "")
    width, height = (int(resolution[1]), int(resolution[2])) if resolution else (1920, 1080)
    rotation_match = re.search(r"rotation of\s+(-?\d+(?:\.\d+)?)", output)
    rotation = int(float(rotation_match[1])) if rotation_match else 0
    if abs(rotation) % 180 == 90:
        width, height = height, width
    audio_line = audio.group() if audio else ""
    rate = re.search(r"(\d+)\s+Hz", audio_line)
    layout = re.search(r"\b(mono|stereo|5\.1|7\.1|\d+ channels)\b", audio_line)
    channels = None
    if layout:
        channels = {"mono": 1, "stereo": 2, "5.1": 6, "7.1": 8}.get(layout[1])
        if channels is None:
            channels = int(layout[1].split()[0])
    sample_rate = int(rate[1]) if rate else None
    video_codec = re.search(r"Video:\s*(\w+)", video.group() if video else "")
    pixel_format = re.search(r"\b(yuv\w+|nv12|p010le)\b", video.group() if video else "")
    audio_codec = re.search(r"Audio:\s*(\w+)", audio_line)
    streams = (() if video is None else (MediaStream("video", codec=video_codec[1] if video_codec else None,
                                                   pixel_format=pixel_format[1] if pixel_format else None),))
    if audio is not None:
        streams += (MediaStream("audio", channels, sample_rate, audio_codec[1] if audio_codec else None),)
    return MediaInfo(duration, width, height, audio is not None, channels, sample_rate, rotation, streams)
