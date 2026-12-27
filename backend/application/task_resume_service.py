"""Rebuild a paused task, then recheck its revision at queue admission."""
from backend.models.application_errors import ConflictError, InvalidInputError, ResourceNotFoundError
from backend.models.pipeline_contracts import PipelineRequest


class TaskResumeService:
    @staticmethod
    def request_for(task) -> PipelineRequest:
        if not task.request_params:
            raise InvalidInputError(
                "Cannot resume task: missing parameters",
                code="task_resume_parameters_missing",
                details={"task_id": task.id},
            )
        return PipelineRequest.model_validate(task.request_params).validate_unique_steps()

    async def resume(self, task_id, *, manager, planner, prepare, build_runner) -> dict:
        await manager.wait_until_tasks_loaded()
        task = manager.get_task(task_id)
        if not task:
            raise ResourceNotFoundError("Task not found", code="task_not_found")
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
        persisted = self.request_for(task)
        if planner and not spec:
            spec, checkpoint = await prepare(planner.prepare_resume, task.id,
                persisted, getattr(task, "checkpoint", None))
            task = await manager.complete_preparation(task.id, spec,
                expected_revision=task.revision, checkpoint=checkpoint)
        if spec:
            from backend.services.task_execution_planner import verify_execution_start

            await prepare(verify_execution_start, spec, getattr(task, "checkpoint", None))
        enqueued = await manager.enqueue_task(
            task_id, build_runner(task, persisted), queued_message_code="queued", queued_message_params={},
            expected_status="paused", expected_revision=task.revision,
        )
        if enqueued is False:
            raise ConflictError("Task changed or is still stopping; retry resume", code="task_control_conflict")
        return {"message_code": "resumed", "message_params": {}, "status": manager.get_task(task_id).status}
