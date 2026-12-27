import asyncio
import subprocess
import sys
import threading

import pytest
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine
from sqlalchemy.orm import sessionmaker
from sqlmodel import SQLModel, select

import backend.core.database as db_module
from backend.config import settings
from backend.core.task_control import TaskControlRequested
from backend.core.task_runtime import TaskRuntimeContext
from backend.models.task_model import Task
from backend.runtime.task_system import build_task_system
from backend.services.task_event_publisher import TaskEventPublisher
from backend.services.task_manager import TaskManager
from backend.services.task_queue_view import TaskQueueView
from backend.services.task_repository import TaskRepository
from backend.services.task_runtime_state import TaskRuntimeState


@pytest.mark.asyncio
async def test_task_queries_cannot_mutate_owned_records_or_nested_payloads(task_manager):
    request = {"steps": [{"step_name": "download", "params": {"url": "https://example.invalid/original"}}]}
    task_id = await task_manager.create_task("pipeline", request_params=request)
    snapshot = task_manager.get_task(task_id)
    assert task_manager.get_task(task_id) is snapshot
    with pytest.raises((AttributeError, TypeError)):
        snapshot.status = "completed"
    payload = snapshot.request_params
    payload["steps"][0]["params"]["url"] = "changed by reader"
    task_manager.tasks[task_id].message_params["reader"] = "changed"
    assert snapshot.request_params == request
    assert task_manager.get_task(task_id).request_params == request
    assert task_manager.get_task(task_id).message_params == {}
    assert (await task_manager.get_task_record(task_id)).status == "pending"
    persisted = await task_manager._repository.get_task(task_id)
    assert persisted.request_params == request
    await task_manager.update_task(task_id, status="running")
    assert snapshot.status == "pending"
    assert task_manager.get_task(task_id).status == "running"
    assert task_manager.get_task(task_id).revision > snapshot.revision
    await task_manager.update_task(task_id, status="completed")
    task_manager._state.evict_task(task_id)
    historical = await task_manager.get_task_record(task_id)
    with pytest.raises((AttributeError, TypeError)):
        historical.status = "pending"
    historical.request_params["steps"].clear()
    assert (await task_manager._repository.get_task(task_id)).request_params == request



@pytest.mark.asyncio
async def test_queue_failure_and_control_do_not_call_back_through_facade(task_manager, monkeypatch):
    task_id = await task_manager.create_task("pipeline")
    started, release = asyncio.Event(), asyncio.Event()

    async def fail():
        started.set()
        await release.wait()
        raise RuntimeError("controlled media failure")

    await task_manager.enqueue_task(task_id, fail)
    await asyncio.wait_for(started.wait(), 1)

    async def forbidden_facade_update(*args, **kwargs):
        raise AssertionError("internal components must use the state owner")

    monkeypatch.setattr(task_manager, "update_task", forbidden_facade_update)
    release.set()
    assert not await task_manager._queue_runner.wait_until_stopped({task_id}, timeout_seconds=2)
    assert task_manager.get_task(task_id).status == "failed"
    assert (await task_manager._repository.get_task(task_id)).error == "controlled media failure"
    with pytest.raises(TypeError):
        task_manager.tasks[task_id] = task_manager.get_task(task_id)
    other = await task_manager.create_task("pipeline")
    assert await task_manager.pause_task(other)
    assert (await task_manager._repository.get_task(other)).status == "paused"


@pytest.mark.asyncio
async def test_cancelled_task_is_terminal_only_after_owned_worker_finishes(task_manager):
    task_id = await task_manager.create_task("pipeline")
    started, release, finished = threading.Event(), threading.Event(), threading.Event()

    async def run():
        runtime = TaskRuntimeContext(task_id, task_manager=task_manager)

        def worker():
            started.set()
            try:
                assert release.wait(2)
                runtime.checkpoint()
            finally:
                finished.set()

        try:
            await runtime.run_blocking(worker)
        except TaskControlRequested:
            await runtime.mark_controlled_stop("cancel")
            raise

    await task_manager.enqueue_task(task_id, run)
    try:
        assert await asyncio.to_thread(started.wait, 1)
        assert await task_manager.cancel_task(task_id)
        await asyncio.sleep(0.05)
        assert not finished.is_set()
        assert task_manager.get_task(task_id).status == "running"
        assert task_manager.is_task_running(task_id)
    finally:
        release.set()
    assert not await task_manager._queue_runner.wait_until_stopped({task_id}, timeout_seconds=2)
    assert finished.is_set()
    assert task_manager.get_task(task_id).status == "cancelled"
    assert (await task_manager._repository.get_task(task_id)).status == "cancelled"


