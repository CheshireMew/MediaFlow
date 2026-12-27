import asyncio
import uuid
from typing import Any

from loguru import logger
from sqlalchemy import update
from sqlmodel import delete, select

from backend.config import settings
from backend.contracts import TASK_STATUSES, task_persistence_scope
from backend.services.task_mutations import apply_changes, build_task, recover_interrupted, validated_changes
from backend.services.task_file_index import index_path
from backend.services.download_staging import release_tasks, maintain_staging
from backend.core.database import get_session_context
from backend.models.application_errors import TaskConsistencyError
from backend.models.task_message import TaskMessageParams
from backend.models.task_model import Task, task_timestamp_ms

TASK_HISTORY_STATUSES = tuple(
    status for status in TASK_STATUSES if task_persistence_scope(status) == "history"
)
TASK_RUNTIME_STATUSES = tuple(
    status for status in TASK_STATUSES if task_persistence_scope(status) == "runtime"
)


class TaskRepository:
    async def persist_task_snapshot(self, task: Task) -> None:
        """Checkpoint an already validated in-memory task without another revision bump."""
        async with get_session_context() as session:
            await session.execute(
                update(Task)
                .where(Task.id == task.id, Task.revision <= task.revision,
                       Task.status.in_(("pending", "running")))
                .values(progress=task.progress, revision=task.revision,
                        message_code=task.message_code, message_params=task.message_params)
            )
            await session.commit()

    async def trim_history(self) -> dict[str, int]:
        async with get_session_context() as session:
            pruned_revisions = await self._trim_history(session)
            if pruned_revisions:
                await session.commit()
        if pruned_revisions:
            await asyncio.to_thread(release_tasks, pruned_revisions)
        return pruned_revisions

    async def _trim_history(self, session) -> dict[str, int]:
        history_limit = settings.TASK_HISTORY_LIMIT
        statement = (
            select(Task.id, Task.revision)
            .where(Task.status.in_(TASK_HISTORY_STATUSES))
            .order_by(Task.created_at.desc(), Task.id.desc())
            .offset(history_limit)
        )
        result = await session.execute(statement)
        pruned_revisions = {
            task_id: int(revision or 0) + 1
            for task_id, revision in result.all()
        }
        pruned_task_ids = list(pruned_revisions)
        if pruned_task_ids:
            await session.execute(delete(Task).where(Task.id.in_(pruned_task_ids)))
            logger.info(
                "Pruned {} task history records beyond configured limit {}.",
                len(pruned_task_ids),
                history_limit,
            )
        return pruned_revisions

    async def load_runtime_tasks(self) -> dict[str, Task]:
        tasks_by_id: dict[str, Task] = {}
        async with get_session_context() as session:
            statement = select(Task).where(Task.status.in_(TASK_RUNTIME_STATUSES))
            result = await session.execute(statement)
            tasks = result.scalars().all()

            for task in tasks:
                if recover_interrupted(task):
                    session.add(task)
                tasks_by_id[task.id] = task

            if tasks:
                await session.commit()

            if index_path().is_file():
                live = (await session.execute(select(Task.id))).scalars().all()
                await asyncio.to_thread(release_tasks, live, retained=True, resumable=set(tasks_by_id))
        return tasks_by_id

    async def load_history_summaries(self) -> list[dict[str, Any]]:
        """Load history metadata without hydrating large request/result JSON."""
        async with get_session_context() as session:
            statement = (
                select(
                    Task.id,
                    Task.name,
                    Task.type,
                    Task.status,
                    Task.task_source,
                    Task.task_contract_version,
                    Task.persistence_scope,
                    Task.lifecycle,
                    Task.progress,
                    Task.revision,
                    Task.message_code,
                    Task.message_params,
                    Task.error,
                    Task.primary_operation,
                    Task.summary_artifacts,
                    Task.created_at,
                    (Task.request_params.is_not(None) & (Task.type == "pipeline") & (Task.status == "failed")).label("can_retry"),
                )
                .where(Task.status.in_(TASK_HISTORY_STATUSES))
                .order_by(Task.created_at.desc(), Task.id.desc())
                .limit(settings.TASK_HISTORY_LIMIT)
            )
            result = await session.execute(statement)
            return [dict(row) for row in result.mappings().all()]

    async def get_task(self, task_id: str) -> Task | None:
        async with get_session_context() as session:
            return await session.get(Task, task_id)

    async def create_task(
        self,
        task_type: str,
        initial_message_code: str = "queued",
        initial_message_params: TaskMessageParams | None = None,
        request_params: dict | None = None,
        task_name: str | None = None,
    ) -> Task:
        new_task = build_task(
            task_type, initial_message_code, initial_message_params, request_params, task_name,
            task_id=str(uuid.uuid4()), created_at=task_timestamp_ms(),
        )

        async with get_session_context() as session:
            session.add(new_task)
            await session.commit()

        return new_task

    async def update_task(self, task_id: str, cached_task: Task | None = None, **kwargs) -> Task | None:
        changes = validated_changes(**kwargs)

        async with get_session_context() as session:
            db_task = await session.get(Task, task_id)
            if db_task:
                if not apply_changes(db_task, cached_task, changes):
                    return None
                session.add(db_task)
                await session.commit()
                updated_task = db_task
            else:
                logger.warning(f"Task {task_id} not found in DB during update.")
                if not cached_task:
                    return None
                raise TaskConsistencyError(
                    f"Task {task_id} exists in memory but is missing from SQLite",
                    code="task_persistence_mismatch",
                    details={"task_id": task_id},
                )

        if (updated_task and updated_task.primary_operation == "download"
                and kwargs.get("status") in {"cancelled", "failed", "paused", "completed"}):
            await asyncio.to_thread(maintain_staging, [task_id], pause=updated_task.status == "paused",
                                    cancelled=updated_task.status == "cancelled")
        return updated_task

    async def delete_task(self, task_id: str) -> int | None:
        async with get_session_context() as session:
            revision = await session.scalar(select(Task.revision).where(Task.id == task_id))
            if revision is None:
                return None
            delete_revision = int(revision) + 1
            await session.execute(delete(Task).where(Task.id == task_id))
            await session.commit()
        await asyncio.to_thread(release_tasks, [task_id])
        return delete_revision

    async def task_ids(self) -> set[str]:
        async with get_session_context() as session:
            return set((await session.execute(select(Task.id))).scalars())

    async def delete_all_tasks(self, task_ids: set[str] | None = None) -> dict[str, int]:
        delete_revisions: dict[str, int] = {}
        async with get_session_context() as session:
            statement = select(Task.id, Task.revision)
            if task_ids is not None:
                statement = statement.where(Task.id.in_(task_ids))
            rows = (await session.execute(statement)).all()
            delete_revisions = {task_id: int(revision) + 1 for task_id, revision in rows}
            if delete_revisions:
                await session.execute(delete(Task).where(Task.id.in_(delete_revisions)))
                await session.commit()

        await asyncio.to_thread(release_tasks, delete_revisions)
        return delete_revisions
