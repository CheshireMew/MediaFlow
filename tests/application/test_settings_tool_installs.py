import asyncio
import io
import json
import subprocess
import tempfile
import threading
import time
import zipfile
from contextlib import nullcontext
from pathlib import Path
from unittest.mock import MagicMock

import pytest

from backend.config import settings
from backend.core.owned_work import OwnedWorkRegistry, check_work_control
from backend.core.task_control import TaskCancelRequested
from backend.services.runtime_tool_installer import RuntimeToolInstaller
from backend.services.runtime_tools import downloads as tool_downloads
from backend.services.runtime_tools import provenance, pypi
from backend.services.runtime_tools.whisper_cli_installer import (
    FasterWhisperCliInstaller,
)
from backend.services.runtime_tools.yt_dlp_installer import YtDlpInstaller


@pytest.fixture
def tool_workspace():
    parent = Path(__file__).resolve().parents[2] / ".tmp/project-steward-repair-20261126"
    parent.mkdir(parents=True, exist_ok=True)
    return Path(tempfile.mkdtemp(prefix="tool-transaction-", dir=parent))


def _configure_tool_runtime(monkeypatch, root: Path) -> None:
    monkeypatch.setattr(settings, "TOOL_DIR", root / "tools")
    monkeypatch.setattr(settings, "TOOL_DOWNLOAD_DIR", root / "tools" / "downloads")
    monkeypatch.setattr(settings, "PYTHON_TOOL_PACKAGES_DIR", root / "tools" / "python-packages")
    monkeypatch.setattr(settings, "USER_DATA_DIR", root / "user_data")


def _write_yt_dlp_wheel(path: Path, version: str) -> None:
    with zipfile.ZipFile(path, "w") as wheel:
        wheel.writestr("yt_dlp/__init__.py", f"__version__ = {version!r}\n")
        wheel.writestr(f"yt_dlp-{version}.dist-info/METADATA", f"Version: {version}\n")


def test_yt_dlp_install_commits_package_and_provenance(tmp_path, monkeypatch):
    _configure_tool_runtime(monkeypatch, tmp_path)
    wheel_path = tmp_path / "yt_dlp.whl"
    _write_yt_dlp_wheel(wheel_path, "2026.08.23")

    YtDlpInstaller.install_wheel(
        wheel_path,
        version="2026.08.23",
        source_url="https://files.pythonhosted.org/yt_dlp.whl",
        sha256="a" * 64,
    )

    package_root = settings.PYTHON_TOOL_PACKAGES_DIR
    assert (package_root / "yt_dlp" / "__init__.py").is_file()
    assert (package_root / "yt_dlp-2026.08.23.dist-info" / "METADATA").is_file()
    provenance = json.loads(
        (settings.USER_DATA_DIR / "tool-provenance" / "yt-dlp.json").read_text(
            encoding="utf-8"
        )
    )
    assert provenance["version"] == "2026.08.23"
    assert provenance["sha256"] == "a" * 64


def test_yt_dlp_install_restores_previous_package_when_commit_fails(tmp_path, monkeypatch):
    _configure_tool_runtime(monkeypatch, tmp_path)
    package_root = settings.PYTHON_TOOL_PACKAGES_DIR
    (package_root / "yt_dlp").mkdir(parents=True)
    (package_root / "yt_dlp" / "__init__.py").write_text("old\n", encoding="utf-8")
    (package_root / "yt_dlp-previous.dist-info").mkdir()
    wheel_path = tmp_path / "yt_dlp.whl"
    _write_yt_dlp_wheel(wheel_path, "2026.08.23")

    monkeypatch.setattr(
        provenance,
        "record",
        lambda **_kwargs: (_ for _ in ()).throw(RuntimeError("provenance failed")),
    )

    with pytest.raises(RuntimeError, match="provenance failed"):
        YtDlpInstaller.install_wheel(
            wheel_path,
            version="2026.08.23",
            source_url="https://files.pythonhosted.org/yt_dlp.whl",
            sha256="b" * 64,
        )

    assert (package_root / "yt_dlp" / "__init__.py").read_text(encoding="utf-8") == "old\n"
    assert (package_root / "yt_dlp-previous.dist-info").is_dir()
    assert not (package_root / "yt_dlp-2026.08.23.dist-info").exists()


