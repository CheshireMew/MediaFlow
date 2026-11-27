import subprocess

import pytest

from backend.config import settings
from backend.services.video.encoder_capabilities import EncoderCapabilities
from backend.services.video.encoder_config import EncoderConfigResolver


@pytest.mark.parametrize("usable", [False, True])
def test_encoder_selection_requires_successful_encoding(monkeypatch, usable):
    monkeypatch.setattr(EncoderCapabilities, "_nvenc_available", None)
    commands = []

    def run(command, **kwargs):
        commands.append(command)
        if "-encoders" in command:
            return subprocess.CompletedProcess(command, 0, "h264_nvenc", "")
        return subprocess.CompletedProcess(command, 0 if usable else 1, "", "driver unavailable")

    monkeypatch.setattr("backend.services.video.encoder_capabilities.run_process", run)
    options = EncoderConfigResolver().resolve({"use_gpu": True})
    assert options["vcodec"] == ("h264_nvenc" if usable else "libx264")
    assert any("-frames:v" in command for command in commands)


def test_unusable_nvenc_selects_a_codec_that_really_encodes_on_windows(monkeypatch):
    monkeypatch.setattr(EncoderCapabilities, "_nvenc_available", None)
    monkeypatch.setattr("backend.services.video.encoder_capabilities.run_process",
                        lambda cmd, **kw: subprocess.CompletedProcess(cmd, 1, "h264_nvenc", "no device"))
    codec = EncoderConfigResolver().resolve({"use_gpu": True})["vcodec"]
    result = subprocess.run(
        [settings.FFMPEG_PATH, "-hide_banner", "-loglevel", "error", "-f", "lavfi",
         "-i", "color=c=black:s=128x128:r=30", "-frames:v", "2", "-c:v", codec,
         "-f", "h264", "pipe:1"], capture_output=True, timeout=20,
        creationflags=subprocess.CREATE_NO_WINDOW,
    )
    assert result.returncode == 0, result.stderr.decode(errors="replace")
    assert len(result.stdout) > 100
    probe = subprocess.run(
        [settings.FFPROBE_PATH, "-v", "error", "-show_entries", "stream=codec_name,width,height",
         "-of", "json", "-i", "pipe:0"], input=result.stdout, capture_output=True,
        timeout=10, creationflags=subprocess.CREATE_NO_WINDOW,
    )
    import json
    assert probe.returncode == 0, probe.stderr.decode(errors="replace")
    assert json.loads(probe.stdout)["streams"][0] == {"codec_name": "h264", "width": 128, "height": 128}
