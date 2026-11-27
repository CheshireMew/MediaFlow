"""Python-compatible wheel selection and metadata validation."""
import json
import sys
import zipfile
from email.parser import Parser
from pathlib import Path
from urllib.request import Request, urlopen

from packaging.specifiers import SpecifierSet
from packaging.version import InvalidVersion, Version

from backend.core.owned_work import check_work_control
from backend.core.task_control import TaskControlRequested

PYPI_YT_DLP_JSON_URL = "https://pypi.org/pypi/yt-dlp/json"

def fetch_latest_yt_dlp_wheel() -> dict[str, str | int]:
    return fetch_pypi_wheel(PYPI_YT_DLP_JSON_URL)

def fetch_pypi_wheel(url: str) -> dict[str, str | int]:
    request = Request(url, headers={"User-Agent": "MediaFlow setup"})
    try:
        check_work_control()
        with urlopen(request, timeout=10) as response:
            payload = json.loads(response.read().decode("utf-8"))
        check_work_control()
    except TaskControlRequested:
        raise
    except Exception as exc:
        raise RuntimeError(f"Failed to fetch yt-dlp release metadata: {exc}") from exc

    version = str(payload.get("info", {}).get("version") or "")
    # The latest release can require a newer Python than this application.
    # PyPI's project endpoint includes older releases; version endpoints do not.
    releases = [(version, payload.get("urls", []))]
    older = []
    for candidate, files in payload.get("releases", {}).items():
        try:
            parsed = Version(candidate)
        except InvalidVersion:
            continue
        if parsed.is_prerelease or parsed.is_devrelease or parsed >= Version(version):
            continue
        older.append((parsed, candidate, files))
    releases.extend((candidate, files) for _, candidate, files in sorted(older, reverse=True))
    for version, candidates in releases:
        release = compatible_pypi_wheel(version, candidates)
        if release:
            return release
    raise RuntimeError(
        f"No compatible download component for Python {sys.version.split()[0]} was found. "
        "The previous installation was kept; upgrade Python to use newer releases."
    )

def python_is_compatible(requirement: str | None) -> bool:
    return not requirement or SpecifierSet(requirement).contains(sys.version.split()[0])

def compatible_pypi_wheel(version: str, candidates: list) -> dict | None:
    for item in candidates:
        filename = str(item.get("filename") or "")
        if (
            filename.endswith(".whl") and item.get("packagetype") == "bdist_wheel"
            and not item.get("yanked")
            and python_is_compatible(item.get("requires_python"))
        ):
            sha256 = str(item.get("digests", {}).get("sha256") or "")
            if not sha256:
                raise RuntimeError("PyPI release metadata did not provide a SHA-256 digest")
            return {
                "version": version,
                "filename": filename,
                "url": str(item["url"]),
                "size": int(item.get("size") or 0),
                "sha256": sha256,
            }
    return None

def validate_wheel_python(wheel_path: Path) -> None:
    with zipfile.ZipFile(wheel_path) as wheel:
        metadata_path = next(name for name in wheel.namelist() if name.endswith(".dist-info/METADATA"))
        metadata = Parser().parsestr(wheel.read(metadata_path).decode("utf-8"))
    requirement = metadata.get("Requires-Python")
    if not python_is_compatible(requirement):
        raise RuntimeError(
            f"{wheel_path.name} requires Python {requirement}; "
            f"MediaFlow is running Python {sys.version.split()[0]}. "
            "The previous installation was kept."
        )
