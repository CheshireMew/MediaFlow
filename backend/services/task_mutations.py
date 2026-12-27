"""Validation, transitions and summary projection for task records."""
import json
import math
from pathlib import Path
from typing import Any

from pydantic import BaseModel

from backend.contracts import (
    TASK_CONTRACT_VERSION,
    require_task_type,
    task_lifecycle,
    task_persistence_scope,
    require_task_status_transition,
)
from backend.models.application_errors import InvalidInputError
from backend.models.media_contracts import TaskResult
from backend.models.task_message import TaskMessageParams, validate_task_message
from backend.models.task_model import Task
from backend.services.task_projection import summary_fields


_IMMUTABLE_TASK_FIELDS = {
    "id",
    "type",
    "task_source",
    "task_contract_version",
    "created_at",
    "revision",
    "primary_operation",
    "summary_artifacts",
}
_MUTABLE_TASK_FIELDS = set(Task.model_fields) - _IMMUTABLE_TASK_FIELDS


def _clamp_progress(value):
    try:
        return max(0.0, min(100.0, float(value)))
    except (TypeError, ValueError):
        return value


def _json_safe(value: Any) -> Any:
    if isinstance(value, BaseModel):
        return _json_safe(value.model_dump(mode="json"))
    if isinstance(value, dict):
        if not all(isinstance(key, str) for key in value):
            raise TypeError("JSON object keys must be strings")
        return {key: _json_safe(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [_json_safe(item) for item in value]
    if isinstance(value, Path):
        return str(value)
    if value is None or isinstance(value, (str, bool, int)):
        return value
    if isinstance(value, float):
        if not math.isfinite(value):
            raise TypeError("Non-finite numbers are not valid task JSON")
        return value
    raise TypeError(f"Unsupported task JSON value: {type(value).__name__}")


def _json_payload(value: Any) -> dict | None:
    if value is None:
        return None
    payload = _json_safe(value)
    if not isinstance(payload, dict):
        raise TypeError("Task JSON payloads must be objects")
    json.dumps(payload, allow_nan=False)
    return payload


def recover_interrupted(task: Task) -> bool:
    if task.status == "paused":
        return False
    task.status = "paused"
    task.revision = int(task.revision or 0) + 1
    task.message_code = "interrupted_by_restart"
    task.message_params = {}
    task.cancelled = False
    task.persistence_scope = task_persistence_scope(task.status)
    task.lifecycle = task_lifecycle(task.status)
    return True


def build_task(task_type: str, initial_message_code: str, initial_message_params: TaskMessageParams | None,
               request_params: dict | None, task_name: str | None, *, task_id: str, created_at: int) -> Task:
    task_type = require_task_type(task_type)
    final_name = task_name or f"{task_type.capitalize()} {task_id}"

    if request_params is not None:
        try:
            request_params = _json_payload(request_params)
        except Exception as e:
            raise InvalidInputError(
                "Task request parameters are not valid JSON",
                code="invalid_task_request_params",
                details={"reason": str(e)},
            ) from e

    message_code, message_params = validate_task_message(
        initial_message_code,
        initial_message_params,
    )
    operation, artifacts = summary_fields(task_type, request_params)
    return Task(
        id=task_id,
        name=final_name,
        type=task_type,
        status="pending",
        task_source="backend",
        task_contract_version=TASK_CONTRACT_VERSION,
        persistence_scope=task_persistence_scope("pending"),
        lifecycle=task_lifecycle("pending"),
        message_code=message_code,
        message_params=message_params,
        primary_operation=operation,
        summary_artifacts=artifacts,
        created_at=created_at,
        request_params=request_params,
    )


def validated_changes(**kwargs) -> dict:
    unknown_fields = set(kwargs) - _MUTABLE_TASK_FIELDS
    if unknown_fields:
        raise ValueError(
            f"Unsupported task update fields: {', '.join(sorted(unknown_fields))}"
        )
    if "progress" in kwargs:
        kwargs["progress"] = _clamp_progress(kwargs["progress"])
    if "result" in kwargs and kwargs["result"] is not None:
        kwargs["result"] = TaskResult.model_validate(kwargs["result"]).model_dump(
            mode="json"
        )
    if "request_params" in kwargs:
        kwargs["request_params"] = _json_payload(kwargs["request_params"])
    if "checkpoint" in kwargs:
        kwargs["checkpoint"] = _json_payload(kwargs["checkpoint"])
    message_fields = {"message_code", "message_params"} & set(kwargs)
    if message_fields and message_fields != {"message_code", "message_params"}:
        raise ValueError(
            "Task message updates must provide message_code and message_params together"
        )
    if message_fields:
        message_code, message_params = validate_task_message(
            kwargs["message_code"],
            kwargs["message_params"],
        )
        kwargs["message_code"] = message_code
        kwargs["message_params"] = message_params
    return kwargs


def apply_changes(db_task: Task, cached_task: Task | None, kwargs: dict) -> bool:
    incoming_status = kwargs.get("status")
    if incoming_status is not None:
        require_task_status_transition(db_task.status, str(incoming_status))
    if db_task.status in {"completed", "failed", "cancelled", "paused"} and incoming_status is None:
        return False
    cached_revision = int(cached_task.revision or 0) if cached_task else -1
    if cached_task is not None and cached_revision > int(db_task.revision or 0):
        for field_name in _MUTABLE_TASK_FIELDS:
            setattr(db_task, field_name, getattr(cached_task, field_name))
    if incoming_status is not None:
        kwargs["persistence_scope"] = task_persistence_scope(str(incoming_status))
        kwargs["lifecycle"] = task_lifecycle(str(incoming_status))
    for key, value in kwargs.items():
        setattr(db_task, key, value)
    if {"request_params", "result", "execution_spec", "checkpoint"} & kwargs.keys():
        db_task.primary_operation, db_task.summary_artifacts = summary_fields(
            db_task.type, db_task.request_params, db_task.result,
            execution_spec=db_task.execution_spec, checkpoint=db_task.checkpoint,
        )
    db_task.revision = max(int(db_task.revision or 0), cached_revision) + 1
    return True
