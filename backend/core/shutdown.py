"""Attempt every owned shutdown step and report all failures afterwards."""
import asyncio
import inspect

from loguru import logger


class ShutdownError(RuntimeError):
    def __init__(self, failures):
        self.failures = tuple(failures)
        super().__init__("Shutdown failed: " + "; ".join(f"{name}: {error}" for name, error in failures))


async def finish_shutdown(steps):
    failures = []
    for name, close in steps:
        try:
            result = close()
            if inspect.isawaitable(result):
                future = asyncio.ensure_future(result)
                while True:
                    try:
                        await asyncio.shield(future)
                        break
                    except asyncio.CancelledError as error:
                        if future.done():
                            raise
                        failures.append((f"{name} interrupted", error))
        except BaseException as error:
            failures.append((name, error))
            logger.error("Shutdown step {} failed: {}", name, error)
    if failures:
        raise ShutdownError(failures) from failures[0][1]
