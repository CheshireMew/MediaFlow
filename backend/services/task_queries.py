"""Project live queue data over persisted task summaries."""
from backend.models.task_contracts import TaskSummaryView, TaskView
from backend.models.task_model import Task
from backend.models.task_snapshot import TaskSnapshot


class TaskQueries:
    def __init__(self, repository, queue_view, runtime_state, get_tasks):
        self._repository = repository
        self._queue_view = queue_view
        self._runtime_state = runtime_state
        self._get_tasks = get_tasks

    def get_queue_summary(self, max_concurrent):
        return self._queue_view.get_queue_summary(
            max_concurrent, self._runtime_state.running_ids,
            self._runtime_state.queued_ids, tasks=self._get_tasks(),
        )

    async def get_history_snapshot(self) -> list[TaskSummaryView]:
        persisted_tasks = await self._repository.load_history_summaries()
        summaries = [self.serialize_summary(task) for task in persisted_tasks]
        summaries_by_id = {summary.id: summary for summary in summaries}
        for task in self._get_tasks().values():
            summaries_by_id[task.id] = self.serialize_summary(task)
        return sorted(
            summaries_by_id.values(),
            key=lambda task: (task.created_at, task.id),
            reverse=True,
        )

    def serialize_summary(self, task: Task | TaskSnapshot | dict) -> TaskSummaryView:
        return self._queue_view.serialize_summary(
            task,
            running_ids=self._runtime_state.running_ids,
            queued_ids=self._runtime_state.queued_ids,
            queued_order=self._runtime_state.queued_order,
        )

    def serialize_task(self, task: Task | TaskSnapshot) -> TaskView:
        return self._queue_view.serialize_task(
            task,
            running_ids=self._runtime_state.running_ids,
            queued_ids=self._runtime_state.queued_ids,
            queued_order=self._runtime_state.queued_order,
        )

    def get_tasks_snapshot(self) -> list[TaskSummaryView]:
        return [self.serialize_summary(task) for task in self._get_tasks().values()]
