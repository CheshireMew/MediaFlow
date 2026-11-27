import os
import subprocess
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import pytest

from backend.application import editor_preview_service
from backend.application.editor_preview_service import resolve_editor_preview_media
from backend.config import settings
from backend.services.video.media_metadata import MediaInfo, MediaStream


@pytest.fixture(autouse=True)
def media_probe(monkeypatch):
    monkeypatch.setattr(editor_preview_service.EncoderCapabilities, "detect_nvenc", lambda: False)
    original = editor_preview_service.MediaProber.probe_media
    monkeypatch.setattr(editor_preview_service.MediaProber, "probe_media", lambda _: MediaInfo(
        duration=1, width=64, height=64, has_audio=False,
        streams=(MediaStream("video", codec="h264", pixel_format="yuv420p"),)))
    return original


def test_resolve_editor_preview_media_uses_original_for_browser_playable_video(tmp_path: Path):
    source = tmp_path / "source.mp4"
    source.write_bytes(b"video")

    source_ref, media_ref, remuxed = resolve_editor_preview_media(str(source))

    assert source_ref.path == str(source.resolve())
    assert media_ref.path == str(source.resolve())
    assert remuxed is False


@pytest.mark.parametrize("suffix", [".mp4", ".webm"])
@pytest.mark.parametrize("codec", ["av1", "vp9"])
@pytest.mark.parametrize("pixel_format", ["yuv420p", "yuv420p10le"])
def test_browser_supported_modern_video_does_not_require_reencoding(tmp_path, monkeypatch, suffix, codec, pixel_format):
    source = tmp_path / f"native{suffix}"
    source.write_bytes(b"native preview")
    monkeypatch.setattr(editor_preview_service.MediaProber, "probe_media", lambda _: MediaInfo(
        1, 64, 64, False, streams=(MediaStream("video", codec=codec, pixel_format=pixel_format),)))
    monkeypatch.setattr(editor_preview_service, "_create_preview", lambda *_args, **_kwargs: pytest.fail("Native video was unnecessarily reencoded"))
    _, preview, converted = resolve_editor_preview_media(str(source))
    assert preview.path == str(source.resolve()) and not converted


def test_resolve_editor_preview_media_remuxes_transport_stream(tmp_path: Path, monkeypatch):
    source = tmp_path / "source.ts"
    source.write_bytes(b"transport stream")
    monkeypatch.setattr(settings, "TEMP_DIR", tmp_path / "runtime-temp")

    def fake_run(cmd, **kwargs):
        output_path = Path(cmd[-1])
        output_path.parent.mkdir(parents=True, exist_ok=True)
        output_path.write_bytes(b"mp4 preview")
        return subprocess.CompletedProcess(cmd, 0, stdout="", stderr="")

    monkeypatch.setattr(editor_preview_service, "run_process", fake_run)

    source_ref, media_ref, remuxed = resolve_editor_preview_media(str(source))

    assert source_ref.path == str(source.resolve())
    assert Path(media_ref.path).suffix == ".mp4"
    assert Path(media_ref.path).read_bytes() == b"mp4 preview"
    assert remuxed is True


def test_resolve_editor_preview_media_coalesces_concurrent_remuxes(
    tmp_path: Path,
    monkeypatch,
):
    source = tmp_path / "source.ts"
    source.write_bytes(b"transport stream")
    monkeypatch.setattr(settings, "TEMP_DIR", tmp_path / "runtime-temp")
    run_count = 0

    def fake_run(cmd, **kwargs):
        nonlocal run_count
        run_count += 1
        time.sleep(0.02)
        output_path = Path(cmd[-1])
        output_path.write_bytes(b"mp4 preview")
        return subprocess.CompletedProcess(cmd, 0, stdout="", stderr="")

    monkeypatch.setattr(editor_preview_service, "run_process", fake_run)

    with ThreadPoolExecutor(max_workers=8) as executor:
        results = list(
            executor.map(
                lambda _: resolve_editor_preview_media(str(source)),
                range(8),
            )
        )

    assert run_count == 1
    assert all(result[1].path == results[0][1].path for result in results)


def test_resolve_editor_preview_media_prunes_expired_cache_entries(
    tmp_path: Path,
    monkeypatch,
):
    source = tmp_path / "source.ts"
    source.write_bytes(b"transport stream")
    cache_dir = tmp_path / "runtime-temp" / "editor-preview-media"
    cache_dir.mkdir(parents=True)
    expired = cache_dir / "expired.mp4"
    expired.write_bytes(b"old preview")
    old_time = time.time() - 100
    expired.touch()
    os.utime(expired, (old_time, old_time))

    monkeypatch.setattr(settings, "TEMP_DIR", tmp_path / "runtime-temp")
    monkeypatch.setattr(editor_preview_service, "PREVIEW_CACHE_MAX_AGE_SECONDS", 1)
    monkeypatch.setattr(editor_preview_service, "PREVIEW_CACHE_PRUNE_INTERVAL_SECONDS", 0)

    def fake_run(cmd, **kwargs):
        Path(cmd[-1]).write_bytes(b"mp4 preview")
        return subprocess.CompletedProcess(cmd, 0, stdout="", stderr="")

    monkeypatch.setattr(editor_preview_service, "run_process", fake_run)

    resolve_editor_preview_media(str(source))

    assert not expired.exists()


