"""Bounded blocking work owned through cancellation and application shutdown."""
import asyncio
import contextvars
import threading
from functools import partial

from backend.core.task_control import TaskCancelRequested

_active_control = contextvars.ContextVar("owned_work_control", default=None)


def check_work_control() -> None:
    control = _active_control.get()
    if control:
        cancelled, checkpoint = control
        if checkpoint:
            checkpoint()
        if cancelled.is_set():
            raise TaskCancelRequested("Operation cancelled")


class OwnedWorkRegistry:
    def __init__(self, max_concurrent: int = 2, *, interactive_concurrent: int = 2):
        # Preview/metadata admission remains available while long task workers
        # are occupied. All lanes still belong to the same shutdown owner.
        self._slots = {
            "background": asyncio.Semaphore(max(1, max_concurrent)),
            "interactive": asyncio.Semaphore(max(1, interactive_concurrent)),
            "tools": asyncio.Semaphore(1),
        }
        self._active: dict[asyncio.Task, threading.Event] = {}
        self._closing = False

    async def run(self, worker, *args, checkpoint=None, lane="background", **kwargs):
        if self._closing:
            raise RuntimeError("Application work is shutting down")
        async with self._slots[lane]:
            if self._closing:
                raise RuntimeError("Application work is shutting down")
            cancelled = threading.Event()

            def execute():
                token = _active_control.set((cancelled, checkpoint))
                try:
                    check_work_control()
                    result = worker(*args, **kwargs)
                    check_work_control()
                    return result
                finally:
                    _active_control.reset(token)

            future = asyncio.create_task(asyncio.to_thread(execute))
            self._active[future] = cancelled
            try:
                return await asyncio.shield(future)
            except asyncio.CancelledError:
                cancelled.set()
                # Repeated cancellation must not abandon the physical owner.
                while not future.done():
                    try:
                        await asyncio.shield(future)
                    except asyncio.CancelledError:
                        continue
                    except BaseException:
                        break
                if future.done() and not future.cancelled():
                    future.exception()
                raise
            finally:
                self._active.pop(future, None)

    async def close(self):
        self._closing = True
        for cancelled in self._active.values():
            cancelled.set()
        if self._active:
            await asyncio.gather(*tuple(self._active), return_exceptions=True)


async def run_owned(worker, *args, registry=None, lane="background", **kwargs):
    owner = registry if isinstance(registry, OwnedWorkRegistry) else OwnedWorkRegistry()
    return await owner.run(partial(worker, *args, **kwargs), lane=lane)
