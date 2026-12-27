"""Only inputs recorded by the preview writer can be removed after an interruption."""
import json
from pathlib import Path
import re

from backend.utils.atomic_files import write_json_atomic

MARKER = ".mediaflow-preview.json"


def _identity(path: Path):
    stat = path.stat()
    return {"name": path.name, "file": stat.st_ino, "size": stat.st_size, "mtime": stat.st_mtime_ns}


def mark_input(path: Path):
    write_json_atomic(path.parent / MARKER, {"producer": "watermark-preview-v1", "input": _identity(path)})


def owned_input(folder: Path) -> Path | None:
    try:
        marker = folder / MARKER
        if (not folder.name.startswith("watermark-preview-") or folder.resolve() != folder.absolute()
                or marker.is_symlink() or not marker.is_file()):
            return None
        data = json.loads(marker.read_text("utf-8"))
        name = data["input"]["name"]
        if data["producer"] != "watermark-preview-v1" or not re.fullmatch(r"input(?:\.[a-z0-9]{1,15})?", name):
            return None
        path = folder / name
        if path.is_file() and not path.is_symlink() and _identity(path) == data["input"]:
            return path
    except (ValueError, TypeError, KeyError, OSError):
        pass
    return None


def remove_input(path: Path):
    if owned_input(path.parent) != path:
        raise RuntimeError("Watermark input has changed")
    path.unlink()
    (path.parent / MARKER).unlink()
    if not any(path.parent.iterdir()):
        path.parent.rmdir()
