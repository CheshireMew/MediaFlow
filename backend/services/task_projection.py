from __future__ import annotations

from typing import Any

from pydantic import ValidationError

from backend.contracts import pipeline_step_operation
from backend.models.media_contracts import MediaReference, TaskArtifact
from backend.services.media_extensions import media_kind_from_extension

REF_KEY_ROLES: dict[str, str] = {
    "audio_ref": "input",
    "video_ref": "input",
    "subtitle_ref": "input",
    "srt_ref": "input",
    "context_ref": "context",
}


def primary_operation(task_type: str, request_params: dict[str, Any] | None) -> str:
    if task_type != "pipeline":
        return task_type

    steps = request_params.get("steps") if isinstance(request_params, dict) else None
    if not isinstance(steps, list) or not steps:
        return task_type

    first_step = steps[0]
    if not isinstance(first_step, dict):
        return task_type

    step_name = first_step.get("step_name")
    if not isinstance(step_name, str):
        return task_type

    try:
        return pipeline_step_operation(step_name)
    except KeyError:
        return task_type


def _media_kind_from_ref(ref: MediaReference, fallback_key: str | None = None) -> str:
    media_kind = (ref.media_kind or "").lower()
    if media_kind in {"video", "audio", "subtitle", "image"}:
        return media_kind

    mime_type = (ref.type or "").lower()
    if mime_type.startswith("video/"):
        return "video"
    if mime_type.startswith("audio/"):
        return "audio"
    if "subrip" in mime_type or "subtitle" in mime_type:
        return "subtitle"
    if mime_type.startswith("image/"):
        return "image"

    media_kind_from_path = media_kind_from_extension(ref.path)
    if media_kind_from_path:
        return media_kind_from_path

    if fallback_key:
        if "audio" in fallback_key:
            return "audio"
        if "subtitle" in fallback_key or fallback_key == "srt_ref":
            return "subtitle"
        if "video" in fallback_key:
            return "video"

    return "file"


def _media_ref(value: Any) -> MediaReference | None:
    if isinstance(value, MediaReference):
        return value
    if isinstance(value, dict):
        try:
            return MediaReference.model_validate(value)
        except ValidationError:
            return None
    return None


def _append_ref_artifact(
    artifacts: list[TaskArtifact],
    seen: set[tuple[str, str, str]],
    *,
    key: str,
    value: Any,
    default_role: str,
) -> None:
    ref = _media_ref(value)
    if ref is None:
        return

    kind = _media_kind_from_ref(ref, key)
    role = default_role
    ref = ref.model_copy(update={"role": role})
    dedupe_key = (kind, role, ref.path)
    if dedupe_key in seen:
        return
    seen.add(dedupe_key)
    artifacts.append(TaskArtifact(kind=kind, role=role, ref=ref))


def _walk_request_refs(payload: Any, artifacts: list[TaskArtifact], seen: set[tuple[str, str, str]]) -> None:
    if not isinstance(payload, dict):
        return

    for key, value in payload.items():
        if key in REF_KEY_ROLES:
            _append_ref_artifact(
                artifacts,
                seen,
                key=key,
                value=value,
                default_role=REF_KEY_ROLES[key],
            )
        elif isinstance(value, dict):
            _walk_request_refs(value, artifacts, seen)
        elif key == "steps" and isinstance(value, list):
            # Pipeline steps are the only request list that can contain media
            # references. Subtitle/clip segment arrays are intentionally not
            # traversed: they can contain tens of thousands of rows and never
            # carry canonical media references.
            for item in value:
                _walk_request_refs(item, artifacts, seen)


def _walk_result_refs(payload: Any, artifacts: list[TaskArtifact], seen: set[tuple[str, str, str]]) -> None:
    if not isinstance(payload, dict):
        return

    result_artifacts = payload.get("artifacts")
    if not isinstance(result_artifacts, list):
        return
    for value in result_artifacts:
        try:
            artifact = TaskArtifact.model_validate(value)
        except ValidationError:
            continue
        dedupe_key = (artifact.kind, artifact.role, artifact.ref.path)
        if dedupe_key in seen:
            continue
        seen.add(dedupe_key)
        artifacts.append(artifact)


def task_artifacts(
    *,
    request_params: dict[str, Any] | None,
    result: dict[str, Any] | None,
    execution_spec: dict | None = None,
    checkpoint: dict | None = None,
) -> list[TaskArtifact]:
    artifacts: list[TaskArtifact] = []
    seen: set[tuple[str, str, str]] = set()
    _walk_request_refs(request_params, artifacts, seen)
    versions = {ref["path"]: ref for step in (execution_spec or {}).get("request", {}).get("steps", [])
                for key in ("video_ref", "audio_ref")
                if (ref := step.get("params", {}).get(key)) and ref.get("file_version")}
    for item in artifacts:
        if item.ref.path in versions:
            source = versions[item.ref.path]
            item.ref = item.ref.model_copy(update={"size": source["size"], "file_version": source["file_version"]})
    _walk_result_refs(result, artifacts, seen)
    if checkpoint and not result:
        _walk_result_refs({"artifacts": [item for item in checkpoint.get("artifacts", [])
                                         if item.get("role") == "output"]}, artifacts, seen)
    return artifacts


def summary_fields(task_type: str, request_params: dict | None, result: dict | None = None,
                   *, execution_spec: dict | None = None, checkpoint: dict | None = None) -> tuple[str, list[dict]]:
    """Build the same operation and media summary for new, updated and legacy tasks."""
    artifacts = task_artifacts(
        request_params=request_params, result=result, execution_spec=execution_spec, checkpoint=checkpoint,
    )
    return primary_operation(task_type, request_params), [item.model_dump(mode="json") for item in artifacts]
