"""Task-owned input snapshots, input identity and versioned output paths."""
import hashlib
from pathlib import Path

from backend.models.application_errors import ConflictError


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
    from backend.config import settings
    from backend.services.workspace_outputs import reserve_output
    target = logical_output_path(target)
    if step in {"download", "transcribe", "translate"}:
        target = settings.WORKSPACE_DIR / target.name
    return reserve_output(target, task_id, step, numbered=step == "synthesize" and bool(task_id))
