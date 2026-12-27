import asyncio
import queue
import threading
import time
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock

import pytest
from fastapi.testclient import TestClient

from backend.config import settings
from backend.core.container import Services
from backend.core.ws_notifier import WebSocketNotifier
from backend.models.media_contracts import MediaReference, TaskArtifact, TaskResult
from backend.models.task_contracts import TaskSummaryView
from backend.models.task_result_contracts import PipelineOutputs, TranscriptionOutput
from backend.services.task_event_publisher import TaskEventPublisher
from fastapi import FastAPI, WebSocketDisconnect
from backend.api.v1.ws import create_router


class SlowMockASR:
    def __init__(self, steps: int = 10, delay_s: float = 0.15):
        self.steps = steps
        self.delay_s = delay_s

    def transcribe(
        self,
        *,
        audio_path: str,
        model_name: str,
        device: str,
        engine: str,
        language: str | None,
        vad_filter: bool,
        task_id: str | None,
        initial_prompt: str | None,
        progress_callback,
    ) -> TaskResult:
        output_path = str(Path(audio_path).with_suffix(".srt"))

        for step in range(self.steps):
            time.sleep(self.delay_s)
            if progress_callback:
                percent = (step + 1) * (80 / self.steps)
                progress_callback(
                    percent,
                    "transcription_progress",
                    {"percent": round(percent, 1)},
                )

        Path(output_path).write_text("1\n00:00:00,000 --> 00:00:01,000\nok\n", encoding="utf-8")
        return TaskResult(
            success=True,
            artifacts=[
                TaskArtifact(
                    kind="subtitle",
                    role="output",
                    ref=MediaReference(
                        path=output_path,
                        name=Path(output_path).name,
                        media_kind="subtitle",
                        role="output",
                    ),
                )
            ],
            outputs=PipelineOutputs(
                transcription=TranscriptionOutput(
                    task_id=task_id or "test-task",
                    language=language or "en",
                    duration=1,
                    segments=[],
                    text="ok",
                )
            ),
        )


def _create_audio_file(name: str) -> Path:
    workspace = settings.WORKSPACE_DIR
    workspace.mkdir(parents=True, exist_ok=True)
    audio_path = workspace / name
    audio_path.write_bytes(b"test-audio")
    return audio_path


def _media_ref(path: Path) -> dict:
    return {"path": str(path), "name": path.name, "type": "audio/mpeg", "media_kind": "audio"}


def _transcribe_pipeline_request(path: Path, pipeline_id: str) -> dict:
    return {
        "pipeline_id": pipeline_id,
        "steps": [
            {
                "step_name": "transcribe",
                "params": {
                    "audio_ref": _media_ref(path),
                    "model": "base",
                    "device": "cpu",
                },
            }
        ],
    }


def _receive_until(websocket, predicate, limit: int = 30):
    last_message = None
    for _ in range(limit):
        result_queue: queue.Queue = queue.Queue(maxsize=1)

        def _recv(target_queue=result_queue):
            try:
                target_queue.put(("message", websocket.receive_json()))
            except Exception as exc:  # noqa: BLE001  # pragma: no cover
                target_queue.put(("error", exc))

        receiver = threading.Thread(target=_recv, daemon=True)
        receiver.start()
        receiver.join(timeout=5)
        if receiver.is_alive():
            raise AssertionError(
                f"Timed out waiting for websocket payload. Last message: {last_message}"
            )

        kind, value = result_queue.get_nowait()
        if kind == "error":
            raise value
        last_message = value
        if predicate(last_message):
            return last_message
    raise AssertionError(f"Did not receive expected websocket payload. Last message: {last_message}")


def _has_queue_position(message: dict, task_id: str, position: int) -> bool:
    if message.get("type") == "queue_positions":
        return message.get("positions", {}).get(task_id) == position
    return (
        message.get("type") == "update"
        and message.get("task", {}).get("id") == task_id
        and message.get("task", {}).get("queue_state") == "queued"
        and message.get("task", {}).get("queue_position") == position
    )


def _wait_for_terminal_tasks(client, task_ids: list[str], timeout_s: float = 10.0):
    terminal_states = {"completed", "failed", "cancelled", "paused"}
    deadline = time.time() + timeout_s

    while time.time() < deadline:
        remaining = []
        for task_id in task_ids:
            response = client.get(f"/api/v1/tasks/{task_id}")
            if response.status_code == 404:
                continue
            if response.json()["status"] not in terminal_states:
                remaining.append(task_id)
        if not remaining:
            return
        time.sleep(0.1)

    raise AssertionError(f"Tasks did not reach terminal state before timeout: {remaining}")