@pytest.mark.asyncio
async def test_shutdown_waits_for_owned_thread_and_process_before_persisting_pause(task_manager):
    task_id = await task_manager.create_task("pipeline")
    started = threading.Event()
    children = []

    def worker(runtime):
        child = subprocess.Popen([sys.executable, "-B", "-c", "import time; time.sleep(30)"], creationflags=subprocess.CREATE_NO_WINDOW)
        children.append(child)
        started.set()
        try:
            while child.poll() is None:
                runtime.checkpoint()
                threading.Event().wait(0.02)
        finally:
            child.terminate()
            child.wait(timeout=2)

    async def run():
        runtime = TaskRuntimeContext(task_id, task_manager=task_manager)
        await runtime.run_blocking(lambda: worker(runtime))

    await task_manager.enqueue_task(task_id, run)
    assert await asyncio.to_thread(started.wait, 2)
    await asyncio.wait_for(task_manager.shutdown_async(), 3)
    assert children[0].poll() is not None
    persisted = await task_manager._repository.get_task(task_id)
    assert persisted.status == "paused"
    assert task_manager.get_queue_summary()["running"] == 0


@pytest.mark.asyncio
async def test_replaced_queue_identity_is_rechecked_after_waiting_for_task_lock(task_manager):
    task_id = await task_manager.create_task("pipeline")

    async def runner():
        pass

    queue = task_manager._queue_runner
    old = queue.prepare_enqueue(task_id, runner)
    lock = task_manager._get_task_update_lock(task_id)
    await lock.acquire()
    starting = asyncio.create_task(task_manager.begin_task_execution(task_id, old))
    try:
        await asyncio.sleep(0)
        assert not starting.done()
        queue.unqueue(task_id)
        replacement = queue.prepare_enqueue(task_id, runner)
    finally:
        lock.release()
    assert await starting is False
    assert queue.is_current(replacement)
    assert queue.is_queued(task_id)
    assert not queue.is_running(task_id)
    assert task_manager.get_task(task_id).status == "pending"


@pytest.mark.asyncio
async def test_requeued_execution_keeps_running_identity_until_actual_stop(task_manager):
    releases = [asyncio.Event(), asyncio.Event()]
    occupied = [asyncio.Event(), asyncio.Event()]
    target_started, target_release, sentinel_ran = asyncio.Event(), asyncio.Event(), asyncio.Event()

    async def occupy(index, task_id):
        occupied[index].set()
        await releases[index].wait()
        await task_manager.update_task(task_id, status="completed")

    async def target_runner():
        target_started.set()
        await target_release.wait()
        await task_manager.mark_controlled_stop(target_id, "cancel")

    try:
        for index in range(2):
            task_id = await task_manager.create_task("pipeline")
            await task_manager.enqueue_task(task_id, lambda index=index, task_id=task_id: occupy(index, task_id))
        await asyncio.wait_for(asyncio.gather(*(event.wait() for event in occupied)), 2)
        target_id = await task_manager.create_task("pipeline")
        await task_manager.enqueue_task(target_id, target_runner)
        await task_manager.pause_task(target_id)
        await task_manager.enqueue_task(target_id, target_runner, expected_status="paused")
        releases[0].set()
        await asyncio.wait_for(target_started.wait(), 2)
        sentinel_id = await task_manager.create_task("pipeline")

        async def sentinel():
            sentinel_ran.set()
            await task_manager.update_task(sentinel_id, status="completed")

        await task_manager.enqueue_task(sentinel_id, sentinel)
        releases[1].set()
        await asyncio.wait_for(sentinel_ran.wait(), 2)
        assert task_manager.is_task_running(target_id)
        deleting = asyncio.create_task(task_manager.delete_task(target_id))
        await asyncio.sleep(0.1)
        assert not deleting.done()
        assert await task_manager._repository.get_task(target_id) is not None
        target_release.set()
        assert await asyncio.wait_for(deleting, 2)
        assert await task_manager._repository.get_task(target_id) is None
    finally:
        for release in releases:
            release.set()
        target_release.set()


