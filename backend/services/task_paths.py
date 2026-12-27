"""Stable locations used by preparation, recovery and retirement of task files."""
import hashlib
from pathlib import Path

from backend.config import settings


def _task_key(task_id: str) -> str:
    return hashlib.sha256(task_id.encode()).hexdigest()


def task_inputs_dir(task_id: str) -> Path:
    return settings.USER_DATA_DIR.resolve() / "task-inputs" / _task_key(task_id)[:24]


def download_receipt_path(task_id: str) -> Path:
    return settings.USER_DATA_DIR.resolve() / "download-results" / (_task_key(task_id) + ".json")
