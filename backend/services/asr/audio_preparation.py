"""Canonical ASR downmix, phase correction and lossless input preparation."""
import re
import statistics
import subprocess

from pathlib import Path

from loguru import logger

from backend.config import settings
from backend.utils.owned_process import run_process
from backend.services.video.media_prober import MediaInfo, MediaProber


class AsrAudioPreparer:
    STRONG_ANTIPHASE_MEDIAN_THRESHOLD = -0.75
    STRONG_ANTIPHASE_FRAME_RATIO = 0.60

    @staticmethod
    def prepare_for_transcription(audio_path: str, output_path: Path, *, media_info: MediaInfo | None = None) -> Path:
        """Create the canonical 16 kHz mono lossless input consumed by every ASR engine."""
        source_path = Path(audio_path)
        if not source_path.exists():
            raise FileNotFoundError(f"Audio file not found: {source_path}")

        output_path.parent.mkdir(parents=True, exist_ok=True)
        info = media_info if media_info is not None else MediaProber.probe_media(str(source_path))
        if not info.has_audio or not info.channels:
            raise ValueError(f"Media has no readable audio stream: {source_path}")
        channel_count, duration = info.channels, info.duration
        audio_filter = None

        if channel_count == 2:
            phase_values = AsrAudioPreparer._measure_stereo_phase(source_path, duration)
            if AsrAudioPreparer._is_strongly_antiphase(phase_values):
                audio_filter = "pan=mono|c0=0.5*c0-0.5*c1"
                logger.warning(
                    "Strong stereo phase inversion detected; using phase-corrected ASR downmix."
                )
            else:
                audio_filter = "pan=mono|c0=0.5*c0+0.5*c1"

        cmd = [
            settings.FFMPEG_PATH,
            "-y",
            "-i",
            str(source_path),
            "-map",
            "0:a:0",
            "-vn",
        ]
        if audio_filter:
            cmd.extend(["-af", audio_filter])
        else:
            cmd.extend(["-ac", "1"])
        cmd.extend(["-ar", "16000", "-c:a"])
        if output_path.suffix.lower() == ".flac":
            cmd.extend(["flac", "-compression_level", "5"])
        else:
            cmd.append("pcm_s16le")
        cmd.append(str(output_path))

        run_process(
            cmd,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            check=True,
            shell=False,
        )
        return output_path


    @staticmethod
    def _measure_stereo_phase(audio_path: Path, duration: float) -> list[float]:
        windows: list[tuple[float, float | None]]
        if duration <= 90:
            windows = [(0.0, None)]
        else:
            windows = [
                (0.0, 30.0),
                (max(duration / 2 - 15.0, 0.0), 30.0),
                (max(duration - 30.0, 0.0), 30.0),
            ]

        phase_values: list[float] = []
        for start, window_duration in windows:
            cmd = [
                settings.FFMPEG_PATH,
                "-hide_banner",
            ]
            if start > 0:
                cmd.extend(["-ss", f"{start:.3f}"])
            cmd.extend(["-i", str(audio_path)])
            if window_duration is not None:
                cmd.extend(["-t", f"{window_duration:.3f}"])
            cmd.extend(
                [
                    "-map",
                    "0:a:0",
                    "-vn",
                    "-af",
                    "aphasemeter=video=0,ametadata=print:key=lavfi.aphasemeter.phase:file=-",
                    "-f",
                    "null",
                    "-",
                ]
            )
            result = run_process(
                cmd,
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                check=True,
                shell=False,
            )
            phase_values.extend(
                float(match.group(1))
                for match in re.finditer(
                    r"lavfi\.aphasemeter\.phase=(-?\d+(?:\.\d+)?)",
                    result.stdout,
                )
            )
        return phase_values


    @staticmethod
    def _is_strongly_antiphase(phase_values: list[float]) -> bool:
        if not phase_values:
            return False
        median_phase = statistics.median(phase_values)
        negative_frame_ratio = sum(
            value < AsrAudioPreparer.STRONG_ANTIPHASE_MEDIAN_THRESHOLD
            for value in phase_values
        ) / len(phase_values)
        logger.info(
            "Stereo phase analysis: median={:.3f}, strong_negative_ratio={:.1%}",
            median_phase,
            negative_frame_ratio,
        )
        return (
            median_phase < AsrAudioPreparer.STRONG_ANTIPHASE_MEDIAN_THRESHOLD
            and negative_frame_ratio >= AsrAudioPreparer.STRONG_ANTIPHASE_FRAME_RATIO
        )
