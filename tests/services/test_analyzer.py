import pytest
from unittest.mock import patch
from yt_dlp.extractor.youtube import YoutubeIE, YoutubeTabIE

from backend.services.analyzer import AnalyzerService
from backend.services.cookie_manager import CookieManager
from backend.services.download_errors import DownloadExtractionError
from backend.services.platforms.factory import PlatformFactory


def make_analyzer() -> AnalyzerService:
    return AnalyzerService(
        platform_factory=PlatformFactory(),
        cookie_manager=CookieManager(),
    )


@pytest.mark.asyncio
async def test_youtube_analysis_returns_details_without_streams_or_token_generation(monkeypatch):
    def metadata_only(ie, url):
        assert ie._configuration_arg("fetch_pot") == ["never"]
        assert not ie.get_param("js_runtimes")
        return {
            "id": "K2OiWFYyP7Y", "title": "我的交易系統", "duration": 2829,
            "uploader": "LEI", "formats": [],
        }

    monkeypatch.setattr(YoutubeIE, "_real_extract", metadata_only)
    result = await make_analyzer().analyze("https://youtu.be/K2OiWFYyP7Y")
    assert (result.type, result.title, result.duration) == ("single", "我的交易系統", 2829)


@pytest.mark.asyncio
async def test_youtube_playlist_keeps_items_without_resolving_each_video(monkeypatch):
    def playlist(ie, url):
        return ie.playlist_result([
            ie.url_result(f"https://www.youtube.com/watch?v={video_id}", "Youtube", video_id, title)
            for video_id, title in [("K2OiWFYyP7Y", "First"), ("rh6UC4TlNnU", "Second")]
        ], "PL12345678901234567890123456789012", "Trading")

    monkeypatch.setattr(YoutubeTabIE, "_real_extract", playlist)
    with patch.object(YoutubeIE, "_real_extract", side_effect=AssertionError("unexpected video request")):
        result = await make_analyzer().analyze("https://www.youtube.com/playlist?list=PL12345678901234567890123456789012")
    assert result.type == "playlist"
    assert [item.title for item in result.items] == ["First", "Second"]


@pytest.mark.asyncio
async def test_analyze_single_video():
    with patch("yt_dlp.YoutubeDL") as mock_ydl_cls:
        analyzer_service = make_analyzer()
        mock_ydl = mock_ydl_cls.return_value.__enter__.return_value
        mock_ydl.extract_info.return_value = {
            "_type": "video",
            "title": "Test Video",
            "duration": 60,
            "thumbnail": "http://thumb.jpg",
            "uploader": "Tester",
            "webpage_url": "http://example.com/video"
        }
        
        result = await analyzer_service.analyze("http://example.com/video")

        assert result.type == "single"
        assert result.title == "Test Video"
        assert result.duration == 60
        assert result.count is None
        assert mock_ydl_cls.call_args.args[0]["extractor_retries"] == 5

@pytest.mark.asyncio
async def test_analyze_playlist():
    with patch("yt_dlp.YoutubeDL") as mock_ydl_cls:
        analyzer_service = make_analyzer()
        mock_ydl = mock_ydl_cls.return_value.__enter__.return_value
        mock_ydl.extract_info.return_value = {
            "_type": "playlist",
            "title": "Test Playlist",
            "entries": [
                {"title": "V1", "url": "u1", "duration": 10},
                {"title": "V2", "url": "u2", "duration": 20}
            ],
            "webpage_url": "http://example.com/playlist"
        }
        
        result = await analyzer_service.analyze("http://example.com/playlist")
        
        assert result.type == "playlist"
        assert result.title == "Test Playlist"
        assert result.count == 2
        assert len(result.items) == 2
        assert result.items[0].title == "V1"


@pytest.mark.asyncio
async def test_analyze_preserves_upstream_title_without_guessing_encoding():
    with patch("yt_dlp.YoutubeDL") as mock_ydl_cls:
        analyzer_service = make_analyzer()
        mock_ydl = mock_ydl_cls.return_value.__enter__.return_value
        mock_ydl.extract_info.return_value = {
            "_type": "video",
            "title": "Patient Investor - 鈥淲on鈥檛 Replace",
            "duration": 60,
            "thumbnail": "http://thumb.jpg",
            "uploader": "Tester",
            "webpage_url": "http://example.com/video",
        }

        result = await analyzer_service.analyze("http://example.com/video")

        assert result.title == "Patient Investor - 鈥淲on鈥檛 Replace"


@pytest.mark.asyncio
async def test_analyze_normalizes_x_pro_url_before_ytdlp():
    with patch("yt_dlp.YoutubeDL") as mock_ydl_cls:
        analyzer_service = make_analyzer()
        mock_ydl = mock_ydl_cls.return_value.__enter__.return_value
        mock_ydl.extract_info.return_value = {
            "_type": "video",
            "title": "X Video",
            "webpage_url": "https://x.com/jawwwn_/status/2062587453463007642/video/1",
        }

        result = await analyzer_service.analyze(
            "https://pro.x.com/jawwwn_/status/2062587453463007642/video/1"
        )

        normalized_url = "https://x.com/jawwwn_/status/2062587453463007642/video/1"
        mock_ydl.extract_info.assert_called_once_with(normalized_url, download=False)
        assert result.url == normalized_url


@pytest.mark.asyncio
async def test_analyze_surfaces_classified_ytdlp_error():
    with patch("yt_dlp.YoutubeDL") as mock_ydl_cls:
        analyzer_service = make_analyzer()
        mock_ydl = mock_ydl_cls.return_value.__enter__.return_value
        mock_ydl.extract_info.side_effect = Exception(
            "ERROR: [twitter] 2005220639771161077: Error(s) while querying API: Bad guest token; please report this issue"
        )

        with pytest.raises(DownloadExtractionError) as exc_info:
            await analyzer_service.analyze(
                "https://x.com/example/status/2005220639771161077"
            )

        assert exc_info.value.error.code == "twitter_guest_token"
        assert "X/Twitter 游客访问失败" in str(exc_info.value)


@pytest.mark.asyncio
async def test_analyze_classifies_captured_ytdlp_error_when_info_is_none():
    with patch("yt_dlp.YoutubeDL") as mock_ydl_cls:
        analyzer_service = make_analyzer()
        mock_ydl = mock_ydl_cls.return_value.__enter__.return_value

        def extract_info(_url, download=False):
            ydl_opts = mock_ydl_cls.call_args.args[0]
            ydl_opts["logger"].error(
                "ERROR: [twitter] 2005220639771161077: Error(s) while querying API: Bad guest token"
            )
            return None

        mock_ydl.extract_info.side_effect = extract_info

        with pytest.raises(DownloadExtractionError) as exc_info:
            await analyzer_service.analyze(
                "https://twitter.com/example/status/2005220639771161077"
            )

        assert exc_info.value.error.code == "twitter_guest_token"