@pytest.mark.parametrize("suffix,codec", [(".wmv", "wmv2"), (".mp4", "mpeg4")])
def test_preview_transcodes_incompatible_codecs_and_reuses_the_valid_cache(tmp_path, monkeypatch, media_probe, suffix, codec):
    monkeypatch.setattr(editor_preview_service.MediaProber, "probe_media", media_probe)
    monkeypatch.setattr(settings, "TEMP_DIR", tmp_path / "runtime-temp")
    source = tmp_path / f"source{suffix}"
    subprocess.run([settings.FFMPEG_PATH, "-v", "error", "-f", "lavfi", "-i", "color=black:s=64x64:r=1",
                    "-t", "1", "-c:v", codec, str(source)], check=True, capture_output=True, timeout=10)
    updates = []
    _, preview, converted = resolve_editor_preview_media(str(source), progress_callback=lambda *event: updates.append(event))
    assert converted and preview.path != str(source)
    info = media_probe(preview.path)
    assert any(stream.codec == "h264" and stream.pixel_format == "yuv420p" for stream in info.streams)
    assert info.duration > 0
    assert ("converting", 0) in updates
    monkeypatch.setattr(editor_preview_service, "_create_preview", lambda *_args, **_kwargs: pytest.fail("cached preview must not be encoded again"))
    assert resolve_editor_preview_media(str(source))[1].path == preview.path


def test_preview_falls_back_to_transcoding_when_stream_copy_is_rejected(tmp_path, monkeypatch):
    source = tmp_path / "source.ts"
    source.write_bytes(b"controlled source")
    monkeypatch.setattr(settings, "TEMP_DIR", tmp_path / "runtime-temp")
    commands = []

    def run(command, **_kwargs):
        commands.append(command)
        if "copy" in command:
            return subprocess.CompletedProcess(command, 1, stdout="", stderr="container rejects copy")
        Path(command[-1]).write_bytes(b"converted preview")
        return subprocess.CompletedProcess(command, 0, stdout="", stderr="")

    monkeypatch.setattr(editor_preview_service, "run_process", run)
    assert resolve_editor_preview_media(str(source))[2]
    assert len(commands) == 2 and "libx264" in commands[1]


@pytest.mark.asyncio
async def test_preview_stream_disconnect_stops_the_physical_process(monkeypatch):
    import asyncio
    import sys
    from backend.application.editor_preview_stream import stream_preview_events
    from backend.core.owned_work import OwnedWorkRegistry

    processes = []
    original_popen = subprocess.Popen
    def capture_process(*args, **kwargs):
        process = original_popen(*args, **kwargs)
        processes.append(process)
        return process
    monkeypatch.setattr(editor_preview_service.subprocess, 'Popen', capture_process)
    registry = OwnedWorkRegistry()
    async def resolve(_request, *, progress_callback):
        return await registry.run(editor_preview_service._run_preview_process,
            [sys.executable, '-u', '-c', "import time; print('out_time_us=500000', flush=True); time.sleep(30)"],
            1, progress_callback, lane='interactive')
    stream = stream_preview_events(resolve, None)
    assert (await anext(stream)).progress.phase == 'probing'
    event = await asyncio.wait_for(anext(stream), 5)
    assert event.progress.progress == 50
    await asyncio.wait_for(stream.aclose(), 5)
    assert processes and processes[0].poll() is not None
    assert not registry._active


def test_preview_retries_with_cpu_when_the_gpu_encoder_fails(tmp_path, monkeypatch):
    commands = []
    monkeypatch.setattr(editor_preview_service.EncoderCapabilities, 'detect_nvenc', lambda: True)
    def run(command, **_kwargs):
        commands.append(command)
        if 'h264_nvenc' in command:
            return subprocess.CompletedProcess(command, 1, stdout='', stderr='GPU unavailable')
        Path(command[-1]).write_bytes(b'cpu preview')
        return subprocess.CompletedProcess(command, 0, stdout='', stderr='')
    monkeypatch.setattr(editor_preview_service, 'run_process', run)
    result = editor_preview_service._create_preview(tmp_path / 'source.wmv', tmp_path / 'preview.mp4', copy_streams=False)
    assert result.returncode == 0
    assert len(commands) == 2 and 'h264_nvenc' in commands[0] and 'libx264' in commands[1]


@pytest.mark.asyncio
@pytest.mark.parametrize('lock_type', ['cache', 'capacity'])
async def test_cancelled_preview_releases_its_worker_while_waiting_for_a_lock(lock_type):
    import asyncio
    import threading
    from backend.core.owned_work import OwnedWorkRegistry

    lock = threading.Lock() if lock_type == 'cache' else threading.BoundedSemaphore(1)
    lock.acquire()
    started = threading.Event()
    registry = OwnedWorkRegistry()
    def wait_for_slot():
        started.set()
        with editor_preview_service._preview_lock(lock):
            pytest.fail('A cancelled preview must not enter the occupied slot')
    task = asyncio.create_task(registry.run(wait_for_slot, lane='interactive'))
    try:
        assert await asyncio.to_thread(started.wait, 2)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await asyncio.wait_for(task, 2)
        assert not registry._active
    finally:
        lock.release()
        await registry.close()