def _wait_for_queue_idle(client, timeout_s: float = 3.0):
    deadline = time.time() + timeout_s
    last_payload = None
    while time.time() < deadline:
        response = client.get("/api/v1/tasks/queue/summary")
        assert response.status_code == 200
        last_payload = response.json()
        if last_payload["running"] == 0 and last_payload["queued"] == 0:
            time.sleep(0.1)
            return
        time.sleep(0.1)
    raise AssertionError(f"Queue did not become idle. Last payload: {last_payload}")

def test_websocket_connection(isolated_api_client: TestClient):
    with isolated_api_client.websocket_connect("/api/v1/ws/tasks") as websocket:
        # 1. Connection established
        notifier = isolated_api_client.app.state.service_container.get(Services.WS_NOTIFIER)
        assert len(notifier.active_connections) == 1
        snapshot = websocket.receive_json()
        assert snapshot["stream_id"] == isolated_api_client.get("/api/v1/tasks/").headers["X-Task-Stream"]
        
        # 2. Simulate task update broadcast
        # Since 'broadcast_task_update' is async, we need to run it. 
        # But in a synchronous test environment, we might not see the message immediately 
        # unless we trigger it via an API or run the loop.
        # However, TestClient websockets run in a separate thread/loop usually.
        
        # Let's try sending a message from client
        websocket.send_json({"action": "ping"})
        
        # 3. Disconnect
        websocket.close()

    notifier = isolated_api_client.app.state.service_container.get(Services.WS_NOTIFIER)
    for _ in range(10):
        if len(notifier.active_connections) == 0:
            break
        time.sleep(0.01)
    assert len(notifier.active_connections) == 0


@pytest.mark.parametrize("send_error", [WebSocketDisconnect(), RuntimeError("snapshot failed")])
def test_initial_socket_disconnect_is_quiet_and_real_snapshot_failure_is_logged_once(monkeypatch, send_error):
    socket_log = MagicMock()
    notifier_log = MagicMock()
    monkeypatch.setattr("loguru.logger", socket_log)
    monkeypatch.setattr("backend.core.ws_notifier.logger", notifier_log)
    notifier = WebSocketNotifier()
    original_connect = notifier.connect

    async def connect(websocket):
        await original_connect(websocket)
        websocket.send_json = AsyncMock(side_effect=send_error)

    monkeypatch.setattr(notifier, "connect", connect)
    disconnected = threading.Event()
    original_disconnect = notifier.disconnect

    def disconnect(websocket):
        original_disconnect(websocket)
        disconnected.set()

    monkeypatch.setattr(notifier, "disconnect", disconnect)
    task_manager = MagicMock()
    task_manager.ensure_started_async = AsyncMock()
    task_manager.get_tasks_snapshot.return_value = []
    app = FastAPI()
    app.include_router(create_router(notifier=notifier, task_manager=task_manager))
    with TestClient(app) as client:
        with client.websocket_connect("/ws/tasks") as websocket:
            assert disconnected.wait(2)
            websocket.close()
    assert notifier.active_connections == []
    notifier_log.error.assert_not_called()
    if isinstance(send_error, WebSocketDisconnect):
        socket_log.error.assert_not_called()
    else:
        socket_log.error.assert_called_once()
        assert "snapshot failed" in socket_log.error.call_args.args[0]


@pytest.mark.asyncio
async def test_broadcast_removes_closed_client_without_error_or_warning(monkeypatch):
    sink = MagicMock()
    monkeypatch.setattr("backend.core.ws_notifier.logger", sink)
    websocket = MagicMock()
    websocket.accept = AsyncMock()
    websocket.send_json = AsyncMock(side_effect=WebSocketDisconnect())
    notifier = WebSocketNotifier()
    await notifier.connect(websocket)
    await notifier.broadcast({"type": "queue_positions", "positions": {}})
    assert notifier.active_connections == []
    sink.warning.assert_not_called()
    sink.error.assert_not_called()

