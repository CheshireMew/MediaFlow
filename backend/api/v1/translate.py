from fastapi import APIRouter, Request
from backend.application.request_work import await_connected

from backend.models.translation_contracts import ImmediateTranslationResponse, TranslationRequest as TranslateRequest

def create_router(translation) -> APIRouter:
    router = APIRouter(prefix="/translate", tags=["Translator"])

    @router.post("/segment", response_model=ImmediateTranslationResponse)
    async def translate_segment_sync(req: TranslateRequest, connection: Request):
        translated = await await_connected(connection.is_disconnected, translation.translate_immediate(req))
        return ImmediateTranslationResponse.model_validate(translated)

    return router
