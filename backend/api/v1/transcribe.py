from fastapi import APIRouter, Request
from backend.application.request_work import await_connected

from backend.models.transcription_contracts import TranscribeSegmentRequest, TranscribeSegmentResponse

def create_router(transcription) -> APIRouter:
    router = APIRouter(prefix="/transcribe", tags=["Transcription"])

    @router.post("/segment", response_model=TranscribeSegmentResponse)
    async def transcribe_segment(req: TranscribeSegmentRequest, connection: Request):
        return TranscribeSegmentResponse.model_validate(
            await await_connected(connection.is_disconnected, transcription.transcribe_segment(req))
        )

    return router