@pytest.mark.asyncio
async def test_task_update_broadcast():
    class MockWS:
        def __init__(self):
            self.sent_messages = []
            
        async def accept(self):
            pass

        async def send_json(self, data):
            self.sent_messages.append(data)
            
    mock_ws = MockWS()
    notifier = WebSocketNotifier()
    publisher = TaskEventPublisher(notifier)
    publisher.start()
    await notifier.connect(mock_ws)

    task_id = "task-broadcast"
    await publisher.publish_update(TaskSummaryView(
        id=task_id,
        type="pipeline",
        status="running",
        task_source="backend",
        task_contract_version=10,
        persistence_scope="runtime",
        lifecycle="resumable",
        progress=10,
        revision=2,
        message_code="running",
        message_params={},
        primary_operation="transcribe",
        created_at=1,
        queue_state="running",
    ))
    await publisher.flush()

    msg = mock_ws.sent_messages[-1]
    assert msg["type"] == "update"
    assert msg["task"]["id"] == task_id
    assert msg["task"]["status"] == "running"
    assert "request_params" not in msg["task"]
    assert "result" not in msg["task"]

    notifier.disconnect(mock_ws)
    await publisher.shutdown()


@pytest.mark.asyncio
async def test_task_event_publication_does_not_wait_for_slow_websocket_clients():
    broadcast_started = asyncio.Event()
    release_broadcast = asyncio.Event()

    class SlowNotifier:
        async def broadcast(self, _message):
            broadcast_started.set()
            await release_broadcast.wait()

    publisher = TaskEventPublisher(SlowNotifier())
    publisher.start()
    task = TaskSummaryView(
        id="slow-client-task",
        type="pipeline",
        status="running",
        task_source="backend",
        task_contract_version=10,
        persistence_scope="runtime",
        lifecycle="resumable",
        progress=10,
        revision=2,
        message_code="running",
        message_params={},
        primary_operation="transcribe",
        created_at=1,
        queue_state="running",
    )

    await publisher.publish_update(task)
    await asyncio.wait_for(broadcast_started.wait(), timeout=1.0)
    await asyncio.wait_for(
        publisher.publish_update(task.model_copy(update={"revision": 3})),
        timeout=0.1,
    )

    release_broadcast.set()
    await publisher.shutdown()


def test_websocket_pushes_queue_position_and_pause_resume_updates(
    isolated_api_client,
    monkeypatch,
):
    audio_path = _create_audio_file("ws_queue_pause_audio.mp3")

    client = isolated_api_client
    assert client.get("/api/v1/tasks/queue/summary").status_code == 200
    slow_asr = SlowMockASR(steps=10, delay_s=0.15)
    monkeypatch.setattr(isolated_api_client.app.state.service_container.get(Services.ASR), "transcribe", slow_asr.transcribe)
    created_task_ids = []

    with client.websocket_connect("/api/v1/ws/tasks") as websocket:
            snapshot = websocket.receive_json()
            assert snapshot["type"] == "snapshot"

            for index in range(3):
                response = client.post(
                    "/api/v1/pipeline/run",
                    json=_transcribe_pipeline_request(audio_path, f"ws_pause_{index}"),
                )
                assert response.status_code == 200
                created_task_ids.append(response.json()["task_id"])

            queued_message = _receive_until(
                websocket,
                lambda message: _has_queue_position(message, created_task_ids[2], 1),
                limit=40,
            )
            assert queued_message["type"] in {"update", "queue_positions"}
            queued_task_id = created_task_ids[2]
            assert queued_task_id == created_task_ids[2]

            pause_target_id = created_task_ids[0]
            deadline = time.time() + 3.0
            while time.time() < deadline:
                task_response = client.get(f"/api/v1/tasks/{pause_target_id}")
                assert task_response.status_code == 200
                task_payload = task_response.json()
                if task_payload["queue_state"] == "running":
                    break
                time.sleep(0.05)
            else:
                raise AssertionError(f"Task {pause_target_id} did not enter running state in time")
            assert pause_target_id != queued_task_id

            websocket.send_json({"action": "pause", "task_id": pause_target_id})

            paused_message = _receive_until(
                websocket,
                lambda message: (
                    message.get("type") == "update"
                    and message.get("task", {}).get("id") == pause_target_id
                    and message.get("task", {}).get("status") == "paused"
                    and message.get("task", {}).get("queue_state") == "paused"
                ),
                limit=60,
            )
            assert paused_message["task"]["message_code"] == "paused"

            resume_response = client.post(f"/api/v1/tasks/{pause_target_id}/resume")
            assert resume_response.status_code == 200

            resumed_message = _receive_until(
                websocket,
                lambda message: (
                    message.get("type") == "update"
                    and message.get("task", {}).get("id") == pause_target_id
                    and message.get("task", {}).get("status") == "running"
                    and message.get("task", {}).get("queue_state") == "running"
                ),
                limit=60,
            )
            assert resumed_message["task"]["progress"] >= 0

    _wait_for_terminal_tasks(client, created_task_ids)
    for task_id in created_task_ids:
        client.delete(f"/api/v1/tasks/{task_id}")
    _wait_for_queue_idle(client)


