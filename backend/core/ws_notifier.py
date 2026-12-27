"""
WebSocket connection management and broadcast.

Separated from TaskManager (Issue #4) to follow Single Responsibility:
  - TaskManager: task CRUD + DB persistence
  - WebSocketNotifier: connection lifecycle + push notifications
"""

import asyncio
from collections.abc import Callable
from uuid import uuid4

from fastapi import WebSocket, WebSocketDisconnect
from loguru import logger

from backend.models.task_contracts import TaskSummaryView
from backend.services.task_event_publisher import task_event_payload

WEBSOCKET_SEND_TIMEOUT_SECONDS = 2.0


class WebSocketNotifier:
    """Manages WebSocket connections and broadcasts task updates."""

    def __init__(self):
        self.active_connections: list[WebSocket] = []
        self._send_lock = asyncio.Lock()
        self._stream_id = uuid4().hex
        self._sequence = 0

    @property
    def stream_id(self) -> str:
        return self._stream_id

    def _envelope(self, message: dict) -> dict:
        self._sequence += 1
        return {
            **message,
            "stream_id": self._stream_id,
            "sequence": self._sequence,
        }

    async def connect(self, websocket: WebSocket):
        await websocket.accept()
        self.active_connections.append(websocket)
        logger.info(f"WebSocket connected. Total: {len(self.active_connections)}")

    def disconnect(self, websocket: WebSocket):
        if websocket in self.active_connections:
            self.active_connections.remove(websocket)
            logger.info(f"WebSocket disconnected. Total: {len(self.active_connections)}")

    async def close_connection(self, websocket: WebSocket):
        self.disconnect(websocket)
        try:
            await asyncio.wait_for(websocket.close(code=1011), timeout=WEBSOCKET_SEND_TIMEOUT_SECONDS)
        except Exception:
            # A transport may already be closed. Removing it from broadcasts
            # and attempting a close frame are both required on send failure.
            pass

    async def broadcast(self, message: dict):
        """Broadcast message to all connected clients."""
        async with self._send_lock:
            envelope = self._envelope(message)
            connections = list(self.active_connections)

            async def send(connection: WebSocket) -> WebSocket | None:
                try:
                    await asyncio.wait_for(
                        connection.send_json(envelope),
                        timeout=WEBSOCKET_SEND_TIMEOUT_SECONDS,
                    )
                    return None
                except WebSocketDisconnect:
                    return connection
                except Exception as e:  # noqa: BLE001 - isolate failed socket clients
                    logger.warning(f"Failed to send to client: {e}")
                    return connection

            if connections:
                disconnected = await asyncio.gather(
                    *(send(connection) for connection in connections)
                )
                await asyncio.gather(*(self.close_connection(connection)
                                       for connection in disconnected if connection is not None))

    async def send_snapshot(
        self,
        websocket: WebSocket,
        snapshot_factory: Callable[[], list[TaskSummaryView]],
    ):
        """Send all current tasks to a specific client (initial sync)."""
        # The endpoint owns disconnect handling and error reporting. A client
        # closing during initial sync must not be reported as a server failure.
        async with self._send_lock:
            tasks_data = snapshot_factory()
            await asyncio.wait_for(
                websocket.send_json(
                    self._envelope(
                        {
                            "type": "snapshot",
                            "tasks": [task_event_payload(task) for task in tasks_data],
                        }
                    )
                ),
                timeout=WEBSOCKET_SEND_TIMEOUT_SECONDS,
            )