def create_task_manager() -> TaskManager:
    return build_task_system(
        repository=TaskRepository(),
        event_publisher=TaskEventPublisher(),
        queue_view=TaskQueueView(),
        runtime_state=TaskRuntimeState(),
    )


@pytest.fixture
async def test_engine(tmp_path):
    engine = create_async_engine(
        f"sqlite+aiosqlite:///{tmp_path / 'tasks.db'}",
        echo=False,
        future=True,
        connect_args={"check_same_thread": False},
    )

    async with engine.begin() as conn:
        await conn.run_sync(SQLModel.metadata.create_all)

    yield engine

    await engine.dispose()


@pytest.fixture
async def task_manager(test_engine, monkeypatch):
    monkeypatch.setattr(db_module, "engine", test_engine)

    test_session_maker = sessionmaker(
        test_engine,
        class_=AsyncSession,
        expire_on_commit=False,
    )
    monkeypatch.setattr(db_module, "async_session_maker", test_session_maker)

    tm = create_task_manager()
    await tm.init_async()
    try:
        yield tm
    finally:
        await tm.shutdown_async()


@pytest.mark.asyncio
async def test_create_task(task_manager):
    task_id = await task_manager.create_task("pipeline", "starting")
    assert task_id is not None
    assert task_id in task_manager.tasks
    task = task_manager.tasks[task_id]
    assert task.status == "pending"
    assert task.type == "pipeline"

    async with db_module.get_session_context() as session:
        db_task = await session.get(Task, task_id)
        assert db_task is not None
        assert db_task.id == task_id


@pytest.mark.asyncio
async def test_update_task(task_manager):
    task_id = await task_manager.create_task("pipeline")
    await task_manager.update_task(task_id, status="running", progress=50.0)
    task = task_manager.tasks[task_id]
    assert task.status == "running"
    assert task.progress == 50.0

    async with db_module.get_session_context() as session:
        db_task = await session.get(Task, task_id)
        assert db_task.status == "running"
        assert db_task.progress == 50.0


@pytest.mark.asyncio
async def test_update_task_serializes_terminal_control_updates(task_manager, monkeypatch):
    task_id = await task_manager.create_task("pipeline")
    first_update_started = asyncio.Event()
    release_first_update = asyncio.Event()
    active_updates = 0
    maximum_concurrent_updates = 0

    async def delayed_update(task_id, cached_task=None, **kwargs):
        nonlocal active_updates, maximum_concurrent_updates
        active_updates += 1
        maximum_concurrent_updates = max(maximum_concurrent_updates, active_updates)
        try:
            if kwargs.get("message_code") == "pause_requested":
                first_update_started.set()
                await release_first_update.wait()

            task = cached_task or task_manager.tasks[task_id]
            for key, value in kwargs.items():
                setattr(task, key, value)
            return task
        finally:
            active_updates -= 1

    monkeypatch.setattr(task_manager._repository, "update_task", delayed_update)

    requested = asyncio.create_task(
        task_manager.update_task(
            task_id,
            message_code="pause_requested",
            message_params={},
        ),
    )
    await asyncio.wait_for(first_update_started.wait(), timeout=1.0)

    stopped = asyncio.create_task(
        task_manager.update_task(
            task_id,
            status="paused",
            cancelled=False,
            message_code="paused",
            message_params={},
        ),
    )
    await asyncio.sleep(0)
    assert not stopped.done()

    release_first_update.set()
    await asyncio.gather(requested, stopped)

    task = task_manager.tasks[task_id]
    assert maximum_concurrent_updates == 1
    assert task.status == "paused"
    assert task.message_code == "paused"


