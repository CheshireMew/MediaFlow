"""Public task-system facade. Construction and state mutation live in their owners."""
import asyncio
from collections.abc import Awaitable, Callable

from backend.core.task_control import TaskCancelRequested, TaskPauseRequested
from backend.models.application_errors import DependencyUnavailableError
from backend.models.task_message import TaskMessageParams
from backend.services.task_queue_runner import QueuedExecution


class TaskManager:
    def __init__(self, *, state, queue_runner, progress, control_service, lifecycle, commands,
                 admission, repository, event_publisher, work_registry=None):
        self._state = state
        self._queue_runner = queue_runner
        self._progress = progress
        self._control_service = control_service
        self._lifecycle = lifecycle
        self._commands = commands
        self.work_registry = work_registry
        self._shutting_down = False
        self._admission_lock = asyncio.Lock()
        self._admission = admission
        self._repository = repository
        self._event_publisher = event_publisher

    @property
    def tasks(self):
        return self._state.tasks

    @tasks.setter
    def tasks(self, records):
        self._state.replace_tasks(records)

    def _get_task_update_lock(self, task_id):
        return self._state.get_lock(task_id)

    async def init_async(self):
        self._shutting_down = False
        await self._lifecycle.init()

    async def warm_start_async(self):
        self._shutting_down = False
        await self._lifecycle.warm_start()

    async def ensure_started_async(self):
        if not self._shutting_down:
            await self._lifecycle.ensure_started()

    async def shutdown_async(self):
        if self._shutting_down:
            return
        self._shutting_down = True
        try:
            await self._lifecycle.shutdown(self._control_service, self._queue_runner, self._progress, self._state)
        finally:
            self._state.clear_locks()

    def submit_threadsafe_update(self, loop: asyncio.AbstractEventLoop, task_id: str, **kwargs):
        return self._progress.submit_threadsafe_update(loop, task_id, **kwargs)

    async def drain_threadsafe_updates(self, task_id: str | None = None):
        await self._progress.drain_threadsafe_updates(task_id)

    async def load_runtime_tasks(self):
        await self._lifecycle.load_runtime_tasks()

    async def get_history_snapshot(self):
        await self.wait_until_tasks_loaded()
        return await self._state.queries.get_history_snapshot()

    def serialize_summary(self, task):
        return self._state.queries.serialize_summary(task)

    def serialize_task(self, task):
        return self._state.queries.serialize_task(task)

    def get_queue_summary(self):
        return self._state.queries.get_queue_summary(self._queue_runner.max_concurrent)

    def get_tasks_snapshot(self):
        return self._state.queries.get_tasks_snapshot()

    async def wait_until_tasks_loaded(self):
        await self._lifecycle.wait_until_loaded()

    async def _wait_for_mutation_boundary(self) -> None:
        if self._shutting_down:
            raise RuntimeError("Task manager is shutting down")
        await self.wait_until_tasks_loaded()
        if self.runtime_health_error:
            raise DependencyUnavailableError(self.runtime_health_error, code="task_runtime_unavailable")

    @property
    def runtime_health_error(self):
        return self._lifecycle.load_error or self._queue_runner.health_error

    async def create_task(self, *args, **kwargs):
        async with self._admission_lock:
            await self._wait_for_mutation_boundary()
            return await self._state.create_task(*args, **kwargs)

    async def complete_preparation(self, task_id, execution_spec, *, expected_revision=None, checkpoint=None):
        async with self._admission_lock:
            await self._wait_for_mutation_boundary()
            return await self._admission.complete_preparation(task_id, execution_spec, expected_revision, checkpoint)

    async def fail_preparation(self, task_id, error):
        async with self._admission_lock:
            await self._admission.fail_preparation(task_id, error)

    async def enqueue_task(
        self,
        task_id: str,
        runner: Callable[[], Awaitable[None]],
        queued_message_code: str | None = None,
        queued_message_params: TaskMessageParams | None = None,
        *, expected_status: str = "pending", expected_revision: int | None = None,
    ) -> bool:
        async with self._admission_lock:
            await self._wait_for_mutation_boundary()
            return await self._admission.enqueue_task(
                task_id, runner, queued_message_code, queued_message_params, expected_status, expected_revision,
            )

    def owns_execution(self, task_id: str) -> bool:
        return self._admission.owns_execution(task_id)

    async def begin_task_execution(self, task_id: str, execution: QueuedExecution) -> bool:
        return await self._state.begin_task_execution(task_id, execution, self._queue_runner.is_current)

    def has_stop_request(self, task_id):
        return self._control_service.has_stop_request(task_id)

    def get_stop_request(self, task_id):
        return self._control_service.get_stop_request(task_id)

    def clear_stop_request(self, task_id):
        self._control_service.clear_stop_request(task_id)

    def set_stop_request(self, task_id, request):
        self._control_service.set_stop_request(task_id, request)

    def is_task_running(self, task_id):
        return self._queue_runner.is_running(task_id)

    async def unqueue_task(self, task_id):
        await self._control_service.unqueue_task(task_id)

    def raise_if_control_requested(self, task_id: str | None) -> None:
        if not task_id:
            return
        request = self.get_stop_request(task_id)
        if request == "pause":
            raise TaskPauseRequested("Task paused by user")
        if request == "cancel":
            raise TaskCancelRequested("Task cancelled by user")

    async def mark_controlled_stop(self, task_id, request, message_code=None, message_params=None):
        await self._control_service.mark_controlled_stop(task_id, request, message_code, message_params)

    async def update_task(self, task_id: str, **kwargs):
        await self.ensure_started_async()
        await self._state.update_task(task_id, **kwargs)

    async def pause_task(self, task_id):
        async with self._admission_lock:
            await self._wait_for_mutation_boundary()
            return await self._control_service.pause_task(task_id)

    async def cancel_task(self, task_id):
        async with self._admission_lock:
            await self._wait_for_mutation_boundary()
            return await self._control_service.cancel_task(task_id)

    async def delete_task(self, task_id):
        return await self._commands.delete({task_id}, self._admission_lock, self._wait_for_mutation_boundary)

    async def delete_all_tasks(self):
        return await self._commands.delete(None, self._admission_lock, self._wait_for_mutation_boundary)

    async def pause_all_tasks(self):
        async with self._admission_lock:
            await self._wait_for_mutation_boundary()
            return await self._commands.pause_all_tasks()

    async def cancel_all_tasks(self):
        async with self._admission_lock:
            await self._wait_for_mutation_boundary()
            return await self._commands.cancel_all_tasks()

    def get_task(self, task_id):
        return self._state.get_task(task_id)

    def get_active_tasks(self, task_type: str | None = None):
        return self._state.get_active_tasks(task_type)

    async def get_task_record(self, task_id):
        await self.wait_until_tasks_loaded()
        return await self._state.get_task_record(task_id)
