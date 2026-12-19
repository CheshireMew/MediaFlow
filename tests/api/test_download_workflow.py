import asyncio
from pathlib import Path
from types import SimpleNamespace
import threading
import time
from unittest.mock import AsyncMock

import pytest

from backend.config import settings
from backend.core.container import Services
from backend.models.media_contracts import MediaReference, TaskArtifact, TaskResult
from backend.models.settings_contracts import LLMProvider
from backend.models.subtitle_contracts import SubtitleSegment
from backend.models.task_result_contracts import DownloadOutput, PipelineOutputs
from backend.services.asr import ASRService
from backend.services.downloader.service import DownloaderService
from backend.services.workspace_outputs import completed_download, download_work_dir, publish_download


def wait_task(client, task_id):
    deadline = time.monotonic() + 8
    while time.monotonic() < deadline:
        task = client.get(f'/api/v1/tasks/{task_id}').json()
        if task['status'] in {'completed', 'failed', 'cancelled', 'paused'}:
            return task
        time.sleep(.02)
    raise AssertionError(task)


def media_result(path, task_id='download'):
    return TaskResult(success=True,
        artifacts=[TaskArtifact(kind='video', role='output', ref=MediaReference(path=str(path), name=path.name))],
        outputs=PipelineOutputs(download=DownloadOutput(id=task_id, title='演示', duration=1,
            filename=path.name, source_url='https://example.invalid/video')))


def test_selected_multi_video_download_through_queue_and_subtitle_pipeline(isolated_api_client, monkeypatch):
    client = isolated_api_client
    container = client.app.state.service_container
    ready, release = threading.Event(), threading.Event()

    class YoutubeDL:
        def __init__(self, options):
            self.options = options

        def __enter__(self):
            return self

        def __exit__(self, *_):
            pass

        def extract_info(self, url, download):
            path = Path(self.options['outtmpl'].replace('%(ext)s', 'mkv'))
            path.write_bytes(b'completed merged video')
            for hook in self.options['progress_hooks']:
                hook({'status': 'finished'})
            ready.set()
            assert release.wait(5)
            return {'_type': 'multi_video', 'entries': [
                {'id': 'selected', 'title': '演示 [clip] #1', 'ext': 'webm', 'duration': 1, 'filepath': str(path)}]}

        def prepare_filename(self, info):
            assert info['id'] == 'selected'
            return self.options['outtmpl'].replace('%(ext)s', info['ext'])

    monkeypatch.setattr('backend.services.downloader.service.yt_dlp.YoutubeDL', YoutubeDL)
    container.override(Services.DOWNLOADER, DownloaderService(
        platform_factory=SimpleNamespace(get_handler=AsyncMock(return_value=None)),
        cookie_manager=container.get(Services.COOKIE_MANAGER)))

    def transcribe(**kwargs):
        return ASRService._build_result([SubtitleSegment(id='1', start=0, end=1, text='Hello')],
            audio_path=kwargs['audio_path'], duration=1, language='en', task_id=kwargs['task_id'], progress_callback=None)

    container.override(Services.ASR, SimpleNamespace(transcribe=transcribe, close=lambda: None))
    container.override(Services.LLM_TRANSLATOR, SimpleNamespace(
        translate_segments=lambda segments, **_: [s.model_copy(update={'text': '你好'}) for s in segments], close=lambda: None))
    monkeypatch.setattr(container.get(Services.SETTINGS_MANAGER), 'get_active_llm_provider', lambda: LLMProvider(
        id='test', name='test', model='test', api_key='test', base_url='https://example.invalid/v1'))
    response = client.post('/api/v1/pipeline/run', json={'steps': [
        {'step_name': 'download', 'params': {'url': 'https://x.com/example/status/1/video/1',
            'filename': '演示 [clip] #1', 'playlist_items': '1', 'playlist_title': '不要创建合集目录'}},
        {'step_name': 'transcribe', 'params': {}}, {'step_name': 'translate', 'params': {}}]})
    assert response.status_code == 200, response.text
    task_id = response.json()['task_id']
    try:
        assert ready.wait(3)
        running = client.get(f'/api/v1/tasks/{task_id}').json()
        assert running['status'] == 'running' and running['progress'] < 100
        release.set()
        task = wait_task(client, task_id)
        assert task['status'] == 'completed', task.get('error')
        assert task['progress'] == 100
        artifacts = task['result']['artifacts']
        assert len(artifacts) == 3
        for artifact in artifacts:
            path = Path(artifact['ref']['path'])
            assert path.parent == settings.WORKSPACE_DIR and path.stat().st_size > 0
        assert {a['producer_step'] for a in artifacts} == {'download', 'transcribe', 'translate'}
        assert not any(p.is_dir() for p in settings.WORKSPACE_DIR.iterdir())
        # The published result survives reading the persisted task again.
        assert client.get(f'/api/v1/tasks/{task_id}').json()['result'] == task['result']
    finally:
        release.set()