@pytest.mark.parametrize("fail_commit", [False, True])
def test_yt_dlp_and_ejs_commit_or_roll_back_together(tmp_path, monkeypatch, fail_commit):
    _configure_tool_runtime(monkeypatch, tmp_path)
    target = settings.PYTHON_TOOL_PACKAGES_DIR
    for name in ("yt_dlp", "yt_dlp_ejs"):
        (target / name).mkdir(parents=True)
        (target / name / "__init__.py").write_text("old")
        (target / f"{name}-previous.dist-info").mkdir()
    wheel_path, ejs_path = tmp_path / "yt.whl", tmp_path / "ejs.whl"
    _write_yt_dlp_wheel(wheel_path, "2026.8.19")
    with zipfile.ZipFile(ejs_path, "w") as wheel:
        wheel.writestr("yt_dlp_ejs/__init__.py", "new")
        wheel.writestr("yt_dlp_ejs/yt/solver/core.min.js", "// solver")
        wheel.writestr("yt_dlp_ejs-0.8.0.dist-info/METADATA", "Version: 0.8.0\n")
    if fail_commit:
        monkeypatch.setattr(provenance, "record",
                            lambda **_: (_ for _ in ()).throw(RuntimeError("commit failed")))
    kwargs = dict(version="2026.8.19", source_url="https://example.com/yt.whl",
                  sha256="a" * 64, ejs_wheel_path=ejs_path)
    if fail_commit:
        with pytest.raises(RuntimeError, match="commit failed"):
            YtDlpInstaller.install_wheel(wheel_path, **kwargs)
        for name in ("yt_dlp", "yt_dlp_ejs"):
            assert (target / name / "__init__.py").read_text() == "old"
            assert (target / f"{name}-previous.dist-info").exists()
    else:
        YtDlpInstaller.install_wheel(wheel_path, **kwargs)
        assert (target / "yt_dlp_ejs" / "yt" / "solver" / "core.min.js").read_text() == "// solver"
        assert (target / "yt_dlp_ejs-0.8.0.dist-info").is_dir()
        assert (target / "yt_dlp-2026.8.19.dist-info").is_dir()


def test_updater_fetches_ejs_version_required_by_downloaded_wheel(tmp_path, monkeypatch):
    _configure_tool_runtime(monkeypatch, tmp_path)
    wheel_path = tmp_path / "yt.whl"
    with zipfile.ZipFile(wheel_path, "w") as wheel:
        wheel.writestr("yt_dlp-2026.8.19.dist-info/METADATA",
                       'Requires-Dist: yt-dlp-ejs==0.8.0; extra == "default"\n')
    fetched, downloads = [], []
    def fetch(url):
        fetched.append(url)
        return {"filename": "ejs.whl", "url": "https://example.com/ejs.whl", "size": 100, "sha256": "a" * 64}
    monkeypatch.setattr(pypi, "fetch_pypi_wheel", staticmethod(fetch))
    monkeypatch.setattr(tool_downloads, "download_with_resume", staticmethod(lambda *args, **kw: downloads.append((args, kw))))
    result = YtDlpInstaller().download_matching_ejs(wheel_path)
    assert fetched == ["https://pypi.org/pypi/yt-dlp-ejs/0.8.0/json"]
    assert result == settings.TOOL_DOWNLOAD_DIR / "ejs.whl"
    assert downloads[0][1]["expected_sha256"] == "a" * 64


@pytest.mark.parametrize(("python_version", "expected"), [
    ("3.10.11", "2026.8.19"), ("3.12.10", "2026.11.23"),
])
def test_updater_selects_latest_non_yanked_wheel_for_running_python(monkeypatch, python_version, expected):
    def wheel(version, requires_python, **extra):
        return {"filename": f"yt_dlp-{version}-py3-none-any.whl", "packagetype": "bdist_wheel",
                "url": f"https://example.com/{version}.whl", "digests": {"sha256": "a" * 64},
                "size": 100, "requires_python": requires_python, **extra}
    newest = wheel("2026.11.23", ">=3.11")
    payload = {"info": {"version": "2026.11.23"}, "urls": [newest], "releases": {
        "2026.11.23": [newest],
        "2026.9.1": [wheel("2026.9.1", ">=3.10", yanked=True)],
        "2026.8.19": [wheel("2026.8.19", ">=3.10,!=3.10.0")],
        "2026.8.20rc1": [wheel("2026.8.20rc1", ">=3.10")],
        "2026.7.4": [wheel("2026.7.4", ">=3.10")],
    }}
    monkeypatch.setattr("backend.services.runtime_tools.pypi.sys.version", python_version)
    monkeypatch.setattr("backend.services.runtime_tools.pypi.urlopen",
                        lambda *_args, **_kwargs: io.BytesIO(json.dumps(payload).encode()))
    result = pypi.fetch_latest_yt_dlp_wheel()
    assert result["version"] == expected
    assert result["sha256"] == "a" * 64


