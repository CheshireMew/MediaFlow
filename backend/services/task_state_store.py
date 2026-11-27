"""Single owner of task records, revisions, locks, projections and persistence."""
import asyncio
import time
from collections.abc import Awaitable, Callable, Mapping

from loguru import logger

from backend.contracts import require_task_status_transition
from backend.core.shutdown import ShutdownError
from backend.models.task_contracts import TaskSummaryView, TaskView
from backend.models.task_message import TaskMessageParams, validate_task_message
from backend.models.task_model import Task
from backend.models.task_snapshot import TaskSnapshot, TaskSnapshotMapping
from backend.services.task_history_maintenance import TaskHistoryMaintenance


class TaskStateStore:
    def __init__(self, *, repository, event_publisher, queue_view, runtime_state):
        self._tasks: dict[str, Task] = {}
        self._read_snapshots: dict[str, tuple[Task, int, TaskSnapshot]] = {}
        self._repository = repository
        self._event_publisher = event_publisher
        self._queue_view = queue_view
        self._runtime_state = runtime_state
        self._task_update_locks: dict[str, asyncio.Lock] = {}
        self._history = TaskHistoryMaintenance(repository, self._evict_history)
        self._last_progress_persisted_at: dict[str, float] = {}
        self._dirty_progress_task_ids: set[str] = set()
        self.drain_progress: Callable[[str | None], Awaitable[None]] = self._no_pending_progress

    @property
    def tasks(self) -> Mapping[str, TaskSnapshot]:
        return TaskSnapshotMapping(self._tasks, self.get_task)

    def replace_tasks(self, records: Mapping[str, Task]) -> None:
        self._tasks = {key: Task(**record.model_dump()) for key, record in records.items()}
        self._read_snapshots.clear()

    def get_active_tasks(self, task_type: str | None = None) -> list[TaskSnapshot]:
        # Select on owned metadata before materializing detached large payloads.
        return [self.get_task(task.id) for task in self._tasks.values()
                if task.status in {"pending", "running", "paused"}
                and (task_type is None or task.type == task_type)]

    def evict_task(self, task_id: str) -> None:
        self._tasks.pop(task_id, None)
        self._read_snapshots.pop(task_id, None)

    @staticmethod
    async def _no_pending_progress(task_id=None):
        return None

    def get_lock(self, task_id: str) -> asyncio.Lock:
        return self._task_update_locks.setdefault(task_id, asyncio.Lock())

    def discard_lock(self, task_id: str) -> None:
        lock = self._task_update_locks.get(task_id)
        if lock is not None and not lock.locked():
            self._task_update_locks.pop(task_id, None)

    def clear_locks(self) -> None:
        self._task_update_locks.clear()

    def merge_tasks(self, persisted_tasks: dict[str, Task]) -> None:
        self._tasks = {**{key: task.model_copy(deep=True) for key, task in persisted_tasks.items()}, **self._tasks}

    def get_task(self, task_id: str) -> TaskSnapshot | None:
        task = self._tasks.get(task_id)
        if task is None:
            return None
        cached = self._read_snapshots.get(task_id)
        if cached is None or cached[0] is not task or cached[1] != task.revision:
            cached = (task, task.revision, TaskSnapshot.from_task(task))
            self._read_snapshots[task_id] = cached
        return cached[2]

    async def get_task_record(self, task_id: str) -> TaskSnapshot | None:
        cached = self.get_task(task_id)
        if cached is not None:
            return cached
        task = await self._repository.get_task(task_id)
        return TaskSnapshot.from_task(task) if task is not None else None

    async def publish_queue_positions(self) -> None:
        await self._event_publisher.publish_queue_positions(list(self._runtime_state.queued_order))

    async def delete_task(self, task_id: str) -> bool:
        await self.drain_progress(task_id)
        async with self.get_lock(task_id):
            persisted_revision = await self._repository.delete_task(task_id)
            if persisted_revision is None:
                return False
            task = self._tasks.get(task_id)
            delete_revision = max(persisted_revision, int(task.revision if task else 0) + 1)
            self.evict_task(task_id)
            self.discard_progress(task_id)
            await self._event_publisher.publish_delete(task_id, delete_revision)
        self.discard_lock(task_id)
        return True

    async def delete_all_tasks(self) -> int:
        revisions = await self._repository.delete_all_tasks()
        self._tasks.clear()
        self._read_snapshots.clear()
        self.clear_task_tracking()
        self.clear_locks()
        for task_id, revision in revisions.items():
            await self._event_publisher.publish_delete(task_id, revision)
        return len(revisions)

    async def get_history_snapshot(self) -> list[TaskSummaryView]:
        persisted_tasks = await self._repository.load_history_summaries()
        summaries = [
            self._queue_view.serialize_summary(
                task,
                running_ids=self._runtime_state.running_ids,
                queued_ids=self._runtime_state.queued_ids,
                queued_order=self._runtime_state.queued_order,
            )
            for task in persisted_tasks
        ]
        summaries_by_id = {summary.id: summary for summary in summaries}
        for task in self._tasks.values():
            summaries_by_id[task.id] = self.serialize_summary(task)
        return sorted(
            summaries_by_id.values(),
            key=lambda task: (task.created_at, task.id),
            reverse=True,
        )

    def serialize_summary(self, task: Task | TaskSnapshot) -> TaskSummaryView:
        return self._queue_view.serialize_summary(
            task,
            running_ids=self._runtime_state.running_ids,
            queued_ids=self._runtime_state.queued_ids,
            queued_order=self._runtime_state.queued_order,
        )

    def serialize_task(self, task: Task | TaskSnapshot) -> TaskView:
        return self._queue_view.serialize_task(
            task,
            running_ids=self._runtime_state.running_ids,
            queued_ids=self._runtime_state.queued_ids,
            queued_order=self._runtime_state.queued_order,
        )

    def get_tasks_snapshot(self) -> list[TaskSummaryView]:
        return [self.serialize_summary(task) for task in self._tasks.values()]

    async def create_task(
        self,
        task_type: str,
        initial_message_code: str = "queued",
        initial_message_params: TaskMessageParams | None = None,
        request_params: dict | None = None,
        task_name: str | None = None,
    ) -> str:
        new_task = await self._repository.create_task(
            task_type=task_type,
            initial_message_code=initial_message_code,
            initial_message_params=initial_message_params,
            request_params=request_params,
            task_name=task_name,
        )
        self._tasks[new_task.id] = new_task
        await self._event_publisher.publish_update(self.serialize_summary(new_task))
        return new_task.id

    async def begin_task_execution(self, task_id: str, execution, is_current: Callable[[object], bool]) -> bool:
        """Move one task from persisted pending/queued state to running atomically."""
        async with self.get_lock(task_id):
            if not is_current(execution):
                return False
            task = self._tasks.get(task_id)
            if task is None or task.status != "pending":
                return False

            require_task_status_transition(task.status, "running")
            updated_task = await self._repository.update_task(
                task_id,
                cached_task=task,
                status="running",
                cancelled=False,
                message_code="pipeline_starting",
                message_params={},
            )
            if updated_task is None:
                return False

            self._tasks[task_id] = updated_task
            self._runtime_state.unmark_queued(task_id)
            self._runtime_state.mark_running(task_id)
            self.mark_persisted(task_id)
            await self._event_publisher.publish_update(self.serialize_summary(updated_task))
            await self.publish_queue_positions()
            return True

    async def update_task(self, task_id: str, **kwargs):
        if kwargs.get("status") in {"completed", "failed", "cancelled", "paused"}:
            await self.drain_progress(task_id)
        async with self.get_lock(task_id):
            current_task = self._tasks.get(task_id)
            incoming_status = kwargs.get("status")
            if current_task is not None and incoming_status is not None:
                require_task_status_transition(current_task.status, str(incoming_status))
            updated_task = await self._repository.update_task(
                task_id,
                cached_task=self._tasks.get(task_id),
                **kwargs,
            )
            if updated_task:
                self._tasks[task_id] = updated_task
                self.mark_persisted(task_id)
                await self._event_publisher.publish_update(self.serialize_summary(updated_task))
        if updated_task and updated_task.persistence_scope == "history":
            await self._history.request()

    async def _evict_history(self, revisions):
        for task_id, revision in revisions.items():
            self.evict_task(task_id)
            self.discard_progress(task_id)
            await self._event_publisher.publish_delete(task_id, revision)
            self.discard_lock(task_id)

    async def maintain_history(self):
        await self._history.request()

    async def close_maintenance(self):
        await self._history.close()

    async def update_progress(self, task_id: str, **kwargs) -> None:
        expected_fields = {"progress", "message_code", "message_params"}
        if set(kwargs) != expected_fields:
            await self.update_task(task_id, **kwargs)
            return

        async with self.get_lock(task_id):
            tasks = self._tasks
            task = tasks.get(task_id)
            if task is None or task.status in {"completed", "failed", "cancelled", "paused"}:
                return
            message_code, message_params = validate_task_message(
                kwargs["message_code"],
                kwargs["message_params"],
            )
            task.progress = max(
                float(task.progress or 0.0),
                max(0.0, min(100.0, float(kwargs["progress"]))),
            )
            task.message_code = message_code
            task.message_params = message_params
            task.revision = int(task.revision or 0) + 1
            tasks[task_id] = task
            self._dirty_progress_task_ids.add(task_id)
            await self._event_publisher.publish_update(self.serialize_summary(task))

            now = time.monotonic()
            last_persisted = self._last_progress_persisted_at.get(task_id, 0.0)
            if now - last_persisted < 1.0:
                return
            try:
                await self._repository.persist_task_snapshot(task)
            except Exception as exc:  # noqa: BLE001 - UI progress survives checkpoint failure
                logger.warning("Failed to checkpoint task {} progress: {}", task_id, exc)
                return
            self._last_progress_persisted_at[task_id] = now
            self._dirty_progress_task_ids.discard(task_id)

    async def checkpoint_dirty(self) -> None:
        tasks = self._tasks
        failures = []
        for task_id in list(self._dirty_progress_task_ids):
            async with self.get_lock(task_id):
                task = tasks.get(task_id)
                if task is None:
                    self._dirty_progress_task_ids.discard(task_id)
                    continue
                try:
                    await self._repository.persist_task_snapshot(task)
                except Exception as exc:  # noqa: BLE001 - continue checkpointing other tasks
                    failures.append((task_id, exc))
                    logger.warning(
                        "Failed to checkpoint task {} during shutdown: {}",
                        task_id,
                        exc,
                    )
                    continue
                self._dirty_progress_task_ids.discard(task_id)
        if failures:
            raise ShutdownError(failures)

    def mark_persisted(self, task_id: str) -> None:
        self._dirty_progress_task_ids.discard(task_id)
        self._last_progress_persisted_at[task_id] = time.monotonic()

    def discard_progress(self, task_id: str) -> None:
        self._dirty_progress_task_ids.discard(task_id)
        self._last_progress_persisted_at.pop(task_id, None)

    def clear_task_tracking(self) -> None:
        self._dirty_progress_task_ids.clear()
        self._last_progress_persisted_at.clear()
