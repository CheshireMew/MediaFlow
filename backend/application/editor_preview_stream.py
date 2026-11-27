"""A bounded progress stream whose lifetime owns the physical preview worker."""
import asyncio

import anyio

from backend.models.editor_contracts import EditorPreviewEvent, EditorPreviewProgress


async def stream_preview_events(resolve_preview, request):
    loop = asyncio.get_running_loop()
    queue = asyncio.Queue(maxsize=1)
    closed = False
    finished = False

    def report(phase, percent):
        def publish():
            if closed or finished:
                return
            if queue.full():
                queue.get_nowait()
            queue.put_nowait(EditorPreviewEvent(event="progress", progress=EditorPreviewProgress(
                phase=phase, progress=percent)))
        loop.call_soon_threadsafe(publish)

    async def produce():
        nonlocal finished
        try:
            result = await resolve_preview(request, progress_callback=report)
            event = EditorPreviewEvent(event="result", result=result)
        except asyncio.CancelledError:
            raise
        except Exception as error:
            event = EditorPreviewEvent(event="error", message=str(error))
        finished = True
        await queue.put(event)

    producer = asyncio.create_task(produce())
    try:
        yield EditorPreviewEvent(event="progress", progress=EditorPreviewProgress(phase="probing"))
        while True:
            event = await queue.get()
            yield event
            if event.event != "progress":
                break
    finally:
        closed = True
        producer.cancel()
        # Starlette cancels the response scope on disconnect. Keep that scope
        # from interrupting the owned worker's cancellation/drain boundary.
        with anyio.CancelScope(shield=True):
            await asyncio.gather(producer, return_exceptions=True)
