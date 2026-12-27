from __future__ import annotations

import os
from pathlib import Path
from typing import Optional

from backend.models.media_contracts import MediaReference


def create_media_ref(
    file_path: Optional[str],
    media_type: Optional[str] = None,
    *,
    role: Optional[str] = None,
    origin: str = "task",
    source_path: str | None = None,
) -> Optional[MediaReference]:
    if not file_path or not isinstance(file_path, str):
        return None

    media_kind = "unknown"
    if media_type:
        if media_type.startswith("video"):
            media_kind = "video"
        elif media_type.startswith("audio"):
            media_kind = "audio"
        elif "subrip" in media_type:
            media_kind = "subtitle"
        elif media_type.startswith("image"):
            media_kind = "image"

    version = {}
    if media_kind in {"video", "audio", "subtitle"}:
        try:
            stat = Path(file_path).stat()
            version = {"size": stat.st_size, "file_version": f"{stat.st_size}:{stat.st_mtime_ns}"}
        except OSError:
            pass
    return MediaReference(
        **version,
        path=file_path,
        name=os.path.basename(file_path),
        type=media_type,
        media_kind=media_kind,
        role=role,
        origin=origin,
        source_path=source_path,
    )
