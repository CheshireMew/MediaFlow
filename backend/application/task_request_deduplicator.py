import json
from collections.abc import Iterable


class TaskRequestDeduplicator:
    @staticmethod
    def get_comparison_key(params: dict) -> str:
        return json.dumps(params, sort_keys=True, default=str, separators=(",", ":"))

    def find_existing_task(
        self,
        tasks: Iterable,
        task_type: str,
        request_params: dict,
    ) -> str | None:
        task = next(self.find_matching_tasks(tasks, task_type, request_params), None)
        return task.id if task is not None else None

    def find_matching_tasks(self, tasks: Iterable, task_type: str, request_params: dict):
        if not request_params:
            return

        target_key = self.get_comparison_key(request_params)

        for task in tasks:
            if (
                task.type != task_type
                or task.status not in {"pending", "running", "paused"}
            ):
                continue
            params = task.request_params
            if not params:
                continue
            current_key = self.get_comparison_key(params)
            if current_key == target_key:
                yield task
