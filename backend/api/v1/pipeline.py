from typing import Annotated

from fastapi import APIRouter
from pydantic import AfterValidator

from backend.models.pipeline_contracts import PipelineRequest
from backend.models.task_contracts import TaskResponse


def create_router(task_orchestrator) -> APIRouter:
    router = APIRouter(prefix="/pipeline", tags=["Pipeline"])

    @router.post("/run", response_model=TaskResponse)
    async def run_pipeline(req: Annotated[PipelineRequest, AfterValidator(PipelineRequest.validate_unique_steps)]):
        for step in req.steps:
            if step.step_name == "download":
                step.params.validate_submission()
        return await task_orchestrator.submit_pipeline(req)

    return router
