"""Temporary downloads have a separate lifetime from published task outputs."""

import json
import shutil
import sqlite3
import tempfile
import threading
import time
import uuid
from pathlib import Path

from loguru import logger

from backend.config import settings
from backend.services.task_paths import download_receipt_path
from backend.services.task_file_index import (
    file_index,
    index_path,
    release_tasks as release_index,
)

RESUME_SECONDS = 24 * 60 * 60
RESUME_BYTES = 2 * 1024**3
_guard = threading.RLock()


def _root():
    return (settings.TEMP_DIR / "downloads").resolve()


def _identity(path: Path):
    stat = path.stat()
    return f"{stat.st_dev}:{stat.st_ino}"


def _owned(path: Path, identity: str):
    return (
        path.parent == _root()
        and path.name.startswith("task-")
        and path.is_dir()
        and not path.is_symlink()
        and path.resolve() == path
        and _identity(path) == identity
    )


def download_work_dir(task_id: str | None) -> Path:
    task_id = task_id or uuid.uuid4().hex
    maintain_staging()
    with _guard, file_index() as db:
        previous = db.execute(
            "SELECT path,identity FROM download_dirs WHERE task=?", (task_id,)
        ).fetchone()
        if previous and _owned(Path(previous[0]), previous[1]):
            db.execute(
                "UPDATE download_dirs SET state='active',touched=? WHERE task=?",
                (time.time(), task_id),
            )
            return Path(previous[0])
        folder = _root()
        folder.mkdir(parents=True, exist_ok=True)
        path = Path(tempfile.mkdtemp(prefix="task-", dir=folder))
        db.execute(
            "INSERT OR REPLACE INTO download_dirs VALUES (?,?,?,?,?,?)",
            (task_id, str(path), _identity(path), time.time(), "active", 0),
        )
        return path


def pin_staging(task_id: str, moves):
    """A fork can still need unmoved files from a retired attempt."""
    sources = [Path(move["source"]) for move in moves if Path(move["source"]).is_file()]
    if not sources:
        return
    with _guard, file_index() as db:
        for (name,) in db.execute("SELECT path FROM download_dirs").fetchall():
            if any(source.is_relative_to(name) for source in sources):
                db.execute(
                    "INSERT OR IGNORE INTO download_pins VALUES (?,?)", (task_id, name)
                )


def _unpublished(task, folder):
    receipt = download_receipt_path(task)
    if not receipt.exists():
        return False
    for move in json.loads(receipt.read_text("utf-8"))["moves"]:
        source = Path(move["source"])
        if source.is_relative_to(folder) and source.is_file():
            return True
    return False


def _retire(row, *, cancelled=False):
    task, name, identity, *_ = row
    folder = Path(name)
    if _owned(folder, identity):
        with file_index() as db:
            pins = db.execute(
                "SELECT task FROM download_pins WHERE folder=?", (name,)
            ).fetchall()
        if (not cancelled and _unpublished(task, folder)) or any(
            _unpublished(other, folder) for (other,) in pins
        ):
            with file_index() as db:
                db.execute(
                    "UPDATE download_dirs SET state='publishing' WHERE task=?", (task,)
                )
            return
        # Only the fresh random directory recorded before handing it to the
        # downloader is owned. No globbing across the user's temporary folder.
        shutil.rmtree(folder)
    with file_index() as db:
        db.execute("DELETE FROM download_pins WHERE folder=?", (name,))
        db.execute(
            "DELETE FROM download_dirs WHERE task=? AND identity=?", (task, identity)
        )


def maintain_staging(
    task_ids=(),
    *,
    pause=False,
    restart=False,
    published=(),
    cancelled=False,
    retired=False,
):
    """Never evict active jobs or the remaining sources of an interrupted publication."""
    if not index_path().is_file():
        return
    try:
        with _guard:
            with file_index() as db:
                rows = db.execute(
                    "SELECT * FROM download_dirs ORDER BY touched DESC"
                ).fetchall()
            ids, now = set(task_ids), time.time()
            paused = []
            for row in rows:
                task, name, identity, touched, state, size = row
                folder = Path(name)
                completed = any(
                    Path(move["source"]).is_relative_to(folder) for move in published
                )
                if (
                    completed
                    or (restart and task not in ids)
                    or (not restart and task in ids and not pause)
                    or (retired and state == "publishing")
                ):
                    _retire(row, cancelled=cancelled and task in ids)
                    continue
                if (restart or (task in ids and pause)) and state == "active":
                    if not _owned(folder, identity):
                        _retire(row)
                        continue
                    size = sum(
                        path.stat().st_size
                        for path in folder.rglob("*")
                        if path.is_file() and not path.is_symlink()
                    )
                    touched = touched if restart else now
                    state = "paused"
                    with file_index() as db:
                        db.execute(
                            "UPDATE download_dirs SET state=?,size=?,touched=? WHERE task=?",
                            (state, size, touched, task),
                        )
                if state == "paused":
                    paused.append((touched, size, row))
            space = RESUME_BYTES
            for touched, size, row in sorted(paused, reverse=True):
                if now - touched > RESUME_SECONDS or size > space:
                    _retire(row)
                else:
                    space -= size
    except (OSError, sqlite3.Error, ValueError, KeyError, TypeError) as error:
        logger.warning(
            "Deferred download staging maintenance ({})", type(error).__name__
        )


def release_tasks(task_ids, *, retained=False, resumable=()):
    release_index(task_ids, retained=retained)
    maintain_staging(
        resumable if retained else task_ids, restart=retained, retired=True
    )
