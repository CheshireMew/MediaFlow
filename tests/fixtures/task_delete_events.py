"""Produce real deletion envelopes for the renderer regression test (no disk DB)."""
import asyncio
import json

from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine
from sqlalchemy.orm import sessionmaker
from sqlmodel import SQLModel

import backend.core.database as database
from backend.core.ws_notifier import WebSocketNotifier
from backend.runtime.task_system import build_task_system
from backend.services.task_event_publisher import TaskEventPublisher
from backend.services.task_queue_view import TaskQueueView
from backend.services.task_repository import TaskRepository
from backend.services.task_runtime_state import TaskRuntimeState


async def produce_events():
    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    database.engine = engine
    database.async_session_maker = sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)
    async with engine.begin() as connection:
        await connection.run_sync(SQLModel.metadata.create_all)
    events = []

    class Socket:
        async def accept(self):
            pass

        async def send_json(self, message):
            events.append(message)

    notifier = WebSocketNotifier()
    await notifier.connect(Socket())
    publisher = TaskEventPublisher(notifier)
    manager = build_task_system(repository=TaskRepository(), event_publisher=publisher,
                                queue_view=TaskQueueView(), runtime_state=TaskRuntimeState())
    await manager.init_async()
    task_id = await manager.create_task("pipeline")
    started = asyncio.Event()

    async def run():
        started.set()
        while not manager.has_stop_request(task_id):
            await asyncio.sleep(0)
        await manager.mark_controlled_stop(task_id, "cancel")

    try:
        await manager.enqueue_task(task_id, run)
        await asyncio.wait_for(started.wait(), 2)
        await manager.delete_task(task_id)
        await publisher.flush()
        return {"task_id": task_id, "events": events}
    finally:
        await manager.shutdown_async()
        await engine.dispose()


if __name__ == "__main__":
    print(json.dumps(asyncio.run(produce_events())))
