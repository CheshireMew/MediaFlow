import asyncio
from typing import TYPE_CHECKING

from backend.models.pipeline_contracts import PipelineRequest
from backend.models.task_message import TaskMessageParams
from backend.core.owned_work import run_owned
from backend.application.task_submission_response import task_submission_response
from backend.models.application_errors import (
    ConflictError,
    InvalidInputError,
    ResourceNotFoundError,
    TaskConsistencyError,
)

if TYPE_CHECKING:
    from backend.services.task_manager import TaskManager


class TaskOrchestrator:
    def __init__(
        self,
        task_manager: "TaskManager",
        settings_manager,
        *,
        pipeline_request_preparer,
        pipeline_runner,
        task_request_deduplicator,
        task_resume_service,
        execution_planner=None,
    ):
        self._task_manager = task_manager
        self._settings_manager = settings_manager
        self._pipeline_request_preparer = pipeline_request_preparer
        self._pipeline_runner = pipeline_runner
        self._task_request_deduplicator = task_request_deduplicator
        self._task_resume_service = task_resume_service
        self._submission_lock = asyncio.Lock()
        self._execution_planner = execution_planner

    async def _prepare_work(self, worker, *args):
        return await run_owned(worker, *args, registry=getattr(self._task_manager, "work_registry", None), lane="interactive")

    def prepare_pipeline_request(self, req: PipelineRequest) -> PipelineRequest:
        return self._pipeline_request_preparer.prepare(
            req,
            self._settings_manager.get_settings(),
        )

    def find_existing_task(self, task_type: str, request_params: dict) -> str | None:
        return self._task_request_deduplicator.find_existing_task(
            self._task_manager.get_active_tasks(task_type),
            task_type,
            request_params,
        )

    def get_task(self, task_id: str):
        return self._task_manager.get_task(task_id)

    async def get_task_record(self, task_id: str):
        return await self._task_manager.get_task_record(task_id)

    def serialize_task(self, task):
        if task is None:
            raise ResourceNotFoundError(
                "Task not found",
                code="task_not_found",
            )
        return self._task_manager.serialize_task(task)

    async def wait_until_task_state_ready(self) -> None:
        await self._task_manager.wait_until_tasks_loaded()

    async def enqueue_existing_task(
        self,
        task_id: str,
        queued_message_code: str = "queued",
        queued_message_params: TaskMessageParams | None = None,
    ) -> None:
        task = self.get_task(task_id)
        if not task:
            raise ResourceNotFoundError("Task not found", code="task_not_found")
        await self._task_manager.enqueue_task(
            task_id,
            self.build_resume_runner(task),
            queued_message_code=queued_message_code,
            queued_message_params=queued_message_params,
        )

    async def reset_paused_task(
        self,
        task_id: str,
        message_code: str = "resumed",
        message_params: TaskMessageParams | None = None,
        request_params: dict | None = None,
    ) -> None:
        await self._task_resume_service.reset_paused_task(
            self._task_manager,
            task_id,
            message_code=message_code,
            message_params=message_params,
            request_params=request_params,
        )

    def build_resume_runner(self, task) -> callable:
        if not task.request_params:
            raise InvalidInputError(
                "Cannot resume task: missing parameters",
                code="task_resume_parameters_missing",
                details={"task_id": task.id},
            )
        request = PipelineRequest.model_validate(task.request_params)
        spec = getattr(task, "execution_spec", None)
        if spec:
            from backend.services.task_execution_planner import verify_execution_start

            async def run_prepared():
                await self._prepare_work(verify_execution_start, spec, getattr(task, "checkpoint", None))
                prepared = PipelineRequest.model_validate(spec["request"])
                return await self._pipeline_runner.run(prepared.steps, task.id,
                    checkpoint=getattr(task, "checkpoint", None), execution_spec=spec)
            return run_prepared
        return lambda: self._pipeline_runner.run(
            request.steps,
            task.id,
            checkpoint=getattr(task, "checkpoint", None),
        )

    async def submit_pipeline(self, req: PipelineRequest) -> dict:
        await self.wait_until_task_state_ready()
        req = self.prepare_pipeline_request(req)
        async with self._submission_lock:
            request_params = req.model_dump(mode="json")
            existing_task_id = await self._find_reusable_task(request_params)
            if existing_task_id:
                existing_task = self.get_task(existing_task_id)
                if existing_task:
                    return task_submission_response(
                        self.serialize_task(existing_task),
                        "already_active",
                        {},
                    )
            if self._execution_planner:
                self._execution_planner.check_output_conflicts(req, self._task_manager.get_active_tasks())
            task_id = await self._task_manager.create_task(
                task_type="pipeline",
                initial_message_code="queued",
                initial_message_params={},
                task_name=req.task_name,
                request_params=request_params,
            )
            task = self.get_task(task_id)
            if not task:
                raise TaskConsistencyError(
                    f"Task {task_id} was not available after creation",
                    code="task_missing_after_creation",
                    details={"task_id": task_id},
                )
            if self._execution_planner:
                try:
                    spec = await self._prepare_work(self._execution_planner.prepare, task_id, req)
                    task = await self._task_manager.complete_preparation(task_id, spec)
                except asyncio.CancelledError:
                    await self._task_manager.cancel_task(task_id)
                    raise
                except Exception as exc:
                    await self._task_manager.fail_preparation(task_id, exc)
                    raise
            if task is None:
                raise ResourceNotFoundError("Task was removed during preparation", code="task_not_found")
            enqueued = await self._task_manager.enqueue_task(
                task_id,
                self.build_resume_runner(task),
                queued_message_code="queued",
                queued_message_params={},
            )
            return task_submission_response(
                self.serialize_task(self.get_task(task_id)),
                "queued" if enqueued is not False else self.get_task(task_id).message_code,
                {},
            )

    async def _find_reusable_task(self, request_params):
        candidates = self._task_manager.get_active_tasks("pipeline")
        for task in self._task_request_deduplicator.find_matching_tasks(candidates, "pipeline", request_params):
            if not self._execution_planner or await self._prepare_work(
                self._execution_planner.can_reuse, getattr(task, "execution_spec", None),
            ):
                current = self.get_task(task.id)
                if current and self._task_request_deduplicator.find_existing_task([current], "pipeline", request_params):
                    return current.id
        return None

    async def resume_task(self, task_id: str) -> dict:
        async with self._submission_lock:
            return await self._resume_task(task_id)

    async def _resume_task(self, task_id: str) -> dict:
        await self.wait_until_task_state_ready()
        task = self.get_task(task_id)
        if not task:
            raise ResourceNotFoundError("Task not found", code="task_not_found")
        if not task.request_params:
            raise InvalidInputError(
                "Cannot resume task: missing parameters",
                code="task_resume_parameters_missing",
                details={"task_id": task_id},
            )
        if task.status == "running":
            return {
                "message_code": "already_running",
                "message_params": {},
                "status": "running",
            }
        if task.status != "paused":
            raise ConflictError(
                "Only paused tasks can be resumed",
                code="task_not_paused",
                details={"task_id": task_id, "status": task.status},
            )

        spec = getattr(task, "execution_spec", None)
        if self._execution_planner and not spec:
            spec, checkpoint = await self._prepare_work(self._execution_planner.prepare_resume, task.id,
                PipelineRequest.model_validate(task.request_params), getattr(task, "checkpoint", None))
            task = await self._task_manager.complete_preparation(task.id, spec,
                expected_revision=task.revision, checkpoint=checkpoint)
        if spec:
            from backend.services.task_execution_planner import verify_execution_start

            await self._prepare_work(verify_execution_start, spec, getattr(task, "checkpoint", None))
        enqueued = await self._task_manager.enqueue_task(
            task_id, self.build_resume_runner(task), queued_message_code="queued", queued_message_params={},
            expected_status="paused", expected_revision=task.revision,
        )
        if enqueued is False:
            raise ConflictError("Task changed or is still stopping; retry resume", code="task_control_conflict")
        return {"message_code": "resumed", "message_params": {}, "status": self.get_task(task_id).status}

    async def retry_task(self, task_id: str) -> dict:
        await self.wait_until_task_state_ready()
        task = await self.get_task_record(task_id)
        if not task:
            raise ResourceNotFoundError("Task not found", code="task_not_found")
        if task.status != "failed":
            raise ConflictError(
                "Only failed tasks can be retried",
                code="task_not_failed",
                details={"task_id": task_id, "status": task.status},
            )
        if not task.request_params:
            raise InvalidInputError(
                "Cannot retry task: missing parameters",
                code="task_retry_parameters_missing",
                details={"task_id": task_id},
            )
        return await self.submit_pipeline(
            PipelineRequest.model_validate(task.request_params)
        )
