
from backend.models.task_message import TaskMessageParams
from backend.services.task_state_store import TaskStateStore
from backend.services.task_queue_runner import TaskQueueRunner
from backend.services.task_runtime_state import TaskRuntimeState


class TaskControlService:
    def __init__(self, *, state: TaskStateStore, queue_runner: TaskQueueRunner, runtime_state: TaskRuntimeState):
        self._state = state
        self._queue = queue_runner
        self._requests = runtime_state.stop_requests

    def has_stop_request(self, task_id: str) -> bool:
        return task_id in self._requests

    def get_stop_request(self, task_id: str) -> str | None:
        return self._requests.get(task_id)

    def clear_stop_request(self, task_id: str) -> None:
        self._requests.pop(task_id, None)

    def set_stop_request(self, task_id: str, request: str) -> None:
        self._requests[task_id] = request

    async def unqueue_task(self, task_id: str) -> None:
        self._queue.unqueue(task_id)
        await self._state.publish_queue_positions()

    async def mark_controlled_stop(
        self,
        task_id: str,
        request: str | None,
        message_code: str | None = None,
        message_params: TaskMessageParams | None = None,
    ) -> None:
        if request == "pause":
            await self._state.update_task(
                task_id,
                status="paused",
                cancelled=False,
                message_code=message_code or "paused",
                message_params=message_params or {},
            )
        elif request == "cancel":
            await self._state.update_task(
                task_id,
                status="cancelled",
                cancelled=True,
                message_code=message_code or "cancelled",
                message_params=message_params or {},
            )
        self.clear_stop_request(task_id)

    async def pause_task(self, task_id: str) -> bool:
        task = self._state.get_task(task_id)
        if not task:
            return False

        if self._queue.is_running(task_id) or task.status == "running":
            self.set_stop_request(task_id, "pause")
            await self._state.update_task(
                task_id,
                message_code="pause_requested",
                message_params={},
            )
            return True

        if task.status == "pending":
            self.set_stop_request(task_id, "pause")
            await self.unqueue_task(task_id)
            await self._state.update_task(
                task_id,
                status="paused",
                cancelled=False,
                message_code="paused_in_queue",
                message_params={},
            )
            return True

        return task.status == "paused"

    async def cancel_task(self, task_id: str) -> bool:
        task = self._state.get_task(task_id)
        if not task:
            return False

        if self._queue.is_running(task_id) or task.status == "running":
            self.set_stop_request(task_id, "cancel")
            await self._state.update_task(
                task_id,
                message_code="cancellation_requested",
                message_params={},
            )
            return True

        if task.status == "pending":
            self.set_stop_request(task_id, "cancel")
            await self.unqueue_task(task_id)
            await self._state.update_task(
                task_id,
                status="cancelled",
                cancelled=True,
                message_code="cancelled_in_queue",
                message_params={},
            )
            return True

        if task.status == "paused":
            self.clear_stop_request(task_id)
            await self._state.update_task(
                task_id,
                status="cancelled",
                cancelled=True,
                message_code="cancelled",
                message_params={},
            )
            return True

        return task.status == "cancelled"
