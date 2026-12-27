from backend.services.downloader.artifacts import (
    infer_media_file_type,
    infer_media_mime_type,
)


def test_infer_media_file_type_returns_audio_for_audio_extensions():
    assert infer_media_file_type("sample.m4a") == "audio"
    assert infer_media_file_type("sample.mp3") == "audio"


def test_infer_media_file_type_returns_video_for_video_extensions():
    assert infer_media_file_type("sample.mp4") == "video"
    assert infer_media_file_type("sample.webm") == "video"
    assert infer_media_file_type("sample.ts") == "video"


def test_infer_media_mime_type_preserves_m4a_container_type():
    assert infer_media_mime_type("sample.m4a") == "audio/mp4"
    assert infer_media_mime_type("sample.mp3") == "audio/mpeg"


def test_probes_audio_webm_and_extracts_combined_stream(tmp_path):
    import subprocess
    from backend.config import settings
    from backend.services.downloader.artifacts import DownloadArtifactResolver
    from backend.services.video.media_prober import MediaProber
    from backend.models.pipeline_contracts import DownloadParams

    resolver = DownloadArtifactResolver()
    for ext in ("webm", "mp4"):
        path = tmp_path / ("sample." + ext)
        cmd = [settings.FFMPEG_PATH, "-v", "error", "-f", "lavfi", "-i", "sine=frequency=550:duration=0.25"]
        if ext == "mp4":
            cmd += ["-f", "lavfi", "-i", "color=black:size=64x64:duration=0.25"]
        subprocess.run([*cmd, str(path)], check=True)
        files = resolver.finalize_download(info={}, prepared_path=str(path), subtitle_requested=False, audio_only=ext == "mp4")
        media = files.to_artifacts()[0]
        assert media.kind == media.ref.media_kind == "audio"
        assert media.ref.type == ("audio/webm" if ext == "webm" else "audio/mp4")
        assert [stream.kind for stream in MediaProber.probe_media(media.ref.path).streams] == ["audio"]
    params = DownloadParams(url="https://example.invalid/1", resolution="audio", download_subs=True)
    assert params.media_kind == "audio" and not params.download_subs
