import pytest

from backend.services.downloader.progress import clean_ansi
from backend.services.downloader.service import DownloaderService
from backend.services.cookie_manager import CookieManager
from backend.services.platforms.factory import PlatformFactory


def make_downloader() -> DownloaderService:
    return DownloaderService(
        platform_factory=PlatformFactory(),
        cookie_manager=CookieManager(),
    )

def test_clean_ansi():
    """Test removal of ANSI escape sequences from strings."""
    text = "\u001b[31mRed Text\u001b[0m"
    assert clean_ansi(text) == "Red Text"
    
    text2 = "Normal Text"
    assert clean_ansi(text2) == "Normal Text"

def test_downloader_init():
    """Test downloader service initialized with correct output dir."""
    from backend.config import settings
    service = make_downloader()
    assert service.output_dir == settings.WORKSPACE_DIR


def test_youtube_uses_mobile_provider_only_once_when_default_formats_fail(monkeypatch):
    service = make_downloader()
    attempts = []
    original = {
        "format": "bestvideo+bestaudio",
        "proxy": "http://127.0.0.1:7897",
        "extractor_args": {"youtube": {}, "youtubepot-bgutilscript": {"server_home": ["provider"]}},
    }

    def unavailable(*, url, ydl_opts, require_prepared_path):
        attempts.append(ydl_opts)
        raise RuntimeError("Requested format is not available")

    monkeypatch.setattr(service, "_execute_yt_dlp_download", unavailable)
    url = "https://youtu.be/K2OiWFYyP7Y"
    with pytest.raises(RuntimeError, match="Requested format"):
        service._execute_yt_dlp_download_with_retry(
            url=url, ydl_opts=original, require_prepared_path=True,
            classify_url=url, operation_name="media download",
        )
    assert len(attempts) == 2
    assert "player_client" not in attempts[0]["extractor_args"]["youtube"]
    assert attempts[1]["extractor_args"]["youtube"]["player_client"] == ["mweb"]
    assert attempts[1]["proxy"] == original["proxy"]
    assert attempts[1]["format"] == original["format"]


@pytest.mark.parametrize("message", [
    "HTTP Error 403: Forbidden",
    "Sign in to confirm you're not a bot. Use --cookies for authentication.",
    "HTTP Error 429: Too Many Requests",
])
def test_youtube_rejection_does_not_probe_browser_profiles(monkeypatch, message):
    service = make_downloader()
    calls = []

    def fake_execute(*, url, ydl_opts, require_prepared_path):
        calls.append(dict(ydl_opts))
        raise RuntimeError(message)

    monkeypatch.setattr(service, "_execute_yt_dlp_download", fake_execute)

    with pytest.raises(RuntimeError, match=message):
        service._execute_yt_dlp_download_with_retry(
            url="https://www.youtube.com/watch?v=abc",
            ydl_opts={},
            require_prepared_path=True,
            classify_url="https://www.youtube.com/watch?v=abc",
            operation_name="media download",
        )
    assert calls == [{}]


def test_youtube_auth_error_does_not_read_browser_cookies_when_cookiefile_is_set(monkeypatch):
    service = make_downloader()

    def fake_execute(*, url, ydl_opts, require_prepared_path):
        raise RuntimeError("HTTP Error 403: Forbidden")

    monkeypatch.setattr(service, "_execute_yt_dlp_download", fake_execute)

    with pytest.raises(RuntimeError, match="403"):
        service._execute_yt_dlp_download_with_retry(
            url="https://www.youtube.com/watch?v=abc",
            ydl_opts={"cookiefile": "cookies.txt"},
            require_prepared_path=True,
            classify_url="https://www.youtube.com/watch?v=abc",
            operation_name="media download",
        )
