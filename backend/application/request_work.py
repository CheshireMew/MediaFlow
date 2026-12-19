import asyncio

from backend.models.application_errors import RequestDisconnectedError


async def await_connected(is_disconnected, operation):
    """Cancel on disconnect, but wait for the application's owned work to drain."""
    task = asyncio.create_task(operation)
    client_disconnected = False

    async def watch():
        nonlocal client_disconnected
        while not task.done():
            if await is_disconnected() and not task.done():
                client_disconnected = True
                task.cancel()
                return
            await asyncio.sleep(0.1)

    watcher = asyncio.create_task(watch())
    try:
        return await task
    except asyncio.CancelledError:
        # A disconnected HTTP caller is expected. Preserve cancellation from the
        # server or task owner, and let owned work finish draining in either case.
        if client_disconnected and not asyncio.current_task().cancelling():
            raise RequestDisconnectedError(
                "Client closed the request.", code="request_disconnected",
            ) from None
        raise
    finally:
        watcher.cancel()
        if not task.done():
            task.cancel()
        await asyncio.gather(task, watcher, return_exceptions=True)
