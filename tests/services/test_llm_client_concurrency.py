"""Exercise the real SDK in a fresh process before Instructor handlers are loaded."""
from pathlib import Path
import subprocess
import sys
import textwrap


def test_first_parallel_structured_requests_initialize_before_workers_start():
    script = textwrap.dedent('''
        import json
        import threading
        import time
        from concurrent.futures import ThreadPoolExecutor
        from types import SimpleNamespace

        import httpx
        from openai import OpenAI
        from pydantic import BaseModel
        from instructor.v2.core.registry import mode_registry
        from instructor.v2.core.mode import Mode
        from instructor.v2.core.providers import Provider
        from backend.services.llm_clients import create_llm_client

        # Widen the upstream import race so the old patch() path fails reliably.
        key = (Provider.OPENAI, Mode.TOOLS)
        loader = mode_registry._lazy_loaders[key]
        def slow_loader():
            time.sleep(0.2)
            return loader()
        mode_registry._lazy_loaders[key] = slow_loader

        class Translation(BaseModel):
            text: str

        http_barrier = threading.Barrier(3)
        requests = []
        def respond(request):
            body = json.loads(request.content)
            requests.append(body)
            http_barrier.wait(timeout=5)
            return httpx.Response(200, json={
                'id': 'test', 'created': 0, 'model': 'test', 'object': 'chat.completion',
                'choices': [{'index': 0, 'finish_reason': 'tool_calls', 'message': {
                    'role': 'assistant', 'content': None, 'tool_calls': [{
                        'id': 'translation', 'type': 'function', 'function': {
                            'name': body['tools'][0]['function']['name'],
                            'arguments': json.dumps({'text': '测试译文'}),
                        },
                    }],
                }}],
            })

        def factory(**kwargs):
            return OpenAI(**kwargs, http_client=httpx.Client(transport=httpx.MockTransport(respond)))

        client = create_llm_client(SimpleNamespace(api_key='test', base_url='https://example.invalid/v1'),
                                   client_factory=factory)
        start = threading.Barrier(3)
        def translate(_):
            start.wait(timeout=5)
            return client.chat.completions.create(model='test', response_model=Translation,
                messages=[{'role': 'user', 'content': 'Translate test'}], max_retries=0).text

        try:
            with ThreadPoolExecutor(max_workers=3) as workers:
                results = list(workers.map(translate, range(3)))
            assert results == ['测试译文'] * 3
            assert len(requests) == 3
        finally:
            client.close()
        print('All three first-use requests reached the mock provider concurrently')
    ''')
    result = subprocess.run(
        [sys.executable, "-X", "utf8", "-B", "-c", script],
        cwd=Path(__file__).resolve().parents[2],
        capture_output=True, text=True, encoding="utf-8", timeout=30,
    )
    assert result.returncode == 0, result.stdout + result.stderr
