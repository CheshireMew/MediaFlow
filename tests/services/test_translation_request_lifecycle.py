import json
import threading
from concurrent.futures import ThreadPoolExecutor, TimeoutError as FutureTimeoutError
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from types import SimpleNamespace

import pytest

from backend.core.task_control import TaskCancelRequested
from backend.models.subtitle_contracts import SubtitleSegment
from backend.services.translator.glossary_service import GlossaryService
from backend.services.translator.llm_translator import LLMTranslator
from backend.services.translator import translation_cache


@pytest.fixture
def local_provider():
    requests = []
    release = threading.Event()
    release.set()
    two_started = threading.Event()
    lock = threading.Lock()

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_args):
            pass

        def do_POST(self):
            payload = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            with lock:
                requests.append(payload)
                serial = len(requests)
                if serial >= 2:
                    two_started.set()
            if not release.wait(3):
                self.send_error(504)
                return
            text = payload["messages"][-1]["content"]
            rows = json.loads(text) if "[TRANSLATE" not in text else json.loads(text[text.rfind("[TRANSLATE"):].split("\n", 1)[1])
            response = {
                "id": f"audit-{serial}", "object": "chat.completion", "created": 1,
                "model": payload["model"],
                "choices": [{"index": 0, "finish_reason": "tool_calls", "message": {
                    "role": "assistant", "content": None,
                    "tool_calls": [{"id": f"call-{serial}", "type": "function", "function": {
                        "name": "TranslationResponse",
                        "arguments": json.dumps({"segments": [{**row, "text": f"translation {serial}"} for row in rows]}),
                    }}],
                }}],
                "usage": {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2},
            }
            body = json.dumps(response).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    provider = SimpleNamespace(id="provider-a", base_url=f"http://127.0.0.1:{server.server_port}/v1", api_key="audit-only", model="same-model")
    try:
        yield provider, requests, release, two_started
    finally:
        release.set()
        server.shutdown()
        server.server_close()
        thread.join(2)


def make_translator(tmp_path, monkeypatch, provider):
    monkeypatch.setattr(translation_cache, "CACHE_DIR", tmp_path / "cache")
    glossary = GlossaryService(tmp_path / "glossary.json")
    translator = LLMTranslator(settings_manager=SimpleNamespace(get_active_llm_provider=lambda: provider), glossary_service=glossary)
    return translator, glossary


def test_effective_request_identity_controls_cache_reuse(tmp_path, monkeypatch, local_provider):
    provider, requests, _release, _two_started = local_provider
    translator, glossary = make_translator(tmp_path, monkeypatch, provider)
    rows = [SubtitleSegment(id="1", start=0, end=1, text="source")]
    try:
        def translate(context=None):
            return translator._translate_batch_struct(rows, "English", "standard", context_before=context)

        first = translate()
        assert translate() == first
        assert len(requests) == 1
        glossary.add_term("source", "preferred")
        assert translate() != first
        assert len(requests) == 2
        provider.id = "provider-b"
        translate()
        assert len(requests) == 3
        context = [SubtitleSegment(id="0", start=0, end=1, text="context one")]
        translate(context)
        assert len(requests) == 4
        context[0].text = "context two"
        last = translate(context)
        assert len(requests) == 5
        assert translate(context) == last
        assert len(requests) == 5
    finally:
        translator.close()


def test_cancellation_drains_real_requests_and_rejects_late_results(tmp_path, monkeypatch, local_provider):
    provider, requests, release, two_started = local_provider
    translator, _glossary = make_translator(tmp_path, monkeypatch, provider)
    release.clear()
    cancelled = threading.Event()

    def check_cancel():
        if cancelled.is_set():
            raise TaskCancelRequested("user cancelled")

    rows = [SubtitleSegment(id=str(index), start=index, end=index + 1, text="source") for index in range(4)]
    try:
        with ThreadPoolExecutor(max_workers=1) as executor:
            future = executor.submit(translator.translate_segments, rows, "English", batch_size=1, max_concurrency=2, cancel_check=check_cancel)
            try:
                assert two_started.wait(3)
                cancelled.set()
                with pytest.raises(FutureTimeoutError):
                    future.result(timeout=0.15)
                release.set()
                with pytest.raises(TaskCancelRequested):
                    future.result(timeout=3)
            finally:
                release.set()
        assert len(requests) == 2
        assert list((tmp_path / "cache").glob("*.json")) == []
    finally:
        translator.close()
