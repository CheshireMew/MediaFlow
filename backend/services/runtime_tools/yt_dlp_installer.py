"""Install yt-dlp and its matching EJS wheel in one transaction."""
import re
import shutil
import threading
import uuid
import zipfile
from importlib import import_module
from pathlib import Path, PurePosixPath

from backend.config import settings
from backend.core.owned_work import check_work_control
from backend.services.runtime_tools import downloads, provenance, pypi
from backend.services.storage_policy import managed_storage_run

_yt_dlp_install_lock = threading.Lock()

class YtDlpInstaller:
    def install(self) -> dict[str, str | None]:
        previous_version = self.get_yt_dlp_version()
        release = pypi.fetch_latest_yt_dlp_wheel()
        wheel_path = settings.TOOL_DOWNLOAD_DIR / release["filename"]
        with _yt_dlp_install_lock, managed_storage_run(
            producer_id="runtime-tool",
            root=settings.TOOL_DIR,
            peak_bytes=max(int(release["size"]) * 3, 32 * 1024 * 1024),
            reuse_identity=f"pypi:yt-dlp@{release['version']}#{release['sha256']}",
            artifact_classes=("cache", "truth", "evidence", "temporary"),
        ):
            wheel_path.parent.mkdir(parents=True, exist_ok=True)
            downloads.download_with_resume(
                str(release["url"]),
                wheel_path,
                expected_size=int(release["size"]),
                expected_sha256=str(release["sha256"]),
            )
            ejs_wheel = self.download_matching_ejs(wheel_path)
            self.install_wheel(
                wheel_path,
                version=str(release["version"]),
                source_url=str(release["url"]),
                sha256=str(release["sha256"]),
                ejs_wheel_path=ejs_wheel,
            )

        return {
            "status": "success",
            "message": "Installed the newest yt-dlp compatible with this Python runtime. Restart MediaFlow before parsing or downloading again.",
            "previous_version": previous_version,
            "current_version": str(release["version"]),
        }

    def download_matching_ejs(self, wheel_path: Path) -> Path:
        with zipfile.ZipFile(wheel_path) as wheel:
            metadata_path = next(name for name in wheel.namelist() if name.endswith(".dist-info/METADATA"))
            metadata = wheel.read(metadata_path).decode("utf-8")
        match = re.search(r"(?im)^Requires-Dist:\s*yt-dlp-ejs\s*==\s*([\w.]+)", metadata)
        if not match:
            raise RuntimeError("yt-dlp wheel does not specify a supported EJS version; previous installation was kept")
        release = pypi.fetch_pypi_wheel(f"https://pypi.org/pypi/yt-dlp-ejs/{match[1]}/json")
        ejs_path = settings.TOOL_DOWNLOAD_DIR / str(release["filename"])
        downloads.download_with_resume(str(release["url"]), ejs_path,
                                   expected_size=int(release["size"]),
                                   expected_sha256=str(release["sha256"]))
        return ejs_path

    @staticmethod
    def install_wheel(
        wheel_path: Path,
        *,
        version: str,
        source_url: str,
        sha256: str,
        ejs_wheel_path: Path | None = None,
    ) -> None:
        # Validate both wheels before touching the currently installed packages.
        pypi.validate_wheel_python(wheel_path)
        if ejs_wheel_path is not None:
            pypi.validate_wheel_python(ejs_wheel_path)
        target = settings.PYTHON_TOOL_PACKAGES_DIR
        target.mkdir(parents=True, exist_ok=True)
        transaction_root = settings.TOOL_DIR / ".install-staging" / f"yt-dlp-{uuid.uuid4().hex}"
        staged_root = transaction_root / "new"
        previous_root = transaction_root / "previous"
        staged_root.mkdir(parents=True, exist_ok=False)
        previous_root.mkdir(parents=True, exist_ok=False)

        installed_entries: list[Path] = []
        previous_entries: list[tuple[Path, Path]] = []
        try:
            wheel_packages = [(wheel_path, "yt_dlp")]
            if ejs_wheel_path is not None:
                wheel_packages.append((ejs_wheel_path, "yt_dlp_ejs"))
            staged_entries = []
            for source_wheel, package_name in wheel_packages:
                with zipfile.ZipFile(source_wheel) as wheel:
                    for member in wheel.infolist():
                        check_work_control()
                        relative = PurePosixPath(member.filename)
                        if relative.is_absolute() or ".." in relative.parts or not relative.parts:
                            raise RuntimeError(f"Unsafe wheel member: {member.filename}")
                        top_level = relative.parts[0]
                        if not (top_level == package_name or (
                            top_level.startswith(f"{package_name}-") and top_level.endswith(".dist-info")
                        )):
                            continue
                        destination = staged_root.joinpath(*relative.parts)
                        if member.is_dir():
                            destination.mkdir(parents=True, exist_ok=True)
                            continue
                        destination.parent.mkdir(parents=True, exist_ok=True)
                        with wheel.open(member) as source, destination.open("wb") as output:
                            shutil.copyfileobj(source, output)
                package_dir = staged_root / package_name
                metadata_dirs = list(staged_root.glob(f"{package_name}-*.dist-info"))
                if not (package_dir / "__init__.py").is_file() or len(metadata_dirs) != 1:
                    raise RuntimeError(f"The {package_name} wheel is incomplete")
                staged_entries.extend([package_dir, *metadata_dirs])

            stale_entries = []
            for _, package_name in wheel_packages:
                stale_entries.extend([*target.glob(package_name), *target.glob(f"{package_name}-*.dist-info")])
            for stale in stale_entries:
                check_work_control()
                backup = previous_root / stale.name
                stale.replace(backup)
                previous_entries.append((stale, backup))

            for staged in staged_entries:
                check_work_control()
                destination = target / staged.name
                staged.replace(destination)
                installed_entries.append(destination)

            provenance.record(
                tool_id="yt-dlp",
                version=version,
                source_url=source_url,
                sha256=sha256,
            )
        except BaseException:
            for installed in installed_entries:
                if installed.is_dir():
                    shutil.rmtree(installed, ignore_errors=True)
                else:
                    installed.unlink(missing_ok=True)
            for original, backup in reversed(previous_entries):
                if backup.exists():
                    backup.replace(original)
            raise
        finally:
            shutil.rmtree(transaction_root, ignore_errors=True)

    @staticmethod
    def get_yt_dlp_version() -> str | None:
        try:
            yt_dlp = import_module("yt_dlp")
            version = getattr(getattr(yt_dlp, "version", None), "__version__", None)
            if version:
                return str(version)
        except Exception:
            return None
        return None
