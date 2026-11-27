"""Silence analysis and silence-aware range planning."""
import re

from pathlib import Path
from typing import List, Tuple

from loguru import logger

from backend.config import settings
from backend.utils.owned_process import run_process


class SilenceAnalyzer:
    _SILENCE_EVENT_PATTERN = re.compile(r"silence_(?P<event>start|end):\s*(?P<time>-?\d+(?:\.\d+)?)")

    @staticmethod
    def parse_silence_intervals(
        ffmpeg_output: str,
        *,
        media_duration: float | None = None,
    ) -> List[Tuple[float, float]]:
        """Parse ordered silencedetect events into complete silence intervals."""
        intervals: List[Tuple[float, float]] = []
        current_start: float | None = None
        for match in SilenceAnalyzer._SILENCE_EVENT_PATTERN.finditer(ffmpeg_output):
            event = match.group("event")
            timestamp = max(0.0, float(match.group("time")))
            if event == "start":
                current_start = timestamp
                continue
            if current_start is None:
                continue
            intervals.append((current_start, max(current_start, timestamp)))
            current_start = None

        if (
            current_start is not None
            and media_duration is not None
            and media_duration >= current_start
        ):
            intervals.append((current_start, media_duration))
        return intervals


    @staticmethod
    def _run_silence_detection(
        audio_path: str,
        *,
        silence_thresh: str,
        min_silence_dur: float,
    ) -> str:
        cmd = [
            settings.FFMPEG_PATH,
            "-hide_banner",
            "-v",
            "info",
            "-nostats",
            "-i",
            audio_path,
            "-map",
            "0:a:0",
            "-vn",
            "-af",
            f"silencedetect=noise={silence_thresh}:d={min_silence_dur}",
            "-f",
            "null",
            "-",
        ]
        result = run_process(
            cmd,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            shell=False,
        )
        if result.returncode != 0:
            logger.warning(
                "Silence detection exited with code {}: {}",
                result.returncode,
                (result.stderr or "")[-500:],
            )
            return ""
        return "\n".join(part for part in (result.stdout, result.stderr) if part)


    @staticmethod
    def detect_silence(audio_path: str, silence_thresh: str = "-30dB", min_silence_dur: float = 0.5) -> List[Tuple[float, float]]:
        """
        Detect silence intervals using ffmpeg silencedetect filter.
        Returns a list of (start, end) tuples for silence.
        """
        logger.info("Detecting silence intervals...")
        if not Path(audio_path).exists():
             logger.error(f"Audio file not found: {audio_path}")
             return []

        try:
            output = SilenceAnalyzer._run_silence_detection(
                audio_path,
                silence_thresh=silence_thresh,
                min_silence_dur=min_silence_dur,
            )
            intervals = SilenceAnalyzer.parse_silence_intervals(output)
            logger.debug(f"Detected {len(intervals)} silence intervals.")
            return intervals
        except Exception as e:
            logger.warning(f"Silence detection failed: {e}")
            return []


    @staticmethod
    def calculate_split_points(total_duration: float, silence_intervals: List[Tuple[float, float]], target_chunk_duration: float = 600) -> List[float]:
        """
        Calculate safe split points based on silence intervals.
        Target chunk duration default: 600s (10 minutes).
        """
        split_points = []
        current_time = 0.0

        while current_time + target_chunk_duration < total_duration:
            target_time = current_time + target_chunk_duration

            # Find closest silence interval to target_time
            best_split_point = None

            # Search window: target_time +/- 60 seconds (1 minute)
            search_start = max(current_time + 60, target_time - 60)
            search_end = min(total_duration - 10, target_time + 60)

            valid_silences = [
                (s, e) for s, e in silence_intervals
                if s >= search_start and s <= search_end
            ]

            if valid_silences:
                # Pick the middle of the longest silence near target
                closest_silence = min(valid_silences, key=lambda x: abs(x[0] - target_time))
                # Split in the middle of silence
                best_split_point = (closest_silence[0] + closest_silence[1]) / 2
            else:
                # Fallback: Hard split if no silence found
                logger.warning(f"No silence found near {target_time}s. Hard splitting.")
                best_split_point = target_time

            split_points.append(best_split_point)
            current_time = best_split_point

        return split_points
