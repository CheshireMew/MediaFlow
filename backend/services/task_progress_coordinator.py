import asyncio
import concurrent.futures
import threading

from loguru import logger

from backend.services.task_state_store import TaskStateStore

class TaskProgressCoordinator:
    """Coalesces worker-thread progress; all record mutation belongs to TaskStateStore."""

    def __init__(self, state: TaskStateStore) -> None:
        self._state = state
        self._threadsafe_update_futures: set[concurrent.futures.Future] = set()
        self._threadsafe_update_task_ids: dict[concurrent.futures.Future, str] = {}
        self._progress_update_lock = threading.Lock()
        self._pending_progress_updates: dict[str, dict] = {}
        self._progress_flush_futures: dict[str, concurrent.futures.Future] = {}
        self._accept_threadsafe_updates = True

    def submit_threadsafe_update(
        self,
        loop: asyncio.AbstractEventLoop,
        task_id: str,
        **kwargs,
    ):
        if not self._accept_threadsafe_updates or loop.is_closed():
            return None
        with self._progress_update_lock:
            if not self._accept_threadsafe_updates or loop.is_closed():
                return None
            self._pending_progress_updates[task_id] = dict(kwargs)
            existing = self._progress_flush_futures.get(task_id)
            if existing is not None and not existing.done():
                return existing
            try:
                future = asyncio.run_coroutine_threadsafe(
                    self._flush_progress_updates(task_id),
                    loop,
                )
            except RuntimeError:
                self._pending_progress_updates.pop(task_id, None)
                return None
            self._progress_flush_futures[task_id] = future
            self._threadsafe_update_futures.add(future)
            self._threadsafe_update_task_ids[future] = task_id

        def _cleanup(done_future):
            with self._progress_update_lock:
                self._threadsafe_update_futures.discard(done_future)
                self._threadsafe_update_task_ids.pop(done_future, None)

        future.add_done_callback(_cleanup)
        return future

    async def _flush_progress_updates(self, task_id: str) -> None:
        while self._accept_threadsafe_updates:
            with self._progress_update_lock:
                payload = self._pending_progress_updates.pop(task_id, None)
                if payload is None:
                    self._progress_flush_futures.pop(task_id, None)
                    return
            await self._state.update_progress(task_id, **payload)
            await asyncio.sleep(0.1)

        with self._progress_update_lock:
            self._pending_progress_updates.pop(task_id, None)
            self._progress_flush_futures.pop(task_id, None)


    async def stop_accepting_and_flush_pending(self) -> None:
        with self._progress_update_lock:
            self._accept_threadsafe_updates = False
            pending_updates = list(self._pending_progress_updates.items())
            self._pending_progress_updates.clear()
        for task_id, payload in pending_updates:
            await self._state.update_progress(task_id, **payload)
        await self.drain_threadsafe_updates()


    async def drain_threadsafe_updates(self, task_id: str | None = None) -> None:
        with self._progress_update_lock:
            pending = [
                future
                for future in self._threadsafe_update_futures
                if task_id is None or self._threadsafe_update_task_ids.get(future) == task_id
            ]
        for future in pending:
            try:
                await asyncio.wrap_future(future)
            except Exception as exc:  # noqa: BLE001 - worker failures are handled by task state
                logger.debug("Progress flush ended with an ignored worker error: {}", exc)
                continue


    def reset_after_shutdown(self) -> None:
        with self._progress_update_lock:
            self._threadsafe_update_futures.clear()
            self._threadsafe_update_task_ids.clear()
            self._pending_progress_updates.clear()
            self._progress_flush_futures.clear()
            self._state.clear_task_tracking()
        self._accept_threadsafe_updates = True