@pytest.mark.asyncio
async def test_slow_update_for_one_task_does_not_block_another_task(task_manager, monkeypatch):
    first_task_id = await task_manager.create_task("pipeline")
    second_task_id = await task_manager.create_task("pipeline")
    first_update_started = asyncio.Event()
    release_first_update = asyncio.Event()

    async def delayed_update(task_id, cached_task=None, **kwargs):
        if task_id == first_task_id:
            first_update_started.set()
            await release_first_update.wait()
        task = cached_task or task_manager.tasks[task_id]
        for key, value in kwargs.items():
            setattr(task, key, value)
        task.revision = int(task.revision or 0) + 1
        return task

    monkeypatch.setattr(task_manager._repository, "update_task", delayed_update)
    first_update = asyncio.create_task(
        task_manager.update_task(first_task_id, progress=10.0)
    )
    await asyncio.wait_for(first_update_started.wait(), timeout=1.0)

    await asyncio.wait_for(
        task_manager.update_task(second_task_id, progress=20.0),
        timeout=0.1,
    )

    assert task_manager.tasks[second_task_id].progress == 20.0
    assert not first_update.done()
    release_first_update.set()
    await first_update


@pytest.mark.asyncio
async def test_threadsafe_progress_updates_are_coalesced(task_manager, monkeypatch):
    task_id = await task_manager.create_task("pipeline")
    await task_manager.update_task(task_id, status="running")
    persist_snapshot = task_manager._repository.persist_task_snapshot
    progress_checkpoint_count = 0

    async def count_progress_checkpoints(*args, **kwargs):
        nonlocal progress_checkpoint_count
        progress_checkpoint_count += 1
        return await persist_snapshot(*args, **kwargs)

    monkeypatch.setattr(
        task_manager._repository,
        "persist_task_snapshot",
        count_progress_checkpoints,
    )
    task_manager._state.checkpoints._last_progress_persisted_at.pop(task_id, None)
    loop = asyncio.get_running_loop()
    for progress in range(25):
        task_manager.submit_threadsafe_update(
            loop,
            task_id,
            progress=float(progress),
            message_code="transcription_progress",
            message_params={"percent": progress},
        )

    await task_manager.drain_threadsafe_updates(task_id)

    assert progress_checkpoint_count == 1
    assert task_manager.tasks[task_id].progress == 24.0


@pytest.mark.asyncio
async def test_progress_projection_updates_ui_without_committing_every_event(task_manager, monkeypatch):
    task_id = await task_manager.create_task("pipeline")
    await task_manager.update_task(task_id, status="running")
    persist_snapshot = task_manager._repository.persist_task_snapshot
    checkpoint_count = 0

    async def count_checkpoints(*args, **kwargs):
        nonlocal checkpoint_count
        checkpoint_count += 1
        return await persist_snapshot(*args, **kwargs)

    monkeypatch.setattr(task_manager._repository, "persist_task_snapshot", count_checkpoints)
    task_manager._state.checkpoints._last_progress_persisted_at.pop(task_id, None)

    for progress in range(20):
        await task_manager._state.update_progress(
            task_id,
            progress=float(progress),
            message_code="transcription_progress",
            message_params={"percent": progress},
        )

    assert checkpoint_count == 1
    assert task_manager.tasks[task_id].progress == 19.0


@pytest.mark.asyncio
async def test_progress_projection_never_regresses_when_an_older_callback_arrives(task_manager):
    task_id = await task_manager.create_task("pipeline")
    await task_manager.update_task(task_id, status="running", progress=60.0)

    await task_manager._state.update_progress(
        task_id,
        progress=15.0,
        message_code="transcription_progress",
        message_params={"percent": 15},
    )

    assert task_manager.tasks[task_id].progress == 60.0


@pytest.mark.asyncio
async def test_cancel_task(task_manager):
    task_id = await task_manager.create_task("pipeline")
    await task_manager.cancel_task(task_id)
    task = task_manager.tasks[task_id]
    assert task.cancelled is True
    assert task.status == "cancelled"

    async with db_module.get_session_context() as session:
        db_task = await session.get(Task, task_id)
        assert db_task.cancelled is True


@pytest.mark.asyncio
async def test_delete_task(task_manager):
    task_id = await task_manager.create_task("pipeline")
    deleted = await task_manager.delete_task(task_id)
    assert deleted is True
    assert task_id not in task_manager.tasks

    async with db_module.get_session_context() as session:
        db_task = await session.get(Task, task_id)
        assert db_task is None


