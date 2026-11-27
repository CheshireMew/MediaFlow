"""Persistence of installed-tool identities."""
import json

from backend.config import settings
from backend.utils.atomic_files import write_json_atomic


def record(*, tool_id: str, version: str, source_url: str, sha256: str) -> None:
    write_json_atomic(settings.USER_DATA_DIR / "tool-provenance" / f"{tool_id}.json", {
        "tool_id": tool_id, "version": version, "source_url": source_url, "sha256": sha256,
    })


def matches(*, tool_id: str, version: str, source_url: str) -> bool:
    target = settings.USER_DATA_DIR / "tool-provenance" / f"{tool_id}.json"
    try:
        payload = json.loads(target.read_text(encoding="utf-8"))
    except (OSError, ValueError, TypeError):
        return False
    return (
        payload.get("tool_id") == tool_id
        and payload.get("version") == version
        and payload.get("source_url") == source_url
        and isinstance(payload.get("sha256"), str)
        and len(payload["sha256"]) == 64
    )
