"""Coalesce progress writes, preserving dirty revisions until a successful flush."""
import time

from loguru import logger

from backend.core.shutdown import ShutdownError
from backend.models.task_message import validate_task_message


class TaskProgressCheckpoints:
    def __init__(self, repository):
        self._repository = repository
        self._last_progress_persisted_at: dict[str, float] = {}
        self._dirty_progress_task_ids: set[str] = set()

    async def update(self, task, publish, **kwargs):
        task_id = task.id
        message_code, message_params = validate_task_message(
            kwargs["message_code"],
            kwargs["message_params"],
        )
        task.progress = max(
            float(task.progress or 0.0),
            max(0.0, min(99.0, float(kwargs["progress"]))),
        )
        task.message_code = message_code
        task.message_params = message_params
        task.revision = int(task.revision or 0) + 1
        self._dirty_progress_task_ids.add(task_id)
        await publish(task)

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

    async def checkpoint_dirty(self, get_lock, get_task) -> None:
        failures = []
        for task_id in list(self._dirty_progress_task_ids):
            async with get_lock(task_id):
                task = get_task(task_id)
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