def test_updater_reports_no_compatible_pinned_component(monkeypatch):
    payload = {"info": {"version": "0.9.0"}, "urls": [{
        "filename": "yt_dlp_ejs-0.9.0-py3-none-any.whl", "packagetype": "bdist_wheel",
        "requires_python": ">=3.11",
    }]}
    monkeypatch.setattr("backend.services.runtime_tools.pypi.sys.version", "3.10.11")
    monkeypatch.setattr("backend.services.runtime_tools.pypi.urlopen",
                        lambda *_args, **_kwargs: io.BytesIO(json.dumps(payload).encode()))
    with pytest.raises(RuntimeError, match="No compatible download component for Python 3.10.11"):
        pypi.fetch_pypi_wheel("https://pypi.org/pypi/yt-dlp-ejs/0.9.0/json")


@pytest.mark.parametrize("incompatible_package", ["yt_dlp", "yt_dlp_ejs"])
def test_updater_checks_both_wheels_before_touching_installed_packages(
    tmp_path, monkeypatch, incompatible_package,
):
    _configure_tool_runtime(monkeypatch, tmp_path)
    monkeypatch.setattr("backend.services.runtime_tools.pypi.sys.version", "3.10.11")
    target = settings.PYTHON_TOOL_PACKAGES_DIR
    wheels = []
    for name in ("yt_dlp", "yt_dlp_ejs"):
        (target / name).mkdir(parents=True)
        (target / name / "__init__.py").write_text("old")
        wheel_path = tmp_path / f"{name}.whl"
        requirement = ">=3.11" if name == incompatible_package else ">=3.10"
        with zipfile.ZipFile(wheel_path, "w") as wheel:
            wheel.writestr(f"{name}/__init__.py", "new")
            wheel.writestr(f"{name}-new.dist-info/METADATA", f"Requires-Python: {requirement}\n")
        wheels.append(wheel_path)
    with pytest.raises(RuntimeError, match="requires Python >=3.11"):
        YtDlpInstaller.install_wheel(
            wheels[0], version="new", source_url="https://example.com/yt.whl",
            sha256="a" * 64, ejs_wheel_path=wheels[1],
        )
    assert not (settings.TOOL_DIR / ".install-staging").exists()
    for name in ("yt_dlp", "yt_dlp_ejs"):
        assert (target / name / "__init__.py").read_text() == "old"


def test_faster_whisper_install_restores_previous_directory_when_commit_fails(
    tool_workspace,
    monkeypatch,
):
    tmp_path = tool_workspace
    _configure_tool_runtime(monkeypatch, tmp_path)
    archive_path = tmp_path / "faster-whisper.7z"
    archive_path.write_bytes(b"archive")
    target_dir = settings.TOOL_DIR / "Faster-Whisper-XXL"
    target_dir.mkdir(parents=True)
    (target_dir / "faster-whisper-xxl.exe").write_bytes(b"old")

    def fake_extract(command, **_kwargs):
        extraction_root = Path(command[command.index("-C") + 1])
        staged = extraction_root / "Faster-Whisper-XXL"
        staged.mkdir()
        (staged / "faster-whisper-xxl.exe").write_bytes(b"new")
        return subprocess.CompletedProcess(command, 0, "", "")

    monkeypatch.setattr("backend.services.runtime_tools.whisper_cli_installer.run_process", fake_extract)
    monkeypatch.setattr("backend.services.runtime_tools.whisper_cli_installer.validation_model", lambda: tmp_path / "model", raising=False)
    monkeypatch.setattr("backend.services.runtime_tools.whisper_cli_installer.validate_faster_whisper_cli", lambda *_: None, raising=False)
    monkeypatch.setattr(
        provenance,
        "record",
        lambda **_kwargs: (_ for _ in ()).throw(RuntimeError("provenance failed")),
    )

    with pytest.raises(RuntimeError, match="provenance failed"):
        FasterWhisperCliInstaller.install_archive(
            archive_path=archive_path,
            target_dir=target_dir,
        )

    assert (target_dir / "faster-whisper-xxl.exe").read_bytes() == b"old"


