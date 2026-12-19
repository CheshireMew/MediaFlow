import pytest
from unittest.mock import MagicMock, AsyncMock, patch
from backend.services.downloader.service import DownloaderService
from backend.services.cookie_manager import CookieManager
from backend.services.platforms.base import BasePlatform
from backend.services.platforms.factory import PlatformFactory
from backend.models.download_contracts import AnalyzeResult
from backend.models.media_contracts import MediaReference, TaskArtifact, TaskResult
from backend.models.task_result_contracts import DownloadOutput, PipelineOutputs


def video_artifact(path: str) -> TaskArtifact:
    return TaskArtifact(
        kind="video",
        role="output",
        ref=MediaReference(
            path=path,
            name=path.rsplit("/", 1)[-1],
            media_kind="video",
            role="output",
        ),
    )


def make_downloader() -> DownloaderService:
    return DownloaderService(
        platform_factory=PlatformFactory(),
        cookie_manager=CookieManager(),
    )


def test_selected_playlist_download_publishes_the_actual_video(tmp_path):
    media = tmp_path / "视频 #1 [4c88f739980e].mp4"
    media.write_bytes(b"downloaded media")
    item = {
        "id": "2133453647623426121_1", "title": "视频 #1", "duration": 241.386,
        "ext": "mp4", "requested_downloads": [{"filepath": str(media)}],
    }
    info = {"_type": "playlist", "id": "2133453647623426121", "title": "多视频帖子", "entries": [item]}
    with patch("backend.services.downloader.service.yt_dlp.YoutubeDL") as constructor:
        ydl = constructor.return_value.__enter__.return_value
        ydl.extract_info.return_value = info
        ydl.prepare_filename.side_effect = lambda entry: str(media if entry is item else media.with_suffix(".NA"))
        result = make_downloader()._perform_download_sync(
            url="https://x.com/Gorden_Sun/status/2133453647623426121/video/1",
            output_dir=str(tmp_path), playlist_items="1", task_id="playlist-item",
        )
    assert result.success
    assert result.artifacts[0].ref.path == str(media)
    assert result.outputs.download.title == "视频 #1"
    assert result.outputs.download.duration == 241.386
    ydl.prepare_filename.assert_called_once_with(item)
    assert constructor.call_args.args[0]["playlist_items"] == "1"


def download_result(task_id: str, path: str, duration: float, title: str) -> TaskResult:
    return TaskResult(
        success=True,
        artifacts=[video_artifact(path)],
        outputs=PipelineOutputs(
            download=DownloadOutput(
                id=task_id,
                filename=path.rsplit("/", 1)[-1],
                duration=duration,
                title=title,
                source_url="http://example.com/video",
            )
        ),
    )


@pytest.mark.asyncio
async def test_download_uses_strategy():
    downloader_service = make_downloader()
    # Mock PlatformFactory
    with patch("backend.services.platforms.factory.PlatformFactory.get_handler", new_callable=AsyncMock) as mock_get_handler:
        # Mock a handler
        mock_handler = AsyncMock(spec=BasePlatform)
        mock_handler.analyze.return_value = AnalyzeResult(
            type="single",
            platform="mock",
            id="123",
            title="Mock Video",
            url="http://original.url",
            direct_src="http://direct.url",
            extra_info={}
        )
        mock_get_handler.return_value = mock_handler

        # Mock run_in_executor to avoid actual download
        with patch("asyncio.get_running_loop") as mock_get_loop:
            mock_loop = MagicMock()
            mock_get_loop.return_value = mock_loop
            
            # Setup run_in_executor to return immediate result
            expected_asset = download_result(
                "task1", "/tmp/Mock Video.mp4", 100, "Mock Video"
            )
            mock_loop.run_in_executor = AsyncMock(return_value=expected_asset)

            # Call download
            result = await downloader_service.download("http://example.com/video", task_id="task1")

            # Verify Strategy Used
            mock_get_handler.assert_called_once_with("http://example.com/video")
            mock_handler.analyze.assert_called_once_with("http://example.com/video")
            
            # Verify Executor Called
            assert mock_loop.run_in_executor.called
            
            # Verify Result
            assert result == expected_asset

@pytest.mark.asyncio
async def test_download_fallback_when_no_handler():
    downloader_service = make_downloader()
    with patch("backend.services.platforms.factory.PlatformFactory.get_handler", new_callable=AsyncMock) as mock_get_handler:
        mock_get_handler.return_value = None # No handler

        with patch("asyncio.get_running_loop") as mock_get_loop:
            mock_loop = MagicMock()
            mock_get_loop.return_value = mock_loop
            
            expected_asset = download_result("task2", "file.mp4", 10, "Title")
            mock_loop.run_in_executor = AsyncMock(return_value=expected_asset)

            await downloader_service.download("http://generic.com/video", task_id="task2")

            mock_get_handler.assert_called_once()
            # Verify executor called with original URL
            assert mock_loop.run_in_executor.called


