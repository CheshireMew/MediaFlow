from loguru import logger

from backend.models.application_errors import TaskDeletionBlockedError


class TaskCommandCoordinator:
    """Owns bulk control and deletion commands after TaskManager's mutation boundary."""

    def __init__(self, *, state, queue_runner, controls) -> None:
        self._state = state
        self._queue_runner = queue_runner
        self._controls = controls

    async def delete_task(self, task_id: str) -> bool:
        task = await self._state.get_task_record(task_id)
        if task and task.status in {"pending", "running", "paused"}:
            await self._controls.cancel_task(task_id)
            remaining = await self._queue_runner.wait_until_stopped(
                {task_id},
                timeout_seconds=10.0,
            )
            if remaining:
                raise TaskDeletionBlockedError(remaining)

        if not await self._state.delete_task(task_id):
            return False
        self._queue_runner.discard_task(task_id)
        self._controls.clear_stop_request(task_id)
        logger.info("Task {} deleted", task_id)
        return True

    async def delete_all_tasks(self) -> int:
        tasks = self._state.tasks
        task_ids = set(tasks)
        for task in list(tasks.values()):
            if task.status in {"pending", "running", "paused"}:
                await self._controls.cancel_task(task.id)
        remaining = await self._queue_runner.wait_until_stopped(
            task_ids,
            timeout_seconds=10.0,
        )
        if remaining:
            raise TaskDeletionBlockedError(remaining)

        count = await self._state.delete_all_tasks()
        self._queue_runner.clear()
        logger.info("Deleted all {} tasks", count)
        return count

    async def pause_all_tasks(self) -> int:
        count = 0
        priority = {"pending": 0, "paused": 1, "running": 2}
        for task in sorted(
            self._state.tasks.values(),
            key=lambda task: priority.get(task.status, 99),
        ):
            if task.status in {"pending", "running"} and await self._controls.pause_task(task.id):
                count += 1
        return count

    async def cancel_all_tasks(self) -> int:
        cancelled_count = 0
        priority = {"pending": 0, "paused": 1, "running": 2}
        for task in sorted(
            self._state.tasks.values(),
            key=lambda task: priority.get(task.status, 99),
        ):
            if (
                task.status in {"pending", "running", "paused"}
                and await self._controls.cancel_task(task.id)
            ):
                cancelled_count += 1
        return cancelled_count