@pytest.mark.parametrize('content', [None, b''])
def test_missing_or_empty_download_never_completes(isolated_api_client, content):
    client = isolated_api_client

    async def download(url, **kwargs):
        path = Path(kwargs['output_dir']) / 'missing.mp4'
        if content is not None:
            path.write_bytes(content)
        kwargs['progress_callback'](100, 'download_completed', {})
        await asyncio.sleep(.01)
        return media_result(path)

    client.app.state.service_container.override(Services.DOWNLOADER, SimpleNamespace(download=download))
    response = client.post('/api/v1/pipeline/run', json={'steps': [
        {'step_name': 'download', 'params': {'url': 'https://example.invalid/video'}}]})
    assert response.status_code == 200, response.text
    task = wait_task(client, response.json()['task_id'])
    assert task['status'] == 'failed' and task['progress'] < 100
    assert not task.get('result') and not list(settings.WORKSPACE_DIR.iterdir())


def test_publication_resumes_after_interruption_and_preserves_same_names(output_workspace, monkeypatch):
    first = download_work_dir('first') / '演示 [ID].mp4'
    first.write_bytes(b'first video')
    subtitle = first.with_suffix('.srt')
    subtitle.write_text('subtitle', encoding='utf-8')
    existing = output_workspace / subtitle.name
    existing.write_text('existing transcript', encoding='utf-8')
    result = media_result(first)
    result.artifacts.append(TaskArtifact(kind='subtitle', role='output',
        ref=MediaReference(path=str(subtitle), name=subtitle.name)))
    from backend.services import workspace_outputs
    rename = workspace_outputs.os.rename
    calls = []

    def interrupt(source, target):
        calls.append(str(source))
        if len(calls) == 2:
            raise OSError('simulated interruption')
        rename(source, target)

    monkeypatch.setattr(workspace_outputs.os, 'rename', interrupt)
    with pytest.raises(OSError, match='simulated interruption'):
        publish_download(result, 'first')
    monkeypatch.setattr(workspace_outputs.os, 'rename', rename)
    recovered = completed_download('first')
    assert existing.read_text('utf-8') == 'existing transcript'
    assert Path(recovered.artifacts[1].ref.path).read_text('utf-8') == 'subtitle'
    second = download_work_dir('second') / first.name
    second.write_bytes(b'second video')
    later = publish_download(media_result(second), 'second')
    assert later.artifacts[0].ref.path != recovered.artifacts[0].ref.path
    assert Path(recovered.artifacts[0].ref.path).read_bytes() == b'first video'
    assert completed_download('first') == recovered


def test_concurrent_outputs_reserve_distinct_names_even_without_task_id(output_workspace):
    from concurrent.futures import ThreadPoolExecutor
    from backend.services.workspace_outputs import reserve_output
    with ThreadPoolExecutor(max_workers=2) as pool:
        paths = list(pool.map(lambda _: reserve_output(output_workspace / 'demo.srt', None, 'transcribe'), range(2)))
    assert {p.name for p in paths} == {'demo.srt', 'demo (1).srt'}