@pytest.mark.parametrize("final_location_only", [False, True])
def test_faster_whisper_rejects_unusable_candidate_before_committing(tool_workspace, monkeypatch, final_location_only):
    tmp_path = tool_workspace
    _configure_tool_runtime(monkeypatch, tmp_path)
    archive = tmp_path / "candidate.7z"
    archive.write_bytes(b"archive")
    target = settings.TOOL_DIR / "Faster-Whisper-XXL"
    target.mkdir(parents=True)
    (target / "faster-whisper-xxl.exe").write_bytes(b"old working tool")

    def extract(command, **kwargs):
        staged = Path(command[command.index("-C") + 1]) / target.name
        staged.mkdir()
        (staged / "faster-whisper-xxl.exe").write_bytes(b"broken candidate")
        return subprocess.CompletedProcess(command, 0, "", "")

    def reject(cli, work_dir, model):
        assert cli.read_bytes() == b"broken candidate"
        if final_location_only and cli != target / "faster-whisper-xxl.exe":
            return
        raise RuntimeError("dependency initialization failed")

    monkeypatch.setattr("backend.services.runtime_tools.whisper_cli_installer.run_process", extract)
    monkeypatch.setattr("backend.services.runtime_tools.whisper_cli_installer.validation_model", lambda: tmp_path / "model", raising=False)
    monkeypatch.setattr("backend.services.runtime_tools.whisper_cli_installer.validate_faster_whisper_cli", reject, raising=False)
    with pytest.raises(RuntimeError, match="dependency initialization failed"):
        FasterWhisperCliInstaller.install_archive(archive_path=archive, target_dir=target)
    assert (target / "faster-whisper-xxl.exe").read_bytes() == b"old working tool"


def test_faster_whisper_settings_failure_rolls_back_tool_and_provenance(tool_workspace, monkeypatch):
    from backend.services.settings_manager import SettingsManager
    tmp_path = tool_workspace
    _configure_tool_runtime(monkeypatch, tmp_path)
    archive = tmp_path / "candidate.7z"
    archive.write_bytes(b"archive")
    target = settings.TOOL_DIR / "Faster-Whisper-XXL"
    target.mkdir(parents=True)
    cli = target / "faster-whisper-xxl.exe"
    cli.write_bytes(b"old tool")
    settings_file = tmp_path / "settings.json"
    settings_file.write_text(json.dumps({"faster_whisper_cli_path": str(cli), "llm_providers": []}))
    monkeypatch.setattr(SettingsManager, "_file_path", settings_file)
    manager = SettingsManager()
    manager.get_settings()
    monkeypatch.setattr(settings, "FASTER_WHISPER_CLI_PATH", str(cli))
    before_settings = settings_file.read_bytes()
    provenance = settings.USER_DATA_DIR / "tool-provenance/faster-whisper-xxl.json"
    provenance.parent.mkdir(parents=True)
    provenance.write_text('{"version":"old"}')

    def extract(command, **kwargs):
        staged = Path(command[command.index("-C") + 1]) / target.name
        staged.mkdir()
        (staged / cli.name).write_bytes(b"new tool")
        return subprocess.CompletedProcess(command, 0, "", "")

    def fail_settings(*args, **kwargs):
        raise OSError("settings disk failure")

    monkeypatch.setattr("backend.services.runtime_tools.whisper_cli_installer.run_process", extract)
    monkeypatch.setattr("backend.services.runtime_tools.whisper_cli_installer.validation_model", lambda: tmp_path / "model")
    monkeypatch.setattr("backend.services.runtime_tools.whisper_cli_installer.validate_faster_whisper_cli", lambda *_: None)
    monkeypatch.setattr(manager, "_write_atomic", fail_settings)
    installer = FasterWhisperCliInstaller(manager)
    with pytest.raises(OSError, match="settings disk failure"):
        installer.install_archive(archive_path=archive, target_dir=target,
            commit=lambda path: installer._save_path(path, "installed"))
    assert cli.read_bytes() == b"old tool"
    assert settings_file.read_bytes() == before_settings
    assert settings.FASTER_WHISPER_CLI_PATH == str(cli)
    assert json.loads(provenance.read_text()) == {"version": "old"}


