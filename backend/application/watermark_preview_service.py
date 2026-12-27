import base64
import shutil
import tempfile
import time
import json
import uuid
import threading
from pathlib import Path
from typing import BinaryIO, TypedDict

from PIL import Image
from loguru import logger

from backend.config import settings
from backend.services.video.watermark_processor import WatermarkProcessor
from backend.services.preview_temp import mark_input, remove_input
from backend.utils.atomic_files import write_json_atomic

_selection_lock = threading.Lock()
_last_selection = None


class WatermarkPreview(TypedDict):
    png_path: str
    data_url: str
    width: int
    height: int


def _watermark_dir() -> Path:
    path = settings.USER_DATA_DIR / "watermarks"
    path.mkdir(parents=True, exist_ok=True)
    return path


def _latest_watermark_path() -> Path:
    root = _watermark_dir()
    marker = root / "latest.json"
    if not marker.is_file():
        return root / "latest.png"
    name = json.loads(marker.read_text("utf-8"))["image"]
    if Path(name).name != name or Path(name).suffix != ".png" or not (root / name).is_file():
        raise ValueError("Selected watermark is missing")
    return root / name


def _read_preview(path: Path) -> WatermarkPreview:
    with Image.open(path) as image:
        width, height = image.size

    with path.open("rb") as preview_file:
        encoded = base64.b64encode(preview_file.read()).decode("utf-8")

    return {
        "png_path": str(path),
        "data_url": f"data:image/png;base64,{encoded}",
        "width": width,
        "height": height,
    }


def save_watermark_preview(filename: str | None, stream: BinaryIO) -> WatermarkPreview:
    global _last_selection
    token = uuid.uuid4().hex
    with _selection_lock:
        _last_selection = token
    source_suffix = Path(filename or "").suffix
    suffix = source_suffix if source_suffix.isascii() and len(source_suffix) <= 16 else ""
    temp_dir = Path(tempfile.mkdtemp(prefix="watermark-preview-", dir=settings.TEMP_DIR))
    temp_input_path = temp_dir / f"input{suffix.lower()}"
    persistent_path = _watermark_dir() / f"{token}.png"

    with temp_input_path.open("wb") as buffer:
        shutil.copyfileobj(stream, buffer)
    mark_input(temp_input_path)

    try:
        png_path = Path(WatermarkProcessor.process_watermark(str(temp_input_path)))
        shutil.move(str(png_path), persistent_path)
        preview = _read_preview(persistent_path)
        with _selection_lock:
            if token == _last_selection:
                write_json_atomic(_watermark_dir() / "latest.json", {"image": persistent_path.name})
        return preview
    finally:
        time.sleep(0.2)
        try:
            remove_input(temp_input_path)
        except Exception as exc:
            logger.warning(f"[Preview] Failed to delete temp input: {exc}")


def get_latest_watermark_preview() -> WatermarkPreview | None:
    persistent_path = _latest_watermark_path()
    if not persistent_path.exists():
        return None

    return _read_preview(persistent_path)
