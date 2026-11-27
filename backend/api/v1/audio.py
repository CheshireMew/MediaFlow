
from fastapi import APIRouter, Request
from backend.application.request_work import await_connected

from backend.models.audio_contracts import DetectSilenceRequest, DetectSilenceResponse


def create_router(audio_application) -> APIRouter:
    router = APIRouter(tags=["Audio"])

    @router.post("/audio/detect-silence", response_model=DetectSilenceResponse)
    async def detect_silence(request: DetectSilenceRequest, connection: Request):
        return await await_connected(connection.is_disconnected, audio_application.detect_silence(request))

    return router
