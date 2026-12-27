import asyncio
from collections.abc import Awaitable, Callable
from dataclasses import dataclass

from loguru import logger

from backend.config import settings
from backend.core.task_control import TaskControlRequested, TaskPauseRequested
from backend.models.task_snapshot import TaskSnapshot
from backend.services.task_runtime_state import TaskRuntimeState

TaskRunner = Callable[[], Awaitable[None]]


@dataclass(frozen=True, eq=False)
class QueuedExecution:
    task_id: str
    runner: TaskRunner


@dataclass(frozen=True)
class TaskQueueCallbacks:
    get_task: Callable[[str], TaskSnapshot | None]
    get_stop_request: Callable[[str], str | None]
    clear_stop_request: Callable[[str], None]
    mark_controlled_stop: Callable[..., Awaitable[None]]
    begin_task_execution: Callable[[str, QueuedExecution], Awaitable[bool]]
    update_task: Callable[..., Awaitable[None]]


class TaskQueueRunner:
    def __init__(
        self,
        runtime_state: TaskRuntimeState,
        *,
        max_concurrent: int | None = None,
    ):
        self._runtime_state = runtime_state
        self._queue: asyncio.Queue[QueuedExecution] = asyncio.Queue()
        self._execution_specs: dict[str, QueuedExecution] = {}
        self._workers: list[asyncio.Task] = []
        self._max_concurrent = max(1, max_concurrent or settings.TASK_MAX_CONCURRENT)
        self._faults: dict[str, str] = {}
        self._stopping = False

    @property
    def health_error(self) -> str | None:
        return "; ".join(self._faults.values()) or None

    @property
    def max_concurrent(self) -> int:
        return self._max_concurrent

    def is_running(self, task_id: str) -> bool:
        return task_id in self._runtime_state.running_ids

    def is_queued(self, task_id: str) -> bool:
        return task_id in self._runtime_state.queued_ids

    def is_current(self, execution: QueuedExecution) -> bool:
        return self._execution_specs.get(execution.task_id) is execution

    def running_count(self) -> int:
        return len(self._runtime_state.running_ids)

    def queued_count(self) -> int:
        return len(self._runtime_state.queued_ids)

    def unqueue(self, task_id: str) -> None:
        self._runtime_state.unmark_queued(task_id)
        self._execution_specs.pop(task_id, None)

    def discard_task(self, task_id: str) -> None:
        self._runtime_state.unmark_queued(task_id)
        self._runtime_state.unmark_running(task_id)
        self._execution_specs.pop(task_id, None)

    async def wait_until_stopped(
        self,
        task_ids: set[str],
        *,
        timeout_seconds: float,
    ) -> set[str]:
        loop = asyncio.get_running_loop()
        deadline = loop.time() + timeout_seconds
        while True:
            remaining = task_ids & self._runtime_state.running_ids
            if not remaining:
                return set()
            if loop.time() >= deadline:
                return set(remaining)
            await asyncio.sleep(0.05)

    def clear(self) -> None:
        self._runtime_state.clear()
        self._execution_specs.clear()

    def prepare_enqueue(self, task_id: str, runner: TaskRunner) -> QueuedExecution:
        execution = QueuedExecution(task_id, runner)
        self._execution_specs[task_id] = execution
        self._runtime_state.mark_queued(task_id)
        return execution

    async def dispatch(self, execution: QueuedExecution) -> None:
        await self._queue.put(execution)

    def start(self, tasks: TaskQueueCallbacks) -> None:
        self._stopping = False
        self._workers = [worker for worker in self._workers if not worker.done()]
        for index in range(len(self._workers), self._max_concurrent):
            self._workers.append(asyncio.create_task(self._supervise(tasks, index)))
        logger.info(f"Started {len(self._workers)} task queue workers.")

    async def shutdown(self) -> None:
        self._stopping = True
        for worker in self._workers:
            worker.cancel()
        if self._workers:
            await asyncio.gather(*self._workers, return_exceptions=True)
        self._workers.clear()
        self._execution_specs.clear()
        self._faults.clear()

    async def _supervise(self, tasks: TaskQueueCallbacks, worker_index: int) -> None:
        key = f"worker:{worker_index}"
        while not self._stopping:
            try:
                await self._worker_loop(tasks, worker_index)
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                self._faults[key] = f"Queue worker recovering: {type(exc).__name__}"
                logger.exception("Queue worker {} restarting", worker_index)
                await asyncio.sleep(0.2)
            finally:
                self._faults.pop(key, None)

    async def _persist_failure(self, tasks: TaskQueueCallbacks, task_id: str, error: Exception) -> None:
        delay = 0.1
        while not self._stopping:
            task = tasks.get_task(task_id)
            if task is None or task.status in {"completed", "failed", "cancelled", "paused"}:
                self._faults.pop(task_id, None)
                return
            try:
                await tasks.update_task(
                    task_id, status="failed", message_code="failed", message_params={}, error=str(error),
                )
                self._faults.pop(task_id, None)
                return
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                self._faults[task_id] = f"Task {task_id} failure could not be persisted: {type(exc).__name__}"
                logger.error(self._faults[task_id])
                await asyncio.sleep(delay)
                delay = min(delay * 2, 5.0)

    async def _worker_loop(self, tasks: TaskQueueCallbacks, worker_index: int) -> None:
        while True:
            execution = await self._queue.get()
            task_id = execution.task_id
            owns_execution = False
            try:
                if self._execution_specs.get(task_id) is not execution:
                    continue
                task = tasks.get_task(task_id)
                if not task:
                    tasks.clear_stop_request(task_id)
                    continue
                request = tasks.get_stop_request(task_id)
                if request and task.status != "running":
                    message_code = (
                        "paused_in_queue" if request == "pause" else "cancelled_in_queue"
                    )
                    await tasks.mark_controlled_stop(
                        task_id,
                        request,
                        message_code,
                        {},
                    )
                    continue
                if task.status != "pending":
                    continue

                if not await tasks.begin_task_execution(task_id, execution):
                    continue
                owns_execution = True
                logger.info(f"[Queue:{worker_index}] Starting task {task_id}")
                await execution.runner()
                task = tasks.get_task(task_id)
                if task is not None and task.status == "running":
                    raise RuntimeError("Task execution ended without publishing a final status")
            except TaskControlRequested as e:
                logger.info(f"[Queue:{worker_index}] Task {task_id} stopped cooperatively: {type(e).__name__}")
                task = tasks.get_task(task_id)
                if task is not None and task.status == "running":
                    control = "pause" if isinstance(e, TaskPauseRequested) else "cancel"
                    try:
                        await tasks.mark_controlled_stop(task_id, control, "paused" if control == "pause" else "cancelled", {})
                    except Exception as error:
                        await self._persist_failure(tasks, task_id, error)
            except asyncio.CancelledError:
                raise
            except Exception as e:
                logger.exception(f"[Queue:{worker_index}] Task {task_id} crashed: {type(e).__name__}")
                if tasks.get_task(task_id):
                    await self._persist_failure(tasks, task_id, e)
            finally:
                if owns_execution:
                    self._runtime_state.unmark_running(task_id)
                if self._execution_specs.get(task_id) is execution:
                    self._execution_specs.pop(task_id, None)
                self._queue.task_done()
                # Idle workers must not retain the previous runner closure or input document.
                task = execution = None
