"""Task-owned input snapshots, input identity and versioned output paths."""
import hashlib
from pathlib import Path

from backend.models.application_errors import ConflictError


def media_version(path: str | Path) -> str:
    stat = Path(path).stat()
    return f"{stat.st_size}:{stat.st_mtime_ns}"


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
    elif stat.st_ino:
        identity["file_id"] = stat.st_ino
    return identity


def verify_identity(identity: dict) -> None:
    try:
        current = file_identity(identity["path"], content="sha256" in identity)
    except OSError as exc:
        raise ConflictError("A task input or checkpoint file is missing", code="task_input_changed",
                            details={"path": identity["path"]}) from exc
    fields = ("size", "sha256") if "sha256" in identity else ("size", "mtime_ns")
    if "file_id" in identity:
        fields += ("file_id",)
    if any(current.get(key) != identity[key] for key in fields):
        raise ConflictError("A task input or checkpoint file changed; start a new task to use the new version",
                            code="task_input_changed", details={"path": identity["path"]})


def checkpoint_identities(previous: dict | None, references: dict[str, bool]) -> list[dict]:
    """Never re-baseline an earlier output while checkpointing another step."""
    saved = {Path(item["path"]): item for item in (previous or {}).get("artifact_identities", [])}
    for path, content in references.items():
        resolved = Path(path).resolve()
        if resolved in saved:
            continue
        if not resolved.is_file() or resolved.stat().st_size <= 0:
            raise ConflictError("Cannot checkpoint a missing or empty task output",
                                code="task_input_changed", details={"path": str(resolved)})
        saved[resolved] = file_identity(resolved, content=content)
    return list(saved.values())


def verify_task_outputs(artifacts, checkpoint: dict | None) -> None:
    saved = {Path(item["path"]): item for item in (checkpoint or {}).get("artifact_identities", [])}
    for artifact in artifacts:
        if artifact.role != "output":
            continue
        path = Path(artifact.ref.path).resolve()
        if not path.is_file() or path.stat().st_size <= 0:
            label = "Downloaded" if artifact.producer_step == "download" else "Task"
            raise RuntimeError(f"{label} output is missing or empty: {path}")
        if path in saved:
            verify_identity(saved[path])


def logical_output_path(target: str | Path) -> Path:
    target = Path(target)
    if len(target.parents) > 3 and target.parents[2].name == ".mediaflow-tasks":
        return target.parents[3] / target.name
    return target


def task_output_path(target: str | Path, task_id: str | None, step: str) -> Path:
    from backend.config import settings
    from backend.services.task_file_index import reserve_output
    target = logical_output_path(target)
    if step in {"download", "transcribe", "translate"}:
        target = settings.WORKSPACE_DIR / target.name
    return reserve_output(target, task_id, step, numbered=step == "synthesize" and bool(task_id))
