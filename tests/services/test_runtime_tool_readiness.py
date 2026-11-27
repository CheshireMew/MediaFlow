import json
from pathlib import Path
import subprocess
import sys
import tempfile
import time

import pytest

from backend.core.adapters.faster_whisper import FasterWhisperAdapter, FasterWhisperConfig
from backend.config import settings
from backend.services import runtime_tool_readiness
from backend.services.runtime_tool_readiness import validate_faster_whisper_cli


@pytest.fixture
def probe_root():
    parent = Path(__file__).resolve().parents[2] / ".tmp/project-steward-repair-20261126"
    parent.mkdir(parents=True, exist_ok=True)
    return Path(tempfile.mkdtemp(prefix="cli-probe-", dir=parent))


def test_no_cached_model_is_not_an_installation_prerequisite(tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "ASR_MODEL_DIR", tmp_path / "no-models")
    assert runtime_tool_readiness.validation_model() is None


@pytest.mark.parametrize("help_text,usable", [
    ("usage: faster-whisper-xxl --model MODEL --model_dir DIR --device DEVICE --output_format json srt", True),
    ("unrelated program help", False),
    ("", False),
])
def test_model_free_readiness_checks_startup_and_required_arguments(tmp_path, monkeypatch, help_text, usable):
    calls = []

    def launch(command, **options):
        calls.append((command, options))
        return subprocess.CompletedProcess(command, 0, help_text, "")

    monkeypatch.setattr(runtime_tool_readiness, "run_process", launch, raising=False)
    monkeypatch.setattr(FasterWhisperAdapter, "execute", lambda *_: pytest.fail("Installation invoked model inference"))
    if usable:
        validate_faster_whisper_cli(Path(sys.executable), tmp_path / "probe", None)
    else:
        with pytest.raises(RuntimeError, match="required.*arguments"):
            validate_faster_whisper_cli(Path(sys.executable), tmp_path / "probe", None)
    assert calls[0][0] == [sys.executable, "--help"]
    assert calls[0][1]["timeout"] <= 60
    assert calls[0][1]["env"]["HF_HUB_OFFLINE"] == "1"
    assert not (tmp_path / "probe" / "readiness.wav").exists()


def test_success_exit_without_a_transcription_result_is_not_ready(probe_root, monkeypatch):
    monkeypatch.setattr(FasterWhisperAdapter, "build_command", lambda *_: [sys.executable, "-B", "-c", "pass"])
    with pytest.raises(RuntimeError, match="no structured transcription result"):
        validate_faster_whisper_cli(Path(sys.executable), probe_root / "probe", probe_root / "faster-whisper-tiny")


def test_model_free_readiness_rejects_startup_failure(tmp_path, monkeypatch):
    monkeypatch.setattr(runtime_tool_readiness, "run_process", lambda command, **_: subprocess.CompletedProcess(
        command, 1, "--model --model_dir --device --output_format", "missing runtime dependency"))
    with pytest.raises(RuntimeError, match="missing runtime dependency"):
        validate_faster_whisper_cli(Path(sys.executable), tmp_path / "probe", None)


def test_readiness_consumes_the_adapter_structured_output(probe_root, monkeypatch):
    def command(self, config):
        result = str(config.output_dir / f"{config.audio_path.stem}.json")
        return [sys.executable, "-B", "-c", "import pathlib,sys; pathlib.Path(sys.argv[1]).write_text(sys.argv[2])", result, json.dumps({"segments": []})]
    monkeypatch.setattr(FasterWhisperAdapter, "build_command", command)
    validate_faster_whisper_cli(Path(sys.executable), probe_root / "probe", probe_root / "faster-whisper-tiny")
    assert json.loads((probe_root / "probe/result/readiness.json").read_text()) == {"segments": []}


def test_verification_timeout_drains_the_real_cli_process(probe_root, monkeypatch):
    audio = probe_root / "input.wav"
    audio.write_bytes(b"test")
    config = FasterWhisperConfig(audio_path=audio, output_dir=probe_root / "output", model_dir=probe_root)
    children = []
    real_popen = subprocess.Popen

    def spawn(*args, **kwargs):
        process = real_popen(*args, **kwargs)
        children.append(process)
        return process

    monkeypatch.setattr("backend.core.adapters.faster_whisper.subprocess.Popen", spawn)
    monkeypatch.setattr(FasterWhisperAdapter, "build_command", lambda *_: [sys.executable, "-B", "-c", "import time;time.sleep(10)"])
    adapter = FasterWhisperAdapter(executable_path=Path(sys.executable), timeout_seconds=0.1, offline=True)
    start = time.monotonic()
    with pytest.raises(RuntimeError, match="timed out"):
        adapter.execute(config)
    assert time.monotonic() - start < 3
    assert children and children[0].poll() is not None
