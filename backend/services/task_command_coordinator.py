from loguru import logger

from backend.models.application_errors import ConflictError, TaskDeletionBlockedError


class TaskCommandCoordinator:
    """Owns bulk control and deletion commands after TaskManager's mutation boundary."""

    def __init__(self, *, state, queue_runner, controls) -> None:
        self._state = state
        self._queue_runner = queue_runner
        self._controls = controls
        self._deleting: set[str] = set()

    def ensure_available(self, task_id: str) -> None:
        if task_id in self._deleting:
            raise ConflictError("Task is being removed", code="task_control_conflict")

    async def delete(self, selected, admission_lock, wait_ready):
        async with admission_lock:
            await wait_ready()
            task_ids = selected if selected is not None else await self._state.task_ids()
            for task_id in task_ids:
                self.ensure_available(task_id)
            self._deleting.update(task_ids)
        try:
            # Wait outside the admission lock. A concurrent submission cannot
            # enter this immutable deletion set, even if it finishes quickly.
            await self.stop_for_deletion(task_ids)
            await self.wait_for_deletion(task_ids)
            async with admission_lock:
                return await self.delete_stopped(task_ids, selected is None)
        finally:
            self._deleting.difference_update(task_ids)

    async def stop_for_deletion(self, task_ids: set[str]) -> None:
        for task_id in task_ids:
            task = self._state.get_task(task_id)
            if task and task.status in {"pending", "running", "paused"}:
                await self._controls.cancel_task(task_id)

    async def wait_for_deletion(self, task_ids: set[str]) -> None:
        remaining = await self._queue_runner.wait_until_stopped(task_ids, timeout_seconds=10.0)
        if remaining:
            raise TaskDeletionBlockedError(remaining)

    async def delete_stopped(self, task_ids: set[str], bulk: bool) -> dict[str, int] | bool:
        active = {key for key in task_ids
                  if self._queue_runner.is_running(key) or self._queue_runner.is_queued(key)}
        if active:
            raise TaskDeletionBlockedError(active)
        result = (await self._state.delete_all_tasks(task_ids) if bulk
                  else await self._state.delete_task(next(iter(task_ids))))
        for task_id in task_ids:
            self._queue_runner.discard_task(task_id)
            self._controls.clear_stop_request(task_id)
        logger.info("Finished deletion for {} tasks", len(task_ids))
        return result

    async def pause_all_tasks(self) -> int:
        return await self._stop_all({"pending", "running"}, self._controls.pause_task)

    async def cancel_all_tasks(self) -> int:
        return await self._stop_all({"pending", "running", "paused"}, self._controls.cancel_task)

    async def _stop_all(self, statuses, stop) -> int:
        count = 0
        priority = {"pending": 0, "paused": 1, "running": 2}
        for task in sorted(self._state.tasks.values(), key=lambda task: priority.get(task.status, 99)):
            if task.status in statuses and await stop(task.id):
                count += 1
        return count
