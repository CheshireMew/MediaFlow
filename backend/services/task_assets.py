"""Task-owned input snapshots, input identity and versioned output paths."""
import hashlib
from pathlib import Path

from backend.models.application_errors import ConflictError
from backend.utils.atomic_files import copy_atomic


def file_identity(path: str | Path, *, content: bool = False) -> dict:
    path = Path(path).resolve()
    stat = path.stat()
    identity = {"path": str(path), "size": stat.st_size, "mtime_ns": stat.st_mtime_ns}
    if content:
        digest = hashlib.sha256()
        with path.open("rb") as handle:
            for chunk in iter(lambda: handle.read(1024 * 1024), b""):
                digest.update(chunk)
        identity["sha256"] = digest.hexdigest()
    return identity


def verify_identity(identity: dict) -> None:
    try:
        current = file_identity(identity["path"], content="sha256" in identity)
    except OSError as exc:
        raise ConflictError("A task input or checkpoint file is missing", code="task_input_changed",
                            details={"path": identity["path"]}) from exc
    fields = ("size", "sha256") if "sha256" in identity else ("size", "mtime_ns")
    if any(current[key] != identity[key] for key in fields):
        raise ConflictError("A task input or checkpoint file changed; start a new task to use the new version",
                            code="task_input_changed", details={"path": identity["path"]})


def logical_output_path(target: str | Path) -> Path:
    target = Path(target)
    if len(target.parents) > 3 and target.parents[2].name == ".mediaflow-tasks":
        return target.parents[3] / target.name
    return target


def task_output_path(target: str | Path, task_id: str | None, step: str) -> Path:
    target = logical_output_path(target)
    if not task_id:
        return target
    # Task IDs are generated UUIDs; avoid interpreting external path syntax.
    identity = hashlib.sha256(task_id.encode()).hexdigest()[:24]
    return target.parent / ".mediaflow-tasks" / identity / step / target.name


def publish_subtitle_alias(path: str | Path) -> None:
    """Keep adjacent subtitle discovery while retaining the task's own output."""
    path = Path(path)
    target = logical_output_path(path)
    if target != path:
        copy_atomic(path, target, allow_empty=True)
