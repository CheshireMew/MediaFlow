from __future__ import annotations

import os
import shutil
import uuid

from loguru import logger

from backend.config import settings
from backend.core.adapters.faster_whisper import (
    FasterWhisperAdapter,
    FasterWhisperConfig,
)
from backend.core.asr_execution import batch_size_for, serialized_inference
from backend.core.task_control import TaskControlRequested
from backend.models.media_contracts import TaskResult
from backend.models.transcription_contracts import (
    DEFAULT_ASR_VAD_FILTER,
    TranscriptionEngine,
)
from backend.services.asr.audio_preparation import AsrAudioPreparer
from backend.services.audio_slicing import AudioSlicer
from backend.services.video.media_prober import MediaProber

from .cli_prewarm import CliPrewarmManager
from .core_strategies import CoreStrategies
from .engine_executor import ASREngineExecutor
from .model_manager import ModelManager
from .workspace import create_segment_audio_path, create_transcription_work_dir
from .result import build_transcription_result


class ASRService:
    def __init__(
        self,
        *,
        model_manager=None,
        adapter=None,
        core_strategies=None,
        prewarm_manager=None,
        engine_executor=None,
    ):
        model_manager = model_manager or ModelManager()
        adapter = adapter or FasterWhisperAdapter()
        if core_strategies is None:
            core_strategies = CoreStrategies()
        self._model_manager = model_manager
        self._prewarm = prewarm_manager or CliPrewarmManager(
            model_manager=model_manager,
            adapter=adapter,
        )
        self._engines = engine_executor or ASREngineExecutor(
            model_manager=model_manager,
            adapter=adapter,
            core_strategies=core_strategies,
        )

    def start_cli_prewarm(self, model_name: str = "base", device: str = "cpu") -> bool:
        return self._prewarm.start(model_name=model_name, device=device)

    def close(self) -> None:
        self._prewarm.stop()
        self._model_manager.clear_loaded_model()

    @serialized_inference
    def transcribe(
        self,
        *,
        audio_path: str,
        model_name: str = "base",
        device: str = "cpu",
        engine: TranscriptionEngine = "builtin",
        language: str | None = None,
        vad_filter: bool = DEFAULT_ASR_VAD_FILTER,
        task_id: str | None = None,
        initial_prompt: str | None = None,
        progress_callback=None,
    ) -> TaskResult:
        if not os.path.exists(audio_path):
            logger.error("Audio file not found: {}", audio_path)
            return TaskResult(success=False, error=f"File not found: {audio_path}")

        use_cli = engine == "cli"
        if use_cli and self._prewarm.available_cli_path() is None:
            return TaskResult(
                success=False,
                error=(
                    "CLI transcription engine is unavailable: the executable is missing "
                    "or invalid. Select an existing faster-whisper-xxl executable "
                    "in Settings, then retry."
                ),
            )

        work_dir = create_transcription_work_dir(task_id)
        try:
            media_info = MediaProber.probe_media(audio_path)
            duration = media_info.duration
            prepared_audio_path = AsrAudioPreparer.prepare_for_transcription(
                audio_path,
                work_dir / "input.flac",
                media_info=media_info,
            )
        except Exception as error:
            shutil.rmtree(work_dir, ignore_errors=True)
            logger.error("Failed to prepare ASR audio input: {}", error)
            return TaskResult(
                success=False,
                error=f"Failed to prepare audio for transcription: {error}",
            )

        try:
            if use_cli:
                segments = self._transcribe_cli(
                    audio_path=prepared_audio_path,
                    duration=duration,
                    work_dir=work_dir,
                    model_name=model_name,
                    device=device,
                    language=language,
                    initial_prompt=initial_prompt,
                    vad_filter=vad_filter,
                    progress_callback=progress_callback,
                )
            else:
                segments = self._engines.execute_builtin_with_device_fallback(
                    audio_path=str(prepared_audio_path),
                    duration=duration,
                    model_name=model_name,
                    device=device,
                    language=language,
                    initial_prompt=initial_prompt,
                    vad_filter=vad_filter,
                    progress_callback=progress_callback,
                )
        except TaskControlRequested:
            raise
        except Exception as error:
            label = "CLI" if use_cli else "Built-in"
            logger.error("{} transcription failed: {}", label, error)
            return TaskResult(success=False, error=f"{label} transcription failed: {error}")
        finally:
            shutil.rmtree(work_dir, ignore_errors=True)

        return build_transcription_result(
            segments,
            audio_path=audio_path,
            duration=duration,
            language=language,
            task_id=task_id,
            progress_callback=progress_callback,
        )

    def _transcribe_cli(
        self,
        *,
        audio_path,
        duration,
        work_dir,
        model_name,
        device,
        language,
        initial_prompt,
        vad_filter,
        progress_callback,
    ):
        # A cached built-in model must not keep its GPU allocation while the
        # standalone executable loads another copy.
        self._model_manager.clear_loaded_model()
        self._model_manager.ensure_model_downloaded(model_name, progress_callback)
        self._prewarm.join_running(
            model_name=model_name,
            device=device,
            reason="real transcription is starting",
            progress_callback=progress_callback,
        )
        if language in {None, "auto"} and (not initial_prompt or initial_prompt == "auto"):
            try:
                detected = self._model_manager.detect_language(str(audio_path), model_name, device, duration)
                if isinstance(detected, str):
                    language = detected
            except TaskControlRequested:
                raise
            except Exception as error:
                # Silence or inconclusive speech must not fail a transcription.
                # The CLI can still use its own automatic language detection.
                logger.warning("Initial ASR language detection unavailable: {}", error)
        config = FasterWhisperConfig(
            audio_path=audio_path,
            output_dir=work_dir,
            model_name=model_name,
            model_dir=settings.ASR_MODEL_DIR,
            language=language,
            initial_prompt=initial_prompt,
            vad_filter=vad_filter,
            device=device,
            batch_size=batch_size_for(duration, device, vad_filter),
        )
        return self._engines.execute_cli_with_device_fallback(config, progress_callback)

    def transcribe_segment(
        self,
        *,
        audio_path: str,
        start: float,
        end: float,
        model_name: str = "base",
        device: str = "cpu",
        language: str | None = None,
        engine: TranscriptionEngine = "builtin",
        vad_filter: bool = DEFAULT_ASR_VAD_FILTER,
        task_id: str | None = None,
        initial_prompt: str | None = None,
        progress_callback=None,
    ) -> TaskResult:
        segment_id = str(uuid.uuid4())[:8]
        segment_path = create_segment_audio_path(segment_id)
        try:
            AudioSlicer.extract_segment(audio_path, start, end, str(segment_path))
            result = self.transcribe(
                audio_path=str(segment_path),
                model_name=model_name,
                device=device,
                language=language,
                engine=engine,
                vad_filter=vad_filter,
                task_id=task_id or f"seg_{segment_id}",
                initial_prompt=initial_prompt,
                progress_callback=progress_callback,
            )
            if result.success:
                transcription_output = result.outputs.transcription
                if transcription_output is None:
                    return TaskResult(
                        success=False,
                        error="Transcription completed without a typed output",
                    )
                for segment in transcription_output.segments:
                    segment.start += start
                    segment.end += start
            return result
        except TaskControlRequested:
            raise
        except Exception as error:
            logger.error("Segment transcription failed: {}", error)
            return TaskResult(success=False, error=str(error))
        finally:
            if segment_path.exists():
                try:
                    os.remove(segment_path)
                except OSError:
                    pass
