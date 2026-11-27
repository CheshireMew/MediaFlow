from unittest.mock import Mock

import pytest

from backend.core.task_control import TaskCancelRequested
from backend.services.asr.audio_preparation import AsrAudioPreparer
from backend.services.video.media_prober import MediaInfo, MediaProbeError, MediaProber
from backend.utils.audio_processor import AudioProcessor


def test_audio_and_video_accessors_use_the_same_fallback_and_channel_metadata(monkeypatch):
    monkeypatch.setattr(MediaProber, "_probe", Mock(side_effect=FileNotFoundError("ffprobe")))
    monkeypatch.setattr(MediaProber, "_ffmpeg_probe_output", lambda _: (
        "Duration: 00:00:12.500, start: 0.0\n"
        "Stream #0:0: Video: h264, yuv420p, 1080x1920\n"
        "displaymatrix: rotation of -90.00 degrees\n"
        "Stream #0:1: Audio: aac, 48000 Hz, stereo, fltp"
    ))
    assert AudioProcessor.get_audio_duration("source") == MediaProber.get_duration("source") == 12.5
    info = MediaProber.probe_media("source")
    assert (info.width, info.height, info.channels, info.sample_rate) == (1920, 1080, 2, 48000)
    assert [stream.kind for stream in info.streams] == ["video", "audio"]


def test_probe_failure_is_not_reported_as_zero_duration(monkeypatch):
    monkeypatch.setattr(MediaProber, "_probe", Mock(side_effect=OSError("ffprobe")))
    monkeypatch.setattr(MediaProber, "_ffmpeg_probe_output", lambda _: "invalid input")
    for operation in (AudioProcessor.get_audio_duration, MediaProber.get_duration,
                      MediaProber.has_audio, MediaProber.probe_resolution):
        with pytest.raises(MediaProbeError):
            operation("broken")


def test_probe_cancellation_does_not_launch_a_fallback(monkeypatch):
    monkeypatch.setattr(MediaProber, "_probe", Mock(side_effect=TaskCancelRequested("cancelled")))
    fallback = Mock()
    monkeypatch.setattr(MediaProber, "_ffmpeg_probe_output", fallback)
    with pytest.raises(TaskCancelRequested):
        MediaProber.probe_media("source")
    fallback.assert_not_called()


def test_preparation_reuses_metadata_supplied_by_the_use_case(monkeypatch, tmp_path):
    source = tmp_path / "source.wav"
    source.write_bytes(b"controlled audio")
    probe = Mock(side_effect=AssertionError("metadata must not be probed twice"))
    monkeypatch.setattr(MediaProber, "probe_media", probe)
    runner = Mock()
    monkeypatch.setattr("backend.services.asr.audio_preparation.run_process", runner)
    output = tmp_path / "prepared.flac"
    assert AsrAudioPreparer.prepare_for_transcription(
        str(source), output, media_info=MediaInfo(12.5, 1920, 1080, True, channels=1),
    ) == output
    probe.assert_not_called()
    assert runner.call_count == 1
