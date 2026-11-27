"""Resumable, cancellable runtime-tool downloads with size and hash checks."""
import hashlib
from pathlib import Path
from urllib.error import URLError
from urllib.request import Request, urlopen

from backend.core.owned_work import check_work_control


def download_with_resume(
    url: str,
    destination: Path,
    expected_size: int,
    expected_sha256: str | None = None,
) -> None:
    for attempt in range(1, 8):
        check_work_control()
        current_size = destination.stat().st_size if destination.exists() else 0
        if expected_size > 0 and current_size == expected_size:
            if not expected_sha256 or sha256_file(destination) == expected_sha256:
                return
            destination.unlink()
            current_size = 0
        if expected_size > 0 and current_size > expected_size:
            destination.unlink()
            current_size = 0

        headers = {"User-Agent": "MediaFlow setup"}
        if current_size > 0:
            headers["Range"] = f"bytes={current_size}-"

        request = Request(url, headers=headers)
        try:
            with urlopen(request, timeout=10) as response:
                status = getattr(response, "status", 200)
                if current_size > 0 and status != 206:
                    current_size = 0
                    destination.unlink(missing_ok=True)
                mode = "ab" if current_size > 0 and status == 206 else "wb"
                with destination.open(mode) as output:
                    while True:
                        check_work_control()
                        chunk = getattr(response, "read1", response.read)(64 * 1024)
                        check_work_control()
                        if not chunk:
                            break
                        output.write(chunk)
                        current_size += len(chunk)
        except (TimeoutError, URLError, OSError) as exc:
            if attempt == 7:
                raise RuntimeError(f"Failed to download managed runtime tool: {exc}") from exc
            continue

    final_size = destination.stat().st_size if destination.exists() else 0
    if expected_size > 0 and final_size != expected_size:
        raise RuntimeError(
            f"Downloaded managed runtime tool is incomplete: {final_size} / {expected_size}"
        )
    if expected_sha256:
        actual_sha256 = sha256_file(destination)
        if actual_sha256 != expected_sha256:
            raise RuntimeError(
                f"Downloaded archive checksum mismatch: {actual_sha256} != {expected_sha256}"
            )

def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            check_work_control()
            digest.update(chunk)
    return digest.hexdigest()
