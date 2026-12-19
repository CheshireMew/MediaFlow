
from backend.services.downloader.artifacts import DownloadArtifactResolver
import pytest


def test_artifact_recovery_matches_literal_brackets_and_ignores_sidecar_files(tmp_path):
    stem = "视频 #1 [4c88f739980e]"
    video = tmp_path / f"{stem}.mp4"
    video.write_bytes(b"video")
    (tmp_path / f"{stem}.info.json").write_text("{}")
    result = DownloadArtifactResolver().finalize_download(
        info={"id": "different-playlist-id"}, prepared_path=str(tmp_path / f"{stem}.NA"),
        subtitle_requested=False,
    )
    assert result.media_path == video
    assert result.recovery[0]["strategy"] == "matching_stem"


def test_artifact_recovery_uses_final_reported_path_after_container_changes(tmp_path):
    video = tmp_path / "最终文件.mkv"
    video.write_bytes(b"video")
    result = DownloadArtifactResolver().finalize_download(
        info={"id": "item", "requested_downloads": [{"filepath": str(video)}]},
        prepared_path=str(tmp_path / "before-merge.webm"), subtitle_requested=False,
    )
    assert result.media_path == video


def test_artifact_recovery_does_not_publish_a_subtitle_or_partial_download_as_video(tmp_path):
    (tmp_path / "视频 [id].mp4.part").write_bytes(b"partial")
    (tmp_path / "视频 [id].srt").write_text("subtitle")
    with pytest.raises(FileNotFoundError):
        DownloadArtifactResolver().finalize_download(
            info={"id": "id"}, prepared_path=str(tmp_path / "视频 [id].NA"),
            subtitle_requested=False,
        )


def test_artifact_name_normalization_renames_media_and_matching_subtitle_without_redecoding(tmp_path):
    media_path = tmp_path / "Patient Investor - 鈥淲on鈥檛 Replace.mp4"
    subtitle_path = tmp_path / "Patient Investor - 鈥淲on鈥檛 Replace.srt"
    media_path.write_bytes(b"video")
    subtitle_path.write_text("1\n00:00:00,000 --> 00:00:01,000\nhello\n", encoding="utf-8")

    normalized_media_path, normalized_subtitle_path = DownloadArtifactResolver()._normalize_names(
        media_path,
        subtitle_path,
        preferred_stem="Patient Investor - 鈥淲on鈥檛 Replace",
    )

    assert normalized_media_path == media_path
    assert normalized_subtitle_path == subtitle_path
    assert normalized_media_path.exists()
    assert normalized_subtitle_path.exists()


def test_artifact_name_normalization_only_sanitizes_invalid_filename_characters(tmp_path):
    media_path = tmp_path / "download.mp4"
    media_path.write_bytes(b"video")

    normalized_media_path, normalized_subtitle_path = DownloadArtifactResolver()._normalize_names(
        media_path,
        None,
        preferred_stem='Patient Investor - 鈥淎I Won鈥檛 Replace Software!鈥: Jensen Huang? <CSU>',
    )

    assert normalized_subtitle_path is None
    assert (
        normalized_media_path.name
        == "Patient Investor - 鈥淎I Won鈥檛 Replace Software!鈥_ Jensen Huang_ _CSU_.mp4"
    )
    assert normalized_media_path.exists()
    assert not media_path.exists()
