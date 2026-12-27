"""Own preparation and queue reservation under the caller's admission lock."""
import asyncio

from loguru import logger

from backend.models.application_errors import ConflictError


class TaskAdmission:
    def __init__(self, state, queue_runner, controls, commands):
        self._state = state
        self._queue_runner = queue_runner
        self._controls = controls
        self._commands = commands

    @staticmethod
    def _check_revision(task, expected_revision, *, expected_status=None):
        if expected_revision is None:
            return
        if task is None or task.revision != expected_revision or (expected_status and task.status != expected_status):
            raise ConflictError("Task changed while preparing its execution; retry the action", code="task_control_conflict")

    async def complete_preparation(self, task_id, execution_spec, expected_revision, checkpoint):
        self._commands.ensure_available(task_id)
        task = self._state.get_task(task_id)
        self._check_revision(task, expected_revision, expected_status="paused")
        if task and task.status in {"pending", "paused"}:
            updates = {"checkpoint": checkpoint} if checkpoint is not None else {}
            await self._state.update_task(task_id, status=task.status, execution_spec=execution_spec, **updates)
        return self._state.get_task(task_id)

    async def fail_preparation(self, task_id, error):
        task = self._state.get_task(task_id)
        if task and task.status in {"pending", "paused"}:
            status = "failed" if task.status == "pending" else "paused"
            await self._state.update_task(task_id, status=status, error=str(error),
                                          message_code=status, message_params={})

    def owns_execution(self, task_id: str) -> bool:
        return self._queue_runner.is_queued(task_id) or self._queue_runner.is_running(task_id)

    async def enqueue_task(self, task_id, runner, queued_message_code, queued_message_params,
                            expected_status, expected_revision) -> bool:
        self._commands.ensure_available(task_id)
        task = self._state.get_task(task_id)
        if not task:
            raise ValueError(f"Task not found: {task_id}")

        if task.status != expected_status:
            return False
        self._check_revision(task, expected_revision)
        if self.owns_execution(task_id):
            return False
        if expected_status == "pending" and self._controls.has_stop_request(task_id):
            return False

        self._controls.clear_stop_request(task_id)
        updates = {"status": "pending", "cancelled": False, "error": None}
        if queued_message_code is not None:
            updates["message_code"] = queued_message_code
            updates["message_params"] = queued_message_params or {}
        try:
            execution = self._queue_runner.prepare_enqueue(task_id, runner)
            await self._state.update_task(task_id, **updates)
            await self._queue_runner.dispatch(execution)
        except (Exception, asyncio.CancelledError) as error:
            # Admission owns both the reservation and the durable state until dispatch.
            if not self._queue_runner.is_running(task_id):
                self._queue_runner.discard_task(task_id)
                current = self._state.get_task(task_id)
                if current and current.status == "pending":
                    restored = "paused" if expected_status == "paused" else "failed"
                    await self._state.update_task(task_id, status=restored, message_code=restored,
                                                  message_params={}, error=str(error) or "Queue admission interrupted")
            raise
        logger.info(
            f"Queued task {task_id}. "
            f"pending={self._queue_runner.queued_count()} "
            f"running={self._queue_runner.running_count()}"
        )
        return True
