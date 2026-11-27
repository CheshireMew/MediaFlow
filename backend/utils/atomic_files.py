"""Publish complete owned files without truncating the last valid target."""
import json
import os
import shutil
import uuid
from contextlib import contextmanager
from pathlib import Path

from loguru import logger

from backend.core.owned_work import check_work_control


def staging_path(target: str | Path) -> Path:
    target = Path(target)
    target.parent.mkdir(parents=True, exist_ok=True)
    return target.with_name(f".{target.stem}.{uuid.uuid4().hex}.partial{target.suffix}")


def publish_file(staged: Path, target: str | Path, *, allow_empty=False, checkpoint=check_work_control) -> Path:
    target = Path(target)
    if not staged.is_file() or (not allow_empty and staged.stat().st_size == 0):
        raise RuntimeError(f"Output is empty or missing: {staged}")
    with staged.open("r+b") as handle:
        os.fsync(handle.fileno())
    if checkpoint is not None:
        checkpoint()
    os.replace(staged, target)
    return target


@contextmanager
def atomic_output(target: str | Path, *, allow_empty=False, checkpoint=check_work_control):
    """Stage a complete output and always clean unpublished temporary data."""
    staged = staging_path(target)
    try:
        yield staged
        publish_file(staged, target, allow_empty=allow_empty, checkpoint=checkpoint)
    finally:
        try:
            staged.unlink(missing_ok=True)
        except OSError as exc:
            logger.warning("Failed to remove unpublished temporary file {}: {}", staged, exc)


def write_text_atomic(target: str | Path, content: str, *, encoding="utf-8", checkpoint=check_work_control) -> str:
    # Empty subtitles and empty workspace journals are valid complete files.
    with atomic_output(target, allow_empty=True, checkpoint=checkpoint) as staged:
        with staged.open("x", encoding=encoding) as handle:
            handle.write(content)
    return str(target)


def write_bytes_atomic(target: str | Path, content: bytes, *, checkpoint=check_work_control) -> str:
    with atomic_output(target, allow_empty=True, checkpoint=checkpoint) as staged:
        with staged.open("xb") as handle:
            handle.write(content)
    return str(target)


def write_json_atomic(target: str | Path, payload, *, checkpoint=check_work_control) -> str:
    return write_text_atomic(target, json.dumps(payload, ensure_ascii=False, indent=2) + "\n", checkpoint=checkpoint)


def copy_atomic(source: str | Path, target: str | Path, *, allow_empty=False) -> str:
    with atomic_output(target, allow_empty=allow_empty) as staged:
        shutil.copyfile(source, staged)
    return str(target)
