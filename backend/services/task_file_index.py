"""Durable ownership of private files and published names, scoped to one runtime."""
from contextlib import contextmanager, closing
import hashlib
import json
from pathlib import Path
import sqlite3
import threading
import uuid
import re

from loguru import logger

from backend.config import settings

from backend.services.task_paths import task_inputs_dir, download_receipt_path
from backend.models.translation_target_language import TranslationTargetLanguage, get_language_suffix

_SUBTITLE_SUFFIXES = tuple(get_language_suffix(lang) for lang in TranslationTargetLanguage) + ("_PR",)
output_lock = threading.RLock()


def index_path():
    return settings.USER_DATA_DIR / "task-files.sqlite3"


@contextmanager
def file_index():
    path = index_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    with output_lock, closing(sqlite3.connect(path, timeout=10)) as db, db:
        db.execute("BEGIN IMMEDIATE")
        if db.execute("PRAGMA user_version").fetchone()[0] == 0:
            db.execute("CREATE TABLE names (key TEXT PRIMARY KEY, path TEXT, normalized TEXT UNIQUE)")
            db.execute("CREATE TABLE owners (task TEXT, key TEXT, PRIMARY KEY(task, key))")
            db.execute("CREATE INDEX owners_by_key ON owners(key)")
            db.execute("CREATE TABLE private_files (task TEXT, path TEXT, size INTEGER, modified INTEGER,"
                       "PRIMARY KEY(task, path))")
            legacy = settings.USER_DATA_DIR / "output-paths.json"
            if legacy.is_file():
                for key, value in json.loads(legacy.read_text("utf-8")).items():
                    db.execute("INSERT OR IGNORE INTO names VALUES (?,?,?)", (key, value, value.casefold()))
                    # Old keys cannot be reversed. Keep their protection until an actual owner is known.
                    db.execute("INSERT OR IGNORE INTO owners VALUES ('',?)", (key,))
            db.execute("PRAGMA user_version=1")
        if db.execute("PRAGMA user_version").fetchone()[0] < 2:
            db.execute("CREATE TABLE download_dirs (task TEXT PRIMARY KEY, path TEXT UNIQUE, "
                       "identity TEXT, touched REAL, state TEXT, size INTEGER)")
            db.execute("PRAGMA user_version=2")
        if db.execute("PRAGMA user_version").fetchone()[0] < 3:
            db.execute("CREATE TABLE download_pins (task TEXT, folder TEXT, PRIMARY KEY(task,folder))")
            db.execute("PRAGMA user_version=3")
        yield db


def readable_name(name: str) -> str:
    name = re.sub(r'[<>:"/\\|?*\x00-\x1f]', '_', name).strip().rstrip(' .')
    name = re.sub(r' \[[0-9a-f]{12,32}\]', '', name)
    path = Path(name or 'download')
    stem = path.stem.rstrip(' .') or 'download'
    if re.fullmatch(r'(?i:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])', stem):
        stem = '_' + stem
    ending = next((stem[-len(s):] for s in _SUBTITLE_SUFFIXES if stem.upper().endswith(s.upper())), "")
    stem = stem[:-len(ending)] if ending else stem
    return stem[:130].rstrip(' .') + ending + path.suffix


def reserve_output(target: Path, task_id: str | None, step: str, *, numbered=False) -> Path:
    target = Path(target).resolve()
    target = target.with_name(readable_name(target.name))
    target.parent.mkdir(parents=True, exist_ok=True)
    key = hashlib.sha256(f'{task_id}|{step}|{target}'.encode()).hexdigest() if task_id else uuid.uuid4().hex
    with file_index() as db:
        previous = db.execute("SELECT path FROM names WHERE key=?", (key,)).fetchone()
        if previous:
            return Path(previous[0])
        candidate = target
        number = 1 if numbered else 0
        while True:
            if number:
                candidate = target.with_name(f'{target.stem} ({number}){target.suffix}')
            if not candidate.exists() and not db.execute(
                    "SELECT 1 FROM names WHERE normalized=?", (str(candidate).casefold(),)).fetchone():
                break
            number += 1
        db.execute("INSERT INTO names VALUES (?,?,?)", (key, str(candidate), str(candidate).casefold()))
        db.execute("INSERT INTO owners VALUES (?,?)", (task_id or "", key))
        return candidate


def remember_private(task_id: str, path: Path):
    stat = path.stat()
    with file_index() as db:
        db.execute("INSERT OR REPLACE INTO private_files VALUES (?,?,?,?)",
                   (task_id, str(path), stat.st_size, stat.st_mtime_ns))


def share_outputs(task_id: str, paths):
    with file_index() as db:
        for path in paths:
            db.execute("INSERT OR IGNORE INTO owners SELECT ?, key FROM names WHERE normalized=?",
                       (task_id, str(Path(path).resolve()).casefold()))


def _remove_private(task: str, filename: str, size: int, modified: int):
    path = Path(filename)
    if not path.exists():
        return
    if path.is_symlink() or not path.is_file() or path.resolve() != path.absolute():
        return
    snapshot = task_inputs_dir(task)
    receipt = download_receipt_path(task)
    if path != receipt and path.parent.parent != snapshot:
        return
    stat = path.stat()
    if (stat.st_size, stat.st_mtime_ns) != (size, modified):
        return
    # A retry owns its own durable receipt and pins the original staging
    # directory separately. Retired metadata can be removed independently.
    path.unlink()
    if path != receipt:
        for directory in (path.parent, snapshot):
            try:
                directory.rmdir()  # Never recurse into unknown files.
            except OSError:
                break


def release_tasks(task_ids, *, retained=False):
    """Only called after database commit. A crash or busy file is retried at startup."""
    if not index_path().is_file():
        return
    try:
        with file_index() as db:
            retiring = set(task_ids)
            if retained:
                known = {row[0] for row in db.execute("SELECT task FROM owners UNION SELECT task FROM private_files UNION SELECT task FROM download_pins")}
                retiring = known - retiring
            retiring.discard("")
            private = []
            for task in retiring:
                private.extend((task, *entry) for entry in db.execute(
                    "SELECT path, size, modified FROM private_files WHERE task=?", (task,)))
                db.execute("DELETE FROM download_pins WHERE task=?", (task,))
                keys = db.execute("SELECT key FROM owners WHERE task=?", (task,)).fetchall()
                db.execute("DELETE FROM owners WHERE task=?", (task,))
                db.executemany("DELETE FROM names WHERE key=? AND NOT EXISTS "
                               "(SELECT 1 FROM owners WHERE owners.key=names.key)", keys)
        # Slow files and directories never hold the path-reservation lock.
        removed = []
        for row in private:
            try:
                _remove_private(*row)
            except (OSError, KeyError, ValueError, TypeError):
                logger.warning("Deferred internal file cleanup for task {}", row[0])
            else:
                removed.append(row)
        if removed:
            with file_index() as db:
                db.executemany("DELETE FROM private_files WHERE task=? AND path=? AND size=? AND modified=?", removed)
    except (OSError, sqlite3.Error, ValueError) as exc:
        logger.warning("Task file maintenance deferred ({})", type(exc).__name__)
