"""Model-free CLI startup checks and optional inference with an existing model."""
import json
import os
import re
import subprocess
import wave
from pathlib import Path

from backend.config import settings
from backend.core.adapters.faster_whisper import FasterWhisperAdapter, FasterWhisperConfig
from backend.utils.owned_process import run_process


def validation_model() -> Path | None:
    candidates = [path for path in settings.ASR_MODEL_DIR.glob("faster-whisper-*")
                  if (path / "model.bin").is_file() and (path / "config.json").is_file()]
    if not candidates:
        return None
    return min(candidates, key=lambda path: (path / "model.bin").stat().st_size)


def validate_faster_whisper_cli(cli_path: Path, work_dir: Path, model: Path | None = None) -> None:
    if model is None:
        result = run_process(
            [str(cli_path), "--help"], capture_output=True, text=True,
            encoding="utf-8", errors="replace", timeout=60,
            env={**os.environ, "HF_HUB_OFFLINE": "1", "TRANSFORMERS_OFFLINE": "1"},
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        output = "\n".join(part for part in (result.stdout, result.stderr) if part)
        if result.returncode != 0:
            raise RuntimeError(f"CLI startup verification failed ({result.returncode}): {output[-2000:]}")
        required = {"--model", "--model_dir", "--device", "--output_format"}
        if not required.issubset(set(re.findall(r"--[\w-]+", output))):
            raise RuntimeError("CLI startup verification did not expose the required transcription arguments.")
        return
    work_dir.mkdir(parents=True, exist_ok=False)
    audio = work_dir / "readiness.wav"
    with wave.open(str(audio), "wb") as output:
        output.setnchannels(1)
        output.setsampwidth(2)
        output.setframerate(16_000)
        output.writeframes(b"\0\0" * 8_000)
    config = FasterWhisperConfig(
        audio_path=audio, output_dir=work_dir / "result", model_name=model.name.removeprefix("faster-whisper-"),
        model_dir=model.parent, device="cpu", language="en", vad_filter=False,
        sentence=False, max_line_count=None,
    )
    adapter = FasterWhisperAdapter(executable_path=cli_path, timeout_seconds=60, offline=True)
    adapter.execute(config)
    result_path = config.output_dir / "readiness.json"
    if not result_path.is_file():
        raise RuntimeError("CLI verification produced no structured transcription result.")
    result = json.loads(result_path.read_text(encoding="utf-8-sig"))
    if not isinstance(result.get("segments"), list):
        raise RuntimeError("CLI verification returned an invalid transcription result.")
