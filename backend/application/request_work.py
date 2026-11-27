import asyncio


async def await_connected(is_disconnected, operation):
    """Cancel on disconnect, but wait for the application's owned work to drain."""
    task = asyncio.create_task(operation)

    async def watch():
        while not task.done():
            if await is_disconnected():
                task.cancel()
                return
            await asyncio.sleep(0.1)

    watcher = asyncio.create_task(watch())
    try:
        return await task
    finally:
        watcher.cancel()
        if not task.done():
            task.cancel()
        await asyncio.gather(task, watcher, return_exceptions=True)
