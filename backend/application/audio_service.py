from backend.core.owned_work import run_owned

from backend.application.media_input import require_input_file
from backend.models.audio_contracts import DetectSilenceRequest, DetectSilenceResponse
from backend.services.audio_silence import SilenceAnalyzer


class AudioApplicationService:
    def __init__(self, work_registry=None):
        self._work_registry = work_registry

    async def detect_silence(
        self,
        request: DetectSilenceRequest,
    ) -> DetectSilenceResponse:
        audio_path = require_input_file(
            request.audio_ref.path,
            label="audio_ref.path",
        )
        intervals = await run_owned(
            SilenceAnalyzer.detect_silence,
            str(audio_path),
            silence_thresh=request.threshold,
            min_silence_dur=request.min_duration,
            registry=self._work_registry,
        )
        return DetectSilenceResponse(silence_intervals=intervals)