@pytest.mark.asyncio
async def test_download_normalizes_x_pro_url_before_sync_download():
    downloader_service = make_downloader()
    expected_asset = download_result("task3", "file.mp4", 10, "Title")

    with (
        patch(
            "backend.services.platforms.factory.PlatformFactory.get_handler",
            new_callable=AsyncMock,
            return_value=None,
        ) as mock_get_handler,
        patch.object(
            downloader_service,
            "_perform_download_sync",
            return_value=expected_asset,
        ) as mock_sync_download,
        patch("asyncio.get_running_loop") as mock_get_loop,
    ):
        mock_loop = MagicMock()
        mock_get_loop.return_value = mock_loop
        mock_loop.run_in_executor = AsyncMock(
            side_effect=lambda _executor, callback: callback()
        )

        result = await downloader_service.download(
            "https://pro.x.com/jawwwn_/status/2062587453463007642/video/1",
            task_id="task3",
        )

    normalized_url = "https://x.com/jawwwn_/status/2062587453463007642/video/1"
    assert result == expected_asset
    mock_get_handler.assert_called_once_with(normalized_url)
    mock_sync_download.assert_called_once()
    assert mock_sync_download.call_args.kwargs["url"] == normalized_url
    assert mock_sync_download.call_args.kwargs["start_url"] == normalized_url


@pytest.mark.asyncio
async def test_download_forces_audio_settings_and_uses_suggested_episode_filename():
    downloader_service = make_downloader()
    episode_url = "https://www.xiaoyuzhoufm.com/episode/6966f416109824f9e15f3cb5"
    expected_asset = download_result("task-audio", "episode.m4a", 89, "开场白")
    mock_handler = AsyncMock(spec=BasePlatform)
    mock_handler.analyze.return_value = AnalyzeResult(
        type="single",
        platform="xiaoyuzhou",
        id="6966f416109824f9e15f3cb5",
        title="嘿，你好，生活 - 开场白",
        url=episode_url,
        direct_src="https://media.xyzcdn.net/episode.m4a",
        duration=89,
        media_kind="audio",
        suggested_filename="嘿，你好，生活 - 开场白 [6966f416109824f9e15f3cb5]",
    )

    with (
        patch.object(
            downloader_service._platform_factory,
            "get_handler",
            new=AsyncMock(return_value=mock_handler),
        ),
        patch.object(
            downloader_service,
            "_perform_download_sync",
            return_value=expected_asset,
        ) as mock_sync_download,
        patch("asyncio.get_running_loop") as mock_get_loop,
    ):
        mock_loop = MagicMock()
        mock_get_loop.return_value = mock_loop
        mock_loop.run_in_executor = AsyncMock(
            side_effect=lambda _executor, callback: callback()
        )

        result = await downloader_service.download(
            episode_url,
            resolution="1080p",
            download_subs=True,
            task_id="task-audio",
        )

    assert result == expected_asset
    mock_sync_download.assert_called_once()
    kwargs = mock_sync_download.call_args.kwargs
    assert kwargs["url"] == "https://media.xyzcdn.net/episode.m4a"
    assert kwargs["start_url"] == episode_url
    assert kwargs["resolution"] == "audio"
    assert kwargs["download_subs"] is False
    assert kwargs["filename"] == "嘿，你好，生活 - 开场白 [6966f416109824f9e15f3cb5]"
    assert kwargs["resolved_title"] == "嘿，你好，生活 - 开场白"
    assert kwargs["resolved_duration"] == 89


def test_download_retries_retryable_ytdlp_network_failure():
    downloader_service = make_downloader()

    with (
        patch.object(
            downloader_service,
            "_execute_yt_dlp_download",
            side_effect=[
                Exception("EOF occurred in violation of protocol (_ssl.c:1007)"),
                ({"title": "Recovered"}, "D:/out.mp4"),
            ],
        ) as mock_execute,
        patch("backend.services.downloader.service.time.sleep") as mock_sleep,
    ):
        result = downloader_service._execute_yt_dlp_download_with_retry(
            url="https://x.com/i/status/1",
            ydl_opts={},
            require_prepared_path=True,
            classify_url="https://x.com/i/status/1",
            operation_name="media download",
        )

    assert result == ({"title": "Recovered"}, "D:/out.mp4")
    assert mock_execute.call_count == 2
    mock_sleep.assert_called_once_with(1)


def test_download_does_not_retry_unknown_ytdlp_failure():
    downloader_service = make_downloader()

    with (
        patch.object(
            downloader_service,
            "_execute_yt_dlp_download",
            side_effect=Exception("Task cancelled by user"),
        ) as mock_execute,
        patch("backend.services.downloader.service.time.sleep") as mock_sleep,
        pytest.raises(Exception, match="Task cancelled by user"),
    ):
        downloader_service._execute_yt_dlp_download_with_retry(
            url="https://example.com/video",
            ydl_opts={},
            require_prepared_path=True,
            classify_url="https://example.com/video",
            operation_name="media download",
        )

    assert mock_execute.call_count == 1
    mock_sleep.assert_not_called()
