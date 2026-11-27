"""App-facing facade over independently owned runtime-tool installers."""
from backend.services.runtime_tools.whisper_cli_installer import (
    FasterWhisperCliInstaller,
)
from backend.services.runtime_tools.yt_dlp_installer import YtDlpInstaller


class RuntimeToolInstaller:
    def __init__(self, settings_manager):
        self._yt_dlp = YtDlpInstaller()
        self._whisper_cli = FasterWhisperCliInstaller(settings_manager)

    def update_yt_dlp(self) -> dict[str, str | None]:
        return self._yt_dlp.install()

    def install_faster_whisper_cli(self) -> dict[str, str | None]:
        return self._whisper_cli.install()