@pytest.mark.asyncio
async def test_delete_historical_task_uses_persisted_revision(task_manager, monkeypatch):
    task_id = await task_manager.create_task("pipeline")
    await task_manager.update_task(task_id, status="running")
    await task_manager.update_task(
        task_id,
        status="failed",
        message_code="failed",
        message_params={},
    )
    persisted_revision = task_manager.tasks[task_id].revision
    task_manager._state.evict_task(task_id)
    published = []

    async def capture_delete(deleted_task_id, revision):
        published.append((deleted_task_id, revision))

    monkeypatch.setattr(task_manager._event_publisher, "publish_delete", capture_delete)

    assert await task_manager.delete_task(task_id) is True
    assert published == [(task_id, persisted_revision + 1)]


@pytest.mark.asyncio
async def test_delete_running_task_publishes_revision_after_cancel(task_manager, monkeypatch):
    task_id = await task_manager.create_task("pipeline")
    started = asyncio.Event()
    revisions, deleted = [], []
    publish_update = task_manager._event_publisher.publish_update

    async def capture_update(task):
        revisions.append(task.revision)
        await publish_update(task)

    async def capture_delete(deleted_id, revision):
        deleted.append((deleted_id, revision))

    monkeypatch.setattr(task_manager._event_publisher, "publish_update", capture_update)
    monkeypatch.setattr(task_manager._event_publisher, "publish_delete", capture_delete)

    async def run():
        started.set()
        while not task_manager.has_stop_request(task_id):
            await asyncio.sleep(0)
        await task_manager.mark_controlled_stop(task_id, "cancel")

    await task_manager.enqueue_task(task_id, run)
    await asyncio.wait_for(started.wait(), 1)
    assert await task_manager.delete_task(task_id)
    assert deleted[0][0] == task_id
    assert deleted[0][1] > max(revisions)
    assert await task_manager._repository.get_task(task_id) is None


@pytest.mark.asyncio
async def test_clear_all_isolates_new_task_admission(task_manager):
    old_id = await task_manager.create_task("pipeline")
    started, cancel_seen, release_old, release_new, new_started = (asyncio.Event() for _ in range(5))

    async def old_run():
        started.set()
        while not task_manager.has_stop_request(old_id):
            await asyncio.sleep(0)
        cancel_seen.set()
        await release_old.wait()
        await task_manager.mark_controlled_stop(old_id, "cancel")

    async def new_run():
        new_started.set()
        await release_new.wait()

    await task_manager.enqueue_task(old_id, old_run)
    await asyncio.wait_for(started.wait(), 1)
    clearing = asyncio.create_task(task_manager.delete_all_tasks())
    await asyncio.wait_for(cancel_seen.wait(), 1)
    creating = asyncio.create_task(task_manager.create_task("pipeline"))
    try:
        new_id = await asyncio.wait_for(creating, 1)
        assert new_id != old_id and not clearing.done()
    finally:
        release_old.set()
        revisions = await clearing
        assert set(revisions) == {old_id}
    new_id = await creating
    try:
        await task_manager.enqueue_task(new_id, new_run)
        await asyncio.wait_for(new_started.wait(), 1)
        assert task_manager.is_task_running(new_id)
        assert await task_manager._repository.get_task(new_id) is not None
        assert await task_manager._repository.get_task(old_id) is None
    finally:
        release_new.set()


@pytest.mark.asyncio
async def test_completed_task_history_is_trimmed_in_memory_and_database(task_manager, monkeypatch):
    history_limit = 5
    monkeypatch.setattr(settings, "TASK_HISTORY_LIMIT", history_limit)
    next_timestamp = iter(range(history_limit + 3))
    monkeypatch.setattr(
        "backend.services.task_repository.task_timestamp_ms",
        lambda: next(next_timestamp),
    )

    task_ids = []
    for _ in range(history_limit + 3):
            task_id = await task_manager.create_task("pipeline")
            task_ids.append(task_id)
            await task_manager.update_task(task_id, status="running")
            await task_manager.update_task(task_id, status="completed", progress=100.0)

    history_task_ids = {
        task.id for task in task_manager.tasks.values() if task.persistence_scope == "history"
    }
    assert len(history_task_ids) == history_limit
    assert task_ids[0] not in history_task_ids
    assert task_ids[1] not in history_task_ids
    assert task_ids[2] not in history_task_ids
    assert task_ids[-1] in history_task_ids

    async with db_module.get_session_context() as session:
        result = await session.execute(select(Task).where(Task.persistence_scope == "history"))
        persisted_history_tasks = result.scalars().all()
        assert len(persisted_history_tasks) == history_limit


