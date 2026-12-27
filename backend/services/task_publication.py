"""Recover output commits made before the pipeline checkpoint reached SQLite."""

import json
from pathlib import Path

from backend.services.task_paths import task_inputs_dir
from backend.models.application_errors import ConflictError
from backend.services.task_assets import file_identity, verify_identity
from backend.services.task_file_index import remember_private, share_outputs
from backend.utils.atomic_files import write_json_atomic


def _receipt(task_id: str, step: str) -> Path:
    return task_inputs_dir(task_id) / "publication" / f"{step}.json"


def record_publication(
    task_id: str | None, step: str, pairs: list[tuple[Path, Path]]
) -> None:
    if not task_id:
        return
    files = [
        {**file_identity(stage), "path": str(target.resolve())}
        for stage, target in pairs
    ]
    path = _receipt(task_id, step)
    write_json_atomic(path, {"files": files})
    remember_private(task_id, path)


def published_files(task_id: str | None, step: str) -> list[Path]:
    if not task_id or not (path := _receipt(task_id, step)).is_file():
        return []
    files = json.loads(path.read_text("utf-8"))["files"]
    paths = [Path(entry["path"]) for entry in files]
    if not any(target.exists() for target in paths):
        return []
    try:
        for identity in files:
            verify_identity(identity)
    except ConflictError:
        # An old overwrite destination may still exist before the rename.
        if step == "alias":
            return []
        raise
    return paths


def inherit_publications(previous_id: str, task_id: str, steps: set[str]) -> None:
    for step in ("clip_export", "synthesize", "alias"):
        if ("synthesize" if step == "alias" else step) not in steps:
            continue
        paths = published_files(previous_id, step)
        if paths:
            record_publication(task_id, step, [(path, path) for path in paths])
            if step == "synthesize":
                share_outputs(task_id, paths)
