import threading
from pathlib import Path
from typing import Any

from loguru import logger

from backend.core.task_control import TaskControlRequested
from backend.services.asr.model_download_service import ModelDownloadService


class ModelManager:
    def __init__(self, download_service: ModelDownloadService | None = None):
        self._download_service = download_service or ModelDownloadService()
        self._model_instance = None
        self._current_model_name = None
        self._current_device = None
        self._model_lock = threading.RLock()

    @property
    def model_map(self):
        return self._download_service.model_map

    def ensure_model_downloaded(self, model_name: str, progress_callback=None) -> str:
        return self._download_service.ensure_model_downloaded(model_name, progress_callback)

    def get_cached_model_path(self, model_name: str) -> Path:
        return self._download_service.get_cached_model_path(model_name)

    def detect_language(self, audio_path: str, model_name: str, device: str, duration: float) -> str | None:
        """Resolve auto language before the CLI selects its initial prompt."""
        from backend.core.owned_work import check_work_control
        from backend.services.audio_slicing import AudioSlicer
        from backend.services.runtime_diagnostics import RuntimeDiagnosticsService

        try:
            # Reuse the selected cached model; no second model is downloaded.
            audio = AudioSlicer.decode_audio_range(audio_path, 0.0, min(duration, 90.0))
            check_work_control()
            devices = [device, "cpu"] if device.startswith("cuda") else [device]
            for active_device in devices:
                try:
                    model = self.load_model(model_name, active_device)
                    language, probability, _ = model.detect_language(
                        audio=audio, vad_filter=True, language_detection_segments=3,
                    )
                    break
                except RuntimeError as error:
                    if active_device == "cpu" or not RuntimeDiagnosticsService.is_cuda_runtime_unavailable_error(error):
                        raise
                    logger.info("CLI language detection is using CPU because the built-in CUDA runtime is unavailable")
            check_work_control()
            logger.info("ASR language detection: language={} probability={:.3f}", language, probability)
            return language if probability >= 0.5 else None
        finally:
            # The standalone CLI needs this GPU allocation for transcription.
            self.clear_loaded_model()

    def load_model(self, model_name: str, device: str, progress_callback=None) -> Any:
        """
        Load or reload the Whisper model securely from the local models directory.
        """
        with self._model_lock:
            if (
                self._model_instance is not None
                and self._current_model_name == model_name
                and self._current_device == device
            ):
                return self._model_instance

            logger.info(f"Loading Whisper Model: {model_name} on {device}...")

            from faster_whisper import WhisperModel

            try:
                # Inference admission guarantees that the old model is idle.
                # Release it before loading another large model on the same GPU.
                self.clear_loaded_model()
                compute_type = "float16" if device == "cuda" else "int8"
                local_model_path = self.ensure_model_downloaded(model_name, progress_callback)

                if progress_callback:
                    progress_callback(
                        8,
                        "asr_model_initializing",
                        {"model": model_name, "device": device},
                    )
                model_instance = WhisperModel(
                    local_model_path,
                    device=device,
                    compute_type=compute_type,
                    download_root=None,
                )
                self._model_instance = model_instance
                self._current_model_name = model_name
                self._current_device = device
                logger.success(f"Model {model_name} loaded successfully.")
                if progress_callback:
                    progress_callback(10, "asr_model_loaded", {"model": model_name})
                return model_instance
            except TaskControlRequested:
                raise
            except Exception as e:
                logger.error(f"Failed to load model {model_name}: {e}")
                raise RuntimeError(f"Model loading failed: {e}")

    def clear_loaded_model(self) -> None:
        with self._model_lock:
            self._model_instance = None
            self._current_model_name = None
            self._current_device = None
