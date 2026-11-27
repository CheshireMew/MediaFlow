import asyncio
from collections.abc import Callable, Mapping
from functools import partial

from loguru import logger

from backend.core.database import init_db
from backend.core.shutdown import finish_shutdown
from backend.models.application_errors import DependencyUnavailableError
from backend.models.task_model import Task
from backend.models.task_snapshot import TaskSnapshot
from backend.services.task_event_publisher import TaskEventPublisher
from backend.services.task_repository import TaskRepository


class TaskLifecycleCoordinator:
    """Owns task-system startup readiness and persisted runtime hydration."""

    def __init__(
        self,
        *,
        repository: TaskRepository,
        event_publisher: TaskEventPublisher,
        get_tasks: Callable[[], Mapping[str, TaskSnapshot]],
        merge_tasks: Callable[[dict[str, Task]], None],
        get_snapshot: Callable[[], list],
        start_workers: Callable[[], None],
        after_load=None,
    ) -> None:
        self._repository = repository
        self._event_publisher = event_publisher
        self._get_tasks = get_tasks
        self._merge_tasks = merge_tasks
        self._get_snapshot = get_snapshot
        self._start_workers = start_workers
        self._after_load = after_load
        self._startup_load_task: asyncio.Task | None = None
        self._tasks_loaded = asyncio.Event()
        self._hydration_started = False
        self._startup_lock = asyncio.Lock()
        self.load_error: str | None = None
        self._load_finished = asyncio.Event()

    async def init(self) -> None:
        async with self._startup_lock:
            if self._hydration_started and self._tasks_loaded.is_set():
                return
            await init_db()
            self._start_workers()
            self._hydration_started = True
            await self.load_runtime_tasks()

    async def warm_start(self) -> None:
        async with self._startup_lock:
            if self._hydration_started:
                return
            await init_db()
            self._start_workers()
            self._hydration_started = True
            self._tasks_loaded.clear()
            self._startup_load_task = asyncio.create_task(
                self._load_runtime_tasks_background()
            )

    async def ensure_started(self) -> None:
        if not self._hydration_started:
            await self.warm_start()

    async def load_runtime_tasks(self) -> None:
        self._load_finished.clear()
        try:
            persisted_tasks = await self._repository.load_runtime_tasks()
            self._merge_tasks(persisted_tasks)
            logger.info("Loaded {} runtime tasks from SQLite.", len(persisted_tasks))
            self.load_error = None
            self._tasks_loaded.set()
        except Exception as exc:
            self.load_error = str(exc)
            self._tasks_loaded.clear()
            logger.error("Failed to load runtime tasks from DB: {}", exc)
            raise DependencyUnavailableError(
                "Task recovery failed; retry after storage becomes available",
                code="task_recovery_unavailable", details={"reason": str(exc)},
            ) from exc
        finally:
            self._load_finished.set()
        await self._event_publisher.publish_snapshot(self._get_snapshot())
        if self._after_load is not None:
            await self._after_load()

    async def _load_runtime_tasks_background(self) -> None:
        delay = 0.2
        while not self._tasks_loaded.is_set():
            try:
                async with self._startup_lock:
                    if self._tasks_loaded.is_set():
                        return
                    await self.load_runtime_tasks()
                logger.info("Background runtime task hydration completed.")
                return
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                logger.error("Background task hydration will retry: {}", exc)
                await asyncio.sleep(delay)
                delay = min(delay * 2, 5.0)
            finally:
                self._load_finished.set()

    async def wait_until_loaded(self) -> None:
        await self.ensure_started()
        if not self._tasks_loaded.is_set():
            await self._load_finished.wait()
            if self.load_error:
                await self.init()
        if not self._tasks_loaded.is_set():
            raise DependencyUnavailableError("Task recovery is incomplete", code="task_recovery_unavailable")

    async def stop(self) -> None:
        if self._startup_load_task:
            self._startup_load_task.cancel()
            await asyncio.gather(self._startup_load_task, return_exceptions=True)
            self._startup_load_task = None
        self._tasks_loaded.clear()
        self._hydration_started = False

    async def shutdown(self, control_service, queue_runner, progress, state) -> None:
        await self.stop()
        for task in list(self._get_tasks().values()):
            if task.status in {"running", "pending"}:
                control_service.set_stop_request(task.id, "pause")

        async def pause_remaining():
            await finish_shutdown([
                (task.id, partial(control_service.mark_controlled_stop, task.id, "pause"))
                for task in list(self._get_tasks().values()) if task.status in {"running", "pending"}
            ])

        await finish_shutdown([
            ("queue workers", queue_runner.shutdown),
            ("pause remaining tasks", pause_remaining),
            ("progress", progress.stop_accepting_and_flush_pending),
            ("task checkpoints", state.checkpoint_dirty),
            ("history maintenance", state.close_maintenance),
            ("task events", self._event_publisher.shutdown),
            ("queue state", queue_runner.clear),
            ("progress state", progress.reset_after_shutdown),
        ])
