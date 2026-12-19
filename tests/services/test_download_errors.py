import pytest
from unittest.mock import MagicMock

from backend.services.download_errors import (
    DownloadExtractionError,
    YtDlpErrorCapture,
    classify_download_error,
)


@pytest.mark.parametrize(
    ("message", "expected"),
    [
        ("HTTP Error 403: Forbidden", "access_denied"),
        ("HTTP Error 429: Too Many Requests. Use cookies to sign in.", "rate_limited"),
        (
            "Sign in to confirm you’re not a bot. Use --cookies for authentication.",
            "bot_check",
        ),
        ("ERROR: Failed to decrypt with DPAPI", "cookie_read_failed"),
        ("Could not copy Chrome cookie database", "cookie_read_failed"),
        ("407 Proxy Authentication Required", "proxy"),
        ("Private video. Sign in if you've been granted access.", "auth_required"),
        ("No supported JavaScript runtime could be found", "youtube_runtime"),
        ("ERROR: Command ['node', 'D:\\Tools\\MediaFlow\\youtube\\bgutil-2.0.0\\server\\build\\generate_once.js', '--version'] timed out after 15.0 seconds", "youtube_runtime"),
        ("No formats: YouTube is forcing SABR streaming", "youtube_playback"),
        ("ERROR: module 'datetime' has no attribute 'UTC'", "python_incompatible"),
        ("You are using an unsupported version of Python. Only Python versions 3.11 and above are supported by yt-dlp", "python_incompatible"),
    ],
)
def test_distinguishes_playback_and_transport_failures_from_login(message, expected):
    result = classify_download_error(message, url="https://youtu.be/abc")
    assert result.code == expected
    assert result.cookie_domain == (
        "youtube.com" if expected == "auth_required" else None
    )


def test_captured_warning_keeps_rate_limit_cause_and_can_reset():
    capture = YtDlpErrorCapture()
    capture.warning("HTTP Error 429: Too Many Requests")
    capture.error("Sign in to confirm you're not a bot. Use cookies.")
    result = classify_download_error(capture.text)
    assert result.code == "rate_limited"
    assert classify_download_error(DownloadExtractionError(result)) is result
    capture.clear()
    assert capture.text == ""


def test_provider_timeout_retains_cause_without_dumping_session_data(monkeypatch):
    sink = MagicMock()
    monkeypatch.setattr("backend.services.download_errors.logger", sink)
    capture = YtDlpErrorCapture()
    capture.warning(
        '[youtube] [pot] Error fetching PO Token: TimeoutExpired(['
        '"generate_once.js", "--innertube-context", "private-session-data"], 20.0)'
    )
    assert "超时" in capture.text
    assert "private-session-data" not in capture.text
    assert "private-session-data" not in str(sink.mock_calls)
    assert classify_download_error(capture.text).code == "youtube_playback"


def test_ytdlp_deprecation_stderr_is_a_single_warning_not_an_error(monkeypatch):
    sink = MagicMock()
    monkeypatch.setattr("backend.services.download_errors.logger", sink)
    capture = YtDlpErrorCapture()
    message = "Deprecated Feature: Support for Python version 3.10 has been deprecated."
    capture.warning(message)
    capture.error(message)
    assert capture.text == message
    sink.bind.return_value.warning.assert_called_once()
    sink.error.assert_not_called()
    capture.error("ERROR: HTTP Error 403: Forbidden")
    sink.error.assert_called_once()
    assert "HTTP Error 403" in capture.text


def test_classifies_twitter_bad_guest_token():
    classified = classify_download_error(
        "ERROR: [twitter] 2005220639771161077: Error(s) while querying API: Bad guest token; please report this issue",
        url="https://x.com/example/status/2005220639771161077",
    )

    assert classified.code == "twitter_guest_token"
    assert classified.cookie_domain == "x.com"
    assert "X/Twitter 游客访问失败" in classified.display_message
    assert "不是普通断网" in classified.display_message


def test_classifies_network_failure():
    classified = classify_download_error(
        "HTTPSConnectionPool(host='example.com'): Read timed out.",
        url="https://example.com/video",
    )

    assert classified.code == "network"
    assert classified.retryable is True
    assert "网络连接失败" in classified.display_message


def test_classifies_missing_info_without_raw_error():
    classified = classify_download_error(
        None,
        url="https://example.com/video",
        fallback_code="no_info",
    )

    assert classified.code == "no_info"
    assert "没有读取到媒体信息" in classified.display_message


def test_python_incompatibility_takes_priority_over_login_advice_and_missing_info():
    classified = classify_download_error(
        "Sign in with cookies. ERROR: module 'datetime' has no attribute 'UTC'",
        url="https://youtu.be/RoKPBa8Ppyk", fallback_code="no_info",
    )
    assert classified.code == "python_incompatible"
    assert classified.retryable is False
    assert classified.cookie_domain is None
    assert "Python" in classified.display_message