async def test_cancelled_install_restores_provenance_even_with_cancelled_work_control(tool_workspace, monkeypatch):
    _configure_tool_runtime(monkeypatch, tool_workspace)
    archive = tool_workspace / "candidate.7z"
    archive.write_bytes(b"archive")
    target = settings.TOOL_DIR / "Faster-Whisper-XXL"
    target.mkdir(parents=True)
    (target / "faster-whisper-xxl.exe").write_bytes(b"old tool")
    metadata = settings.USER_DATA_DIR / "tool-provenance" / "faster-whisper-xxl.json"
    metadata.parent.mkdir(parents=True)
    metadata.write_text('{"version":"old"}', encoding="utf-8")

    def extract(command, **_kwargs):
        staged = Path(command[command.index("-C") + 1]) / target.name
        staged.mkdir()
        (staged / "faster-whisper-xxl.exe").write_bytes(b"new tool")
        return subprocess.CompletedProcess(command, 0, "", "")

    entered = threading.Event()

    def commit(_path):
        entered.set()
        while True:
            check_work_control()
            time.sleep(0.01)

    monkeypatch.setattr("backend.services.runtime_tools.whisper_cli_installer.run_process", extract)
    monkeypatch.setattr("backend.services.runtime_tools.whisper_cli_installer.validate_faster_whisper_cli", lambda *_: None)
    registry = OwnedWorkRegistry()
    operation = asyncio.create_task(registry.run(FasterWhisperCliInstaller.install_archive,
        archive_path=archive, target_dir=target, model=tool_workspace / "model", commit=commit))
    try:
        assert await asyncio.to_thread(entered.wait, 3)
        await asyncio.wait_for(registry.close(), 3)
        with pytest.raises(TaskCancelRequested):
            await operation
    finally:
        await registry.close()
        await asyncio.gather(operation, return_exceptions=True)
    assert (target / "faster-whisper-xxl.exe").read_bytes() == b"old tool"
    assert json.loads(metadata.read_text(encoding="utf-8")) == {"version": "old"}


@pytest.mark.parametrize("cached_model", [False, True])
@pytest.mark.parametrize("previous_install", [False, True])
def test_public_cli_install_commits_only_after_verification_and_rechecks_reuse(tool_workspace, monkeypatch, cached_model, previous_install):
    tmp_path = tool_workspace
    _configure_tool_runtime(monkeypatch, tmp_path)
    monkeypatch.setattr(settings, "ASR_MODEL_DIR", tmp_path / "models")
    model = settings.ASR_MODEL_DIR / "faster-whisper-tiny" if cached_model else None
    if model is not None:
        model.mkdir(parents=True)
        (model / "model.bin").write_bytes(b"local model")
        (model / "config.json").write_text('{"n_mels":80}')
        (model / ".mediaflow-provenance.json").write_text(json.dumps({
            "source": "modelscope", "repository": settings.ASR_MODELS["tiny"], "revision": "v1",
        }))
    monkeypatch.setattr(settings, "FASTER_WHISPER_CLI_PATH", "previous-cli.exe")
    target = settings.TOOL_DIR / "Faster-Whisper-XXL"
    if previous_install:
        target.mkdir(parents=True)
        (target / "faster-whisper-xxl.exe").write_bytes(b"previous tool")
    verified = []

    def extract(command, **kwargs):
        staged = Path(command[command.index("-C") + 1]) / target.name
        staged.mkdir()
        (staged / "faster-whisper-xxl.exe").write_bytes(b"candidate")
        return subprocess.CompletedProcess(command, 0, "", "")

    def download(url, destination, **kwargs):
        destination.write_bytes(b"archive")

    def verify(cli, work_dir, selected_model):
        assert cli.is_file()
        assert selected_model == model
        verified.append(cli)

    def commit(patch):
        assert target / "faster-whisper-xxl.exe" in verified
        assert bool(list((settings.TOOL_DIR / ".install-staging").glob("*/previous-install/faster-whisper-xxl.exe"))) == previous_install

    manager = MagicMock()
    manager.patch_preferences.side_effect = commit
    monkeypatch.setattr("backend.services.runtime_tools.whisper_cli_installer.run_process", extract)
    monkeypatch.setattr("backend.services.runtime_tools.whisper_cli_installer.validate_faster_whisper_cli", verify)
    monkeypatch.setattr("backend.services.runtime_tools.whisper_cli_installer.managed_storage_run", lambda **_: nullcontext())
    monkeypatch.setattr("backend.services.runtime_tools.whisper_cli_installer.record_storage_reuse", lambda **_: None)
    monkeypatch.setattr(tool_downloads, "download_with_resume", staticmethod(download))
    installer = RuntimeToolInstaller(manager)
    result = installer.install_faster_whisper_cli()
    assert result["status"] == "success"
    assert settings.FASTER_WHISPER_CLI_PATH == result["cli_path"]
    assert len(verified) == 2
    manager.patch_preferences.side_effect = None
    monkeypatch.setattr(tool_downloads, "download_with_resume", staticmethod(lambda *_args, **_kwargs: pytest.fail("reuse downloaded again")))
    assert installer.install_faster_whisper_cli()["status"] == "success"
    assert len(verified) == 3
    assert verified[-1] == target / "faster-whisper-xxl.exe"
