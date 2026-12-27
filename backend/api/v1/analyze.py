"""
URL Analysis API endpoints.
"""
from fastapi import APIRouter
from pydantic import BaseModel, HttpUrl
from backend.models.download_contracts import AnalyzeResult


class AnalyzeRequest(BaseModel):
    url: HttpUrl


def create_router(download_application) -> APIRouter:
    router = APIRouter(prefix="/analyze", tags=["Analyze"])

    @router.post("/", response_model=AnalyzeResult)
    async def analyze_url(req: AnalyzeRequest):
        """Analyze a URL without downloading it."""
        return await download_application.analyze_url(str(req.url))

    return router