@pytest.mark.asyncio
async def test_warm_start_returns_before_background_task_hydration_finishes(
    test_engine,
    monkeypatch,
):
    monkeypatch.setattr(db_module, "engine", test_engine)

    test_session_maker = sessionmaker(
        test_engine,
        class_=AsyncSession,
        expire_on_commit=False,
    )
    monkeypatch.setattr(db_module, "async_session_maker", test_session_maker)

    tm = create_task_manager()
    load_started = asyncio.Event()
    release_load = asyncio.Event()

    async def slow_load_runtime_tasks():
        load_started.set()
        await release_load.wait()
        tm.tasks = {}

    monkeypatch.setattr(tm._lifecycle, "load_runtime_tasks", slow_load_runtime_tasks)

    await tm.warm_start_async()
    await asyncio.wait_for(load_started.wait(), timeout=1.0)

    assert tm._lifecycle._startup_load_task is not None
    assert not tm._lifecycle._startup_load_task.done()

    release_load.set()
    await asyncio.wait_for(tm._lifecycle._startup_load_task, timeout=1.0)
    await tm.shutdown_async()


@pytest.mark.asyncio
async def test_warm_start_blocks_task_creation_until_hydration_finishes(
    test_engine,
    monkeypatch,
):
    monkeypatch.setattr(db_module, "engine", test_engine)

    test_session_maker = sessionmaker(
        test_engine,
        class_=AsyncSession,
        expire_on_commit=False,
    )
    monkeypatch.setattr(db_module, "async_session_maker", test_session_maker)

    tm = create_task_manager()
    load_started = asyncio.Event()
    release_load = asyncio.Event()

    async def slow_load_runtime_tasks():
        load_started.set()
        await release_load.wait()
        tm.tasks = {}
        tm._lifecycle._tasks_loaded.set()

    monkeypatch.setattr(tm._lifecycle, "load_runtime_tasks", slow_load_runtime_tasks)

    await tm.warm_start_async()
    await asyncio.wait_for(load_started.wait(), timeout=1.0)

    create_task = asyncio.create_task(tm.create_task("pipeline", "queued"))
    await asyncio.sleep(0.05)
    assert not create_task.done()

    release_load.set()
    task_id = await asyncio.wait_for(create_task, timeout=1.0)

    assert task_id in tm.tasks
    await tm.shutdown_async()


@pytest.mark.asyncio
async def test_task_file_retirement_keeps_products_and_other_owners(task_manager, output_workspace, monkeypatch):
    from backend.services.task_file_index import file_index, remember_private, share_outputs
    from backend.services.workspace_outputs import reserve_output
    import hashlib

    monkeypatch.setattr(settings, "TASK_HISTORY_LIMIT", 1)
    snapshots = []
    ids = []
    for _ in range(2):
        task_id = await task_manager.create_task("pipeline")
        ids.append(task_id)
        folder = settings.USER_DATA_DIR / "task-inputs" / hashlib.sha256(task_id.encode()).hexdigest()[:24] / "part"
        folder.mkdir(parents=True)
        private = folder / "input.srt"
        private.write_text("private")
        snapshots.append(private)
        remember_private(task_id, private)
        (folder / "unknown").write_text("user")
        if len(ids) == 1:
            product = reserve_output(output_workspace / "movie.mp4", task_id, "download")
            product.write_bytes(b"movie")
        else:
            share_outputs(task_id, [product])
        await task_manager.update_task(task_id, status="running")
        await task_manager.update_task(task_id, status="completed")
        await asyncio.sleep(.01)
    assert not snapshots[0].exists() and snapshots[1].is_file()
    assert snapshots[0].with_name("unknown").read_text() == "user"
    with file_index() as db:
        assert db.execute("SELECT task FROM owners").fetchall() == [(ids[1],)]
    await task_manager.delete_task(ids[1])
    assert not snapshots[1].exists() and product.read_bytes() == b"movie"
    with file_index() as db:
        assert db.execute("SELECT count(*) FROM names").fetchone() == (0,)