def test_websocket_pushes_cancel_updates_for_running_and_queued_tasks(
    isolated_api_client,
    monkeypatch,
):
    audio_path = _create_audio_file("ws_cancel_audio.mp3")

    client = isolated_api_client
    assert client.get("/api/v1/tasks/queue/summary").status_code == 200
    slow_asr = SlowMockASR(steps=10, delay_s=0.15)
    monkeypatch.setattr(isolated_api_client.app.state.service_container.get(Services.ASR), "transcribe", slow_asr.transcribe)
    created_task_ids = []

    with client.websocket_connect("/api/v1/ws/tasks") as websocket:
            snapshot = websocket.receive_json()
            assert snapshot["type"] == "snapshot"

            for index in range(3):
                response = client.post(
                    "/api/v1/pipeline/run",
                    json=_transcribe_pipeline_request(audio_path, f"ws_cancel_{index}"),
                )
                assert response.status_code == 200
                created_task_ids.append(response.json()["task_id"])

            queued_message = _receive_until(
                websocket,
                lambda message: _has_queue_position(message, created_task_ids[2], 1),
                limit=40,
            )
            assert queued_message["type"] in {"update", "queue_positions"}

            running_message = _receive_until(
                websocket,
                lambda message: (
                    message.get("type") == "update"
                    and message.get("task", {}).get("id") == created_task_ids[0]
                    and message.get("task", {}).get("queue_state") == "running"
                ),
                limit=40,
            )
            running_task_id = running_message["task"]["id"]

            websocket.send_json({"action": "cancel", "task_id": created_task_ids[2]})
            cancelled_queued_message = _receive_until(
                websocket,
                lambda message: (
                    message.get("type") == "update"
                    and message.get("task", {}).get("id") == created_task_ids[2]
                    and message.get("task", {}).get("status") == "cancelled"
                    and message.get("task", {}).get("queue_state") == "cancelled"
                ),
                limit=40,
            )
            assert cancelled_queued_message["task"]["message_code"] == "cancelled_in_queue"

            websocket.send_json({"action": "cancel", "task_id": running_task_id})
            cancelled_running_message = _receive_until(
                websocket,
                lambda message: (
                    message.get("type") == "update"
                    and message.get("task", {}).get("id") == running_task_id
                    and message.get("task", {}).get("status") == "cancelled"
                    and message.get("task", {}).get("queue_state") == "cancelled"
                ),
                limit=60,
            )
            assert cancelled_running_message["task"]["message_code"] == "cancelled"

    _wait_for_terminal_tasks(client, created_task_ids)
    for task_id in created_task_ids:
        client.delete(f"/api/v1/tasks/{task_id}")
    _wait_for_queue_idle(client)


