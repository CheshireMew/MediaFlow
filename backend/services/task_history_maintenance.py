"""History retention is retryable maintenance after the task commit boundary."""
import asyncio

from loguru import logger


class TaskHistoryMaintenance:
    def __init__(self, repository, on_pruned):
        self._repository = repository
        self._on_pruned = on_pruned
        self._lock = asyncio.Lock()
        self._requested = 0
        self._completed = 0
        self._pending_pruned = {}
        self._retry = None
        self._closing = False

    async def request(self):
        if self._closing:
            return
        self._requested += 1
        if not await self._attempt() and (self._retry is None or self._retry.done()):
            self._retry = asyncio.create_task(self._retry_pending())

    async def _attempt(self):
        async with self._lock:
            generation = self._requested
            if generation <= self._completed:
                return True
            try:
                self._pending_pruned.update(await self._repository.trim_history())
                await self._on_pruned(self._pending_pruned)
            except Exception as error:
                logger.warning("Task history maintenance will retry: {}", error)
                return False
            self._pending_pruned.clear()
            self._completed = generation
            return True

    async def _retry_pending(self):
        delay = 0.2
        while not self._closing and self._completed < self._requested:
            await asyncio.sleep(delay)
            await self._attempt()
            delay = min(delay * 2, 5.0)

    async def close(self):
        self._closing = True
        if self._retry is not None:
            self._retry.cancel()
            await asyncio.gather(self._retry, return_exceptions=True)
            self._retry = None
        # A failed retention pass leaves durable task records intact. Retention
        # retries at the next startup; it cannot invalidate a completed task.
        await self._attempt()
