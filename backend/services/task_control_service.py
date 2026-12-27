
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
        if request in {"pause", "cancel"}:
            await self._finish_stop(task_id, request, message_code, message_params)
        self.clear_stop_request(task_id)

    async def _finish_stop(self, task_id, request, message_code=None, message_params=None):
        status = "paused" if request == "pause" else "cancelled"
        await self._state.update_task(
            task_id, status=status, cancelled=request == "cancel",
            message_code=message_code or status, message_params=message_params or {},
        )

    async def pause_task(self, task_id: str) -> bool:
        return await self._request_stop(task_id, "pause")

    async def cancel_task(self, task_id: str) -> bool:
        return await self._request_stop(task_id, "cancel")

    async def _request_stop(self, task_id: str, request: str) -> bool:
        task = self._state.get_task(task_id)
        if not task:
            return False
        pause = request == "pause"
        if self._queue.is_running(task_id) or task.status == "running":
            self.set_stop_request(task_id, request)
            code = "pause_requested" if pause else "cancellation_requested"
            await self._state.update_task(task_id, message_code=code, message_params={})
            return True
        if task.status == "pending":
            # Keep the request visible to workers that have just taken the reservation.
            self.set_stop_request(task_id, request)
            await self.unqueue_task(task_id)
            await self._finish_stop(task_id, request, "paused_in_queue" if pause else "cancelled_in_queue")
            return True
        if task.status == "paused" and not pause:
            self.clear_stop_request(task_id)
            await self._finish_stop(task_id, request)
            return True
        return task.status == ("paused" if pause else "cancelled")