def test_websocket_pushes_pause_all_updates_for_running_and_queued_tasks(
    isolated_api_client,
    monkeypatch,
):
    audio_path = _create_audio_file("ws_pause_all_audio.mp3")

    client = isolated_api_client
    assert client.get("/api/v1/tasks/queue/summary").status_code == 200
    slow_asr = SlowMockASR(steps=10, delay_s=0.15)
    monkeypatch.setattr(isolated_api_client.app.state.service_container.get(Services.ASR), "transcribe", slow_asr.transcribe)
    created_task_ids = []

    with client.websocket_connect("/api/v1/ws/tasks") as websocket:
            snapshot = websocket.receive_json()
            assert snapshot["type"] == "snapshot"

            for index in range(3):
                response = client.post(
                    "/api/v1/pipeline/run",
                    json=_transcribe_pipeline_request(audio_path, f"ws_pause_all_{index}"),
                )
                assert response.status_code == 200
                created_task_ids.append(response.json()["task_id"])

            queued_message = _receive_until(
                websocket,
                lambda message: _has_queue_position(message, created_task_ids[2], 1),
                limit=40,
            )
            assert queued_message["type"] in {"update", "queue_positions"}

            for task_id in created_task_ids[:2]:
                running_message = _receive_until(
                    websocket,
                    lambda message, expected_task_id=task_id: (
                        message.get("type") == "update"
                        and message.get("task", {}).get("id") == expected_task_id
                        and message.get("task", {}).get("queue_state") == "running"
                    ),
                    limit=40,
                )
                assert running_message["task"]["id"] == task_id

            pause_all_response = client.post("/api/v1/tasks/pause-all")
            assert pause_all_response.status_code == 200
            assert pause_all_response.json()["count"] == 3

            paused_queued_message = _receive_until(
                websocket,
                lambda message: (
                    message.get("type") == "update"
                    and message.get("task", {}).get("id") == created_task_ids[2]
                    and message.get("task", {}).get("status") == "paused"
                    and message.get("task", {}).get("queue_state") == "paused"
                ),
                limit=60,
            )
            assert paused_queued_message["task"]["message_code"] == "paused_in_queue"

            paused_running_ids = set()
            expected_running_ids = set(created_task_ids[:2])
            while paused_running_ids != expected_running_ids:
                paused_running_message = _receive_until(
                    websocket,
                    lambda message: (
                        message.get("type") == "update"
                        and message.get("task", {}).get("id")
                        in (expected_running_ids - paused_running_ids)
                        and message.get("task", {}).get("status") == "paused"
                        and message.get("task", {}).get("queue_state") == "paused"
                    ),
                    limit=60,
                )
                assert paused_running_message["task"]["progress"] >= 0
                paused_running_ids.add(paused_running_message["task"]["id"])

    _wait_for_terminal_tasks(client, created_task_ids)
    for task_id in created_task_ids:
        client.delete(f"/api/v1/tasks/{task_id}")
    _wait_for_queue_idle(client)


def test_websocket_delete_sequence_for_running_and_queued_tasks(
    isolated_api_client,
    monkeypatch,
):
    audio_path = _create_audio_file("ws_delete_audio.mp3")

    client = isolated_api_client
    assert client.get("/api/v1/tasks/queue/summary").status_code == 200
    slow_asr = SlowMockASR(steps=10, delay_s=0.15)
    monkeypatch.setattr(isolated_api_client.app.state.service_container.get(Services.ASR), "transcribe", slow_asr.transcribe)
    created_task_ids = []

    with client.websocket_connect("/api/v1/ws/tasks") as websocket:
            snapshot = websocket.receive_json()
            assert snapshot["type"] == "snapshot"

            for index in range(3):
                response = client.post(
                    "/api/v1/pipeline/run",
                    json=_transcribe_pipeline_request(audio_path, f"ws_delete_{index}"),
                )
                assert response.status_code == 200
                created_task_ids.append(response.json()["task_id"])

            queued_message = _receive_until(
                websocket,
                lambda message: _has_queue_position(message, created_task_ids[2], 1),
                limit=40,
            )
            assert queued_message["type"] in {"update", "queue_positions"}

            running_message = _receive_until(
                websocket,
                lambda message: (
                    message.get("type") == "update"
                    and message.get("task", {}).get("id") == created_task_ids[0]
                    and message.get("task", {}).get("queue_state") == "running"
                ),
                limit=40,
            )
            running_task_id = running_message["task"]["id"]

            queued_delete_response = client.delete(f"/api/v1/tasks/{created_task_ids[2]}")
            assert queued_delete_response.status_code == 200

            queued_delete_message = _receive_until(
                websocket,
                lambda message: (
                    message.get("type") == "delete"
                    and message.get("task_id") == created_task_ids[2]
                ),
                limit=40,
            )
            assert queued_delete_message["task_id"] == created_task_ids[2]

            running_delete_response = client.delete(f"/api/v1/tasks/{running_task_id}")
            assert running_delete_response.status_code == 200

            cancelled_message = _receive_until(
                websocket,
                lambda message: (
                    message.get("type") == "update"
                    and message.get("task", {}).get("id") == running_task_id
                    and message.get("task", {}).get("status") == "cancelled"
                    and message.get("task", {}).get("queue_state") == "cancelled"
                ),
                limit=60,
            )
            assert cancelled_message["task"]["message_code"] == "cancelled"

            running_delete_message = _receive_until(
                websocket,
                lambda message: (
                    message.get("type") == "delete"
                    and message.get("task_id") == running_task_id
                ),
                limit=60,
            )
            assert running_delete_message["task_id"] == running_task_id

    _wait_for_terminal_tasks(client, created_task_ids[:2])
    for task_id in created_task_ids:
        client.delete(f"/api/v1/tasks/{task_id}")
    _wait_for_queue_idle(client)
