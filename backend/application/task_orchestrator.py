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
        *,
        pipeline_request_preparer,
        pipeline_runner,
        task_request_deduplicator,
        task_resume_service,
        execution_planner=None,
    ):
        self._task_manager = task_manager
        self._pipeline_request_preparer = pipeline_request_preparer
        self._pipeline_runner = pipeline_runner
        self._task_request_deduplicator = task_request_deduplicator
        self._task_resume_service = task_resume_service
        self._submission_lock = asyncio.Lock()
        self._execution_planner = execution_planner

    async def _prepare_work(self, worker, *args):
        return await run_owned(worker, *args, registry=getattr(self._task_manager, "work_registry", None), lane="interactive")

    def prepare_pipeline_request(self, req: PipelineRequest) -> PipelineRequest:
        return self._pipeline_request_preparer.prepare(req)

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

    def build_resume_runner(self, task, request=None) -> callable:
        request = request or self._task_resume_service.request_for(task)
        spec = getattr(task, "execution_spec", None)
        if spec:
            from backend.services.task_execution_planner import verify_execution_start

            prepared = PipelineRequest.model_validate(spec["request"]).validate_unique_steps()

            async def run_prepared():
                await self._prepare_work(verify_execution_start, spec, getattr(task, "checkpoint", None))
                return await self._pipeline_runner.run(prepared.steps, task.id,
                    checkpoint=getattr(task, "checkpoint", None), execution_spec=spec)
            return run_prepared
        return lambda: self._pipeline_runner.run(
            request.steps,
            task.id,
            checkpoint=getattr(task, "checkpoint", None),
        )

    async def submit_pipeline(self, req: PipelineRequest, *, retry_of: str | None = None) -> dict:
        await self.wait_until_task_state_ready()
        req = (await self._prepare_work(self.prepare_pipeline_request, req)).validate_unique_steps()
        async with self._submission_lock:
            request_params = req.model_dump(mode="json")
            existing_task_id = await self._find_reusable_task(request_params)
            if existing_task_id:
                existing_task = self.get_task(existing_task_id)
                if existing_task:
                    if (existing_task.status == "pending" and self._execution_planner
                            and not self._task_manager.owns_execution(existing_task_id)):
                        # Serialized with submission and resume. An ownerless record
                        # may survive an earlier failure of both writes.
                        await self.enqueue_existing_task(existing_task_id)
                        existing_task = self.get_task(existing_task_id)
                        if not existing_task or not (self._task_manager.owns_execution(existing_task_id)
                                                    or existing_task.status != "pending"):
                            raise TaskConsistencyError("Task was not admitted", code="task_admission_failed")
                        return task_submission_response(self.serialize_task(existing_task))
                    return task_submission_response(
                        self.serialize_task(existing_task),
                        "already_active",
                        {},
                    )
            if self._execution_planner:
                await self._prepare_work(self._execution_planner.check_output_conflicts, req,
                                         self._task_manager.get_active_tasks(), retry_of)
            receipt = None
            previous = await self.get_task_record(retry_of) if retry_of and self._execution_planner else None
            checkpoint = getattr(previous, "checkpoint", None)
            if retry_of and not checkpoint and req.steps[0].step_name == "download":
                from backend.services.workspace_outputs import retry_download_receipt
                receipt = await self._prepare_work(retry_download_receipt, retry_of)
            task_id = await self._task_manager.create_task(
                task_type="pipeline",
                initial_message_code="pipeline_starting" if self._execution_planner else "queued",
                initial_message_params={"completed_steps": 0, "total_steps": len(req.steps)} if self._execution_planner else {},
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
            if self._execution_planner or receipt:
                try:
                    if receipt:
                        from backend.services.workspace_outputs import inherit_download
                        await self._prepare_work(inherit_download, task_id, receipt)
                    if self._execution_planner:
                        if previous and (checkpoint or previous.execution_spec):
                            spec, checkpoint = await self._prepare_work(
                                self._execution_planner.prepare_retry, task_id, req, previous, checkpoint)
                        else:
                            spec = await self._prepare_work(self._execution_planner.prepare, task_id, req)
                        task = await self._task_manager.complete_preparation(task_id, spec, checkpoint=checkpoint)
                except asyncio.CancelledError:
                    await self._task_manager.cancel_task(task_id)
                    raise
                except Exception as exc:
                    await self._task_manager.fail_preparation(task_id, exc)
                    raise
            if task is None:
                raise ResourceNotFoundError("Task was removed during preparation", code="task_not_found")
            if task.status != "pending":
                return task_submission_response(self.serialize_task(task), task.message_code, {})
            try:
                enqueued = await self._task_manager.enqueue_task(
                    task_id, self.build_resume_runner(task), queued_message_code="queued", queued_message_params={},
                )
            except (Exception, asyncio.CancelledError) as error:
                if self._execution_planner and not self._task_manager.owns_execution(task_id):
                    await self._task_manager.fail_preparation(task_id, error)
                raise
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
            return await self._task_resume_service.resume(
                task_id, manager=self._task_manager, planner=self._execution_planner,
                prepare=self._prepare_work, build_runner=self.build_resume_runner,
            )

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
            PipelineRequest.model_validate(task.request_params), retry_of=task.id
        )
