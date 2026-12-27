"""Detached, read-only task records for query and orchestration consumers."""
from collections.abc import Callable, Iterator, Mapping
from copy import deepcopy
from dataclasses import dataclass, field
from types import MappingProxyType
from typing import Any

from backend.models.task_model import Task


@dataclass(frozen=True, slots=True)
class TaskSnapshot:
    _data: Mapping[str, Any] = field(repr=False)

    @classmethod
    def from_task(cls, task: Task) -> "TaskSnapshot":
        return cls(MappingProxyType(task.model_dump(mode="python")))

    @classmethod
    def history_summary(cls, task: Task) -> "TaskSnapshot":
        large_fields = {"request_params", "result", "execution_spec", "checkpoint"}
        data = task.model_dump(mode="python", exclude=large_fields)
        data.update(dict.fromkeys(large_fields))
        data["can_retry"] = bool(task.status == "failed" and task.type == "pipeline"
                                 and (task.request_params or {}).get("steps"))
        return cls(MappingProxyType(data))

    def __getattr__(self, name: str) -> Any:
        try:
            value = self._data[name]
        except KeyError as exc:
            raise AttributeError(name) from exc
        # Mutable payloads are detached on access as well: a caller may prepare
        # a new request without changing this snapshot or the state owner.
        return deepcopy(value) if isinstance(value, (dict, list)) else value

    def model_dump(self, **_kwargs) -> dict[str, Any]:
        return deepcopy(dict(self._data))


class TaskSnapshotMapping(Mapping[str, TaskSnapshot]):
    def __init__(self, records: Mapping[str, Task | TaskSnapshot], read: Callable[[str], TaskSnapshot | None]):
        self._records = records
        self._read = read

    def __getitem__(self, key: str) -> TaskSnapshot:
        snapshot = self._read(key)
        if snapshot is None:
            raise KeyError(key)
        return snapshot

    def __iter__(self) -> Iterator[str]:
        return iter(self._records)

    def __len__(self) -> int:
        return len(self._records)
