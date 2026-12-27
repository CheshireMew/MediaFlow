"""Verified standalone Whisper installation and settings commit."""
import shutil
import threading
import uuid
from pathlib import Path

from backend.config import settings
from backend.core.owned_work import check_work_control
from backend.models.settings_contracts import UserPreferencesPatch
from backend.services.runtime_tool_readiness import (
    validate_faster_whisper_cli, remember_verified_cli,
    validation_model,
)
from backend.services.runtime_tools import downloads, provenance
from backend.services.storage_policy import managed_storage_run, record_storage_reuse
from backend.utils.atomic_files import write_text_atomic
from backend.utils.owned_process import run_process

FASTER_WHISPER_CLI_VERSION = "r245.4"
FASTER_WHISPER_CLI_ARCHIVE = "Faster-Whisper-XXL_r245.4_windows.7z"
FASTER_WHISPER_CLI_URL = (
    "https://github.com/Purfview/whisper-standalone-win/releases/download/"
    f"Faster-Whisper-XXL/{FASTER_WHISPER_CLI_ARCHIVE}"
)
FASTER_WHISPER_CLI_SIZE = 1_424_256_246

_faster_whisper_cli_install_lock = threading.Lock()

class FasterWhisperCliInstaller:
    def __init__(self, settings_manager):
        self._settings_manager = settings_manager

    def install(self) -> dict[str, str | None]:
        target_dir = settings.TOOL_DIR / "Faster-Whisper-XXL"
        cli_path = target_dir / "faster-whisper-xxl.exe"
        archive_path = settings.TOOL_DOWNLOAD_DIR / FASTER_WHISPER_CLI_ARCHIVE

        with _faster_whisper_cli_install_lock:
            model = validation_model()
            if cli_path.exists() and provenance.matches(
                tool_id="faster-whisper-xxl",
                version=FASTER_WHISPER_CLI_VERSION,
                source_url=FASTER_WHISPER_CLI_URL,
            ):
                probe_root = settings.TOOL_DIR / ".install-staging" / f"verify-{uuid.uuid4().hex}"
                with managed_storage_run(
                    producer_id="runtime-tool", root=settings.TOOL_DIR, peak_bytes=1024 * 1024,
                    reuse_identity=f"cli-readiness:{FASTER_WHISPER_CLI_VERSION}",
                    artifact_classes=("temporary", "evidence"),
                ):
                    try:
                        validate_faster_whisper_cli(cli_path, probe_root, model)
                        remember_verified_cli(cli_path)
                    finally:
                        shutil.rmtree(probe_root, ignore_errors=True)
                record_storage_reuse(
                    producer_id="runtime-tool",
                    root=cli_path.parent,
                    reuse_identity=f"github:faster-whisper-xxl@{FASTER_WHISPER_CLI_VERSION}",
                    artifact_classes=("cache", "truth", "evidence", "temporary"),
                )
                return self._save_path(
                    cli_path,
                    "Faster-Whisper CLI is already installed.",
                )

            with managed_storage_run(
                producer_id="runtime-tool",
                root=settings.TOOL_DIR,
                peak_bytes=4 * 1024 * 1024 * 1024,
                reuse_identity=f"github:faster-whisper-xxl@{FASTER_WHISPER_CLI_VERSION}",
                artifact_classes=("cache", "truth", "evidence", "temporary"),
            ):
                archive_path.parent.mkdir(parents=True, exist_ok=True)
                downloads.download_with_resume(
                    FASTER_WHISPER_CLI_URL,
                    archive_path,
                    expected_size=FASTER_WHISPER_CLI_SIZE,
                )
                result = self.install_archive(
                    archive_path=archive_path,
                    target_dir=target_dir,
                    model=model,
                    commit=lambda path: self._save_path(path,
                        "Faster-Whisper CLI installed and verified on CPU." if model is not None
                        else "Faster-Whisper CLI installed and startup verified. Models are prepared on first use."),
                )
            return result

    def _save_path(
        self,
        cli_path: Path,
        message: str,
    ) -> dict[str, str | None]:
        check_work_control()
        self._settings_manager.patch_preferences(
            UserPreferencesPatch(faster_whisper_cli_path=str(cli_path))
        )
        settings.FASTER_WHISPER_CLI_PATH = str(cli_path)
        return {
            "status": "success",
            "message": message,
            "cli_path": str(cli_path),
            "version": FASTER_WHISPER_CLI_VERSION,
        }

    @staticmethod
    def install_archive(*, archive_path: Path, target_dir: Path, model: Path | None = None, commit=None):
        model = model or validation_model()
        transaction_root = settings.TOOL_DIR / ".install-staging" / f"faster-whisper-{uuid.uuid4().hex}"
        transaction_root.mkdir(parents=True, exist_ok=False)
        staged_target = transaction_root / target_dir.name
        previous_target = transaction_root / "previous-install"
        moved_previous = False
        moved_new = False
        committed = False
        provenance_path = settings.USER_DATA_DIR / "tool-provenance" / "faster-whisper-xxl.json"
        previous_provenance = provenance_path.read_text(encoding="utf-8") if provenance_path.is_file() else None
        provenance_written = False
        previous_cli_setting = settings.FASTER_WHISPER_CLI_PATH
        try:
            result = run_process(
                ["tar", "-xf", str(archive_path), "-C", str(transaction_root)],
                capture_output=True,
                text=True,
                timeout=900,
                check=False,
            )
            if result.returncode != 0:
                detail = (result.stderr or result.stdout or "tar extraction failed").strip()
                raise RuntimeError(detail)

            staged_cli = staged_target / "faster-whisper-xxl.exe"
            if not staged_cli.is_file():
                raise RuntimeError(
                    f"Faster-Whisper CLI executable was not found in the staged archive: {staged_cli}"
                )

            validate_faster_whisper_cli(staged_cli, transaction_root / "staged-verification", model)

            check_work_control()
            target_dir.parent.mkdir(parents=True, exist_ok=True)
            if target_dir.exists():
                target_dir.replace(previous_target)
                moved_previous = True
            staged_target.replace(target_dir)
            moved_new = True
            cli_path = target_dir / "faster-whisper-xxl.exe"
            validate_faster_whisper_cli(cli_path, transaction_root / "verification", model)
            remember_verified_cli(cli_path)
            check_work_control()
            provenance.record(
                tool_id="faster-whisper-xxl",
                version=FASTER_WHISPER_CLI_VERSION,
                source_url=FASTER_WHISPER_CLI_URL,
                sha256=downloads.sha256_file(archive_path),
            )
            provenance_written = True
            result = commit(cli_path) if commit else None
            committed = True
            return result
        except BaseException:
            settings.FASTER_WHISPER_CLI_PATH = previous_cli_setting
            if moved_new and target_dir.exists():
                shutil.rmtree(target_dir)
            if moved_previous and previous_target.exists():
                previous_target.replace(target_dir)
            if provenance_written:
                if previous_provenance is None:
                    provenance_path.unlink(missing_ok=True)
                else:
                    write_text_atomic(provenance_path, previous_provenance, checkpoint=None)
            raise
        finally:
            # If rollback itself fails, keep the only surviving old installation.
            if previous_target.exists() and not committed:
                from loguru import logger
                logger.error("CLI installation recovery retained at {}", previous_target)
            else:
                shutil.rmtree(transaction_root, ignore_errors=True)
