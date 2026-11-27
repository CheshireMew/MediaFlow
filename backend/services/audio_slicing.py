"""PCM file slicing and in-memory audio range decoding."""
import subprocess

from pathlib import Path
from typing import List, Tuple

from loguru import logger

from backend.config import settings
from backend.utils.owned_process import run_process


class AudioSlicer:
    @staticmethod
    def split_audio_physically(audio_path: str, split_points: List[float], output_dir: Path) -> List[Tuple[str, float]]:
        """
        Split audio into precisely trimmed PCM WAV chunks.
        Using mp3 here introduces encoder delay/padding that can accumulate
        drift when chunk timestamps are stitched back onto the original media.
        Returns list of (chunk_path, start_offset_seconds).
        """
        chunks = []
        current_start = 0.0

        # Add end of file as final point
        all_points = split_points + [None]

        for idx, end_point in enumerate(all_points):
            chunk_filename = f"chunk_{idx:03d}.wav"
            chunk_path = output_dir / chunk_filename

            trim_filter = f"atrim=start={current_start:.3f}"
            if end_point is not None:
                trim_filter += f":end={end_point:.3f}"
            trim_filter += ",asetpts=PTS-STARTPTS"

            cmd = [
                settings.FFMPEG_PATH, "-y",
                "-i", audio_path,
                "-vn",
                "-af", trim_filter,
                "-ac", "1",
                "-ar", "16000",
                "-c:a", "pcm_s16le",
                str(chunk_path),
            ]

            try:
                # Validate input path before processing each chunk (though verified at start)
                if not Path(audio_path).exists():
                    raise FileNotFoundError(f"Source file lost: {audio_path}")

                run_process(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True, shell=False)
                chunks.append((str(chunk_path), current_start))
                current_start = end_point if end_point is not None else current_start
            except Exception as e:
                logger.error(f"Failed to create chunk {idx}: {e}")

        return chunks


    @staticmethod
    def build_audio_chunk_ranges(
        duration: float,
        split_points: List[float],
    ) -> List[Tuple[float, float]]:
        """Build non-overlapping time ranges without creating derivative files."""
        valid_points = sorted({
            float(point)
            for point in split_points
            if 0 < float(point) < duration
        })
        boundaries = [0.0, *valid_points, max(0.0, duration)]
        return [
            (start, end)
            for start, end in zip(boundaries, boundaries[1:])
            if end > start
        ]


    @staticmethod
    def decode_audio_range(audio_path: str, start: float, end: float):
        """Decode one ASR range directly to an in-memory float32 waveform."""
        if not Path(audio_path).is_file():
            raise FileNotFoundError(f"Audio file not found: {audio_path}")
        if end <= start:
            raise ValueError("Audio range end must be greater than start")

        cmd = [
            settings.FFMPEG_PATH,
            "-hide_banner",
            "-v",
            "error",
            "-ss",
            f"{start:.6f}",
            "-i",
            audio_path,
            "-t",
            f"{end - start:.6f}",
            "-map",
            "0:a:0",
            "-vn",
            "-ac",
            "1",
            "-ar",
            "16000",
            "-f",
            "f32le",
            "pipe:1",
        ]
        result = run_process(
            cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            check=True,
            shell=False,
        )
        import numpy as np

        audio = np.frombuffer(result.stdout, dtype="<f4")
        if audio.size == 0:
            raise RuntimeError(f"Decoded audio range is empty: {start:.3f}-{end:.3f}")
        return audio


    @staticmethod
    def extract_segment(audio_path: str, start: float, end: float, output_path: str) -> str:
        """
        Extract a specific segment from audio file.
        Returns the path to the extracted file.
        """
        if not Path(audio_path).exists():
            raise FileNotFoundError(f"Audio file not found: {audio_path}")

        if end <= start:
            raise ValueError("End time must be greater than start time")

        output_path_obj = Path(output_path)
        if output_path_obj.suffix.lower() != ".wav":
            output_path_obj = output_path_obj.with_suffix(".wav")

        trim_filter = f"atrim=start={start:.3f}:end={end:.3f},asetpts=PTS-STARTPTS"
        cmd = [
            settings.FFMPEG_PATH, "-y",
            "-i", audio_path,
            "-vn",
            "-af", trim_filter,
            "-ar", "16000",
            "-c:a", "pcm_s16le",
            str(output_path_obj)
        ]

        logger.info(f"Extracting segment: {start:.2f}-{end:.2f} to {output_path_obj}")
        run_process(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True, shell=False)
        return str(output_path_obj)
