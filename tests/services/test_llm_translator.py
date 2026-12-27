import threading
import time
from types import SimpleNamespace

import instructor
import openai
import pytest

from backend.core.task_control import TaskCancelRequested
from backend.models.subtitle_contracts import SubtitleSegment
from backend.services.translator.llm_translator import LLMTranslator
from backend.services.translator.translation_batch_runner import (
    build_translation_batches,
)
from backend.services.translator.translation_client import TranslationClientFactory
from backend.services.translator.translation_models import (
    TranslationOutcome,
    TranslationResponse,
    TranslatorSegment,
)
from backend.services.translator.translation_validator import (
    TranslationResponseValidator,
)


class FakeSettingsManager:
    def get_active_llm_provider(self):
        return None


class FakeGlossaryService:
    def get_relevant_terms(self, _text):
        return []


def make_translator() -> LLMTranslator:
    return LLMTranslator(
        settings_manager=FakeSettingsManager(),
        glossary_service=FakeGlossaryService(),
    )


def validate_response(resp, segments, target_language):
    return TranslationResponseValidator().validate(resp, segments, target_language)


def test_model_configuration_error_never_enters_content_repair():
    from unittest.mock import Mock
    from backend.services.translator.provider_errors import ProviderUnavailable
    create = Mock(side_effect=ValueError("Model not found"))
    client = SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=create)))
    lines = [SubtitleSegment(id=i, start=i, end=i + 1, text="test") for i in range(10)]
    with pytest.raises(ProviderUnavailable):
        make_translator()._translate_with_correction(client, "unknown", "prompt", lines, "[]", "SimplifiedChinese")
    create.assert_called_once()


@pytest.mark.parametrize(("status", "count"), [(401, 1), (404, 1), (429, 3), (503, 3)])
def test_provider_failure_has_one_budget_for_ten_lines(status, count, monkeypatch):
    from unittest.mock import Mock
    from backend.services.translator.provider_errors import ProviderUnavailable
    monkeypatch.setattr("backend.services.translator.provider_errors.time.sleep", lambda _: None)
    error = RuntimeError("private endpoint data")
    error.status_code = status
    wrapped = RuntimeError("instructor retries exhausted")
    wrapped.failed_attempts = [SimpleNamespace(exception=error)]
    create = Mock(side_effect=wrapped)
    client = SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=create)))
    segments = [SubtitleSegment(id=i, start=i, end=i + 0.8, text="probe") for i in range(10)]
    with pytest.raises(ProviderUnavailable, match=f"HTTP {status}") as caught:
        make_translator()._translate_with_correction(client, "model", "prompt", segments, "[]", "SimplifiedChinese")
    assert "private endpoint data" not in str(caught.value)
    assert create.call_count == count


def test_translate_segments_empty():
    """Test translation with empty segments list."""
    llm_translator = make_translator()
    assert llm_translator.translate_segments([], "zh") == []


def test_llm_translator_init():
    """Test LLM translator initialization."""
    llm_translator = make_translator()
    from backend.config import settings
    # This might vary based on ENV, but we check if it handles config
    assert hasattr(llm_translator, "model")
    assert llm_translator.model == settings.LLM_MODEL


def test_translation_client_factory_reuses_clients_and_closes_them(monkeypatch):
    provider = SimpleNamespace(
        id="provider-1",
        base_url="https://llm.example/v1/",
        api_key="secret-one",
        model="model-one",
    )
    settings_manager = SimpleNamespace(get_active_llm_provider=lambda: provider)
    created_clients = []

    class FakeClient:
        def __init__(self, **kwargs):
            self.kwargs = kwargs
            self.close_calls = 0
            created_clients.append(self)

        def close(self):
            self.close_calls += 1

    monkeypatch.setattr(openai, "OpenAI", FakeClient)
    monkeypatch.setattr(instructor, "patch", lambda client: client)
    factory = TranslationClientFactory(settings_manager)

    first = factory.get_client()
    for _ in range(100):
        assert factory.get_client() == first

    provider.model = "model-two"
    second = factory.get_client()

    assert len(created_clients) == 2
    assert first[0] is created_clients[0]
    assert second[0] is created_clients[1]
    assert second[1] == "model-two"

    factory.close()
    assert [client.close_calls for client in created_clients] == [1, 1]


def test_client_creation_closes_raw_client_if_structured_adapter_fails(monkeypatch):
    from backend.services.llm_clients import create_llm_client
    closed = []
    raw = SimpleNamespace(close=lambda: closed.append(True))
    monkeypatch.setattr(instructor, "patch", lambda _: (_ for _ in ()).throw(RuntimeError("adapter failed")))
    with pytest.raises(RuntimeError, match="adapter failed"):
        create_llm_client(SimpleNamespace(api_key="key", base_url="https://example.invalid"),
                          client_factory=lambda **_: raw)
    assert closed == [True]


@pytest.mark.parametrize("intelligent", [False, True])
@pytest.mark.parametrize("recover_from", ["exception", "raw"])
def test_shared_structured_request_recovers_both_response_types(monkeypatch, intelligent, recover_from):
    from unittest.mock import Mock

    from backend.services.translator.structured_request import request_structured
    from backend.services.translator.translation_models import (
        IntelligentTranslationResponse,
    )
    model = IntelligentTranslationResponse if intelligent else TranslationResponse
    response = model(segments=[{"text": "translated", "time_percentage": 1.0}]) if intelligent else model(segments=[])
    create = Mock(side_effect=RuntimeError("malformed structured response"))
    parser = SimpleNamespace(
        recover_structured_response_from_exception=Mock(return_value=response if recover_from == "exception" else None),
        request_raw_structured_response=Mock(return_value=response),
    )
    result = request_structured(client=SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=create))),
        model_name="model", messages=[], response_model=model, mode_label="mode",
        temperature=0.7 if intelligent else 0.3, response_parser=parser)
    assert result is response
    assert create.call_args.kwargs["response_model"] is model
    assert create.call_args.kwargs["temperature"] == (0.7 if intelligent else 0.3)
    assert parser.request_raw_structured_response.call_count == (1 if recover_from == "raw" else 0)


def test_shared_structured_request_rejects_a_recovery_that_finishes_after_cancellation():
    from unittest.mock import Mock

    from backend.services.translator.structured_request import request_structured
    cancelled = []

    def check():
        if cancelled:
            raise TaskCancelRequested("cancelled")

    def recover(*_args, **_kwargs):
        cancelled.append(True)
        return TranslationResponse(segments=[])

    client = SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=Mock(side_effect=RuntimeError("malformed structured response")))))
    parser = SimpleNamespace(recover_structured_response_from_exception=lambda *_: None,
                             request_raw_structured_response=recover)
    with pytest.raises(TaskCancelRequested):
        request_structured(client=client, model_name="model", messages=[], response_model=TranslationResponse,
            mode_label="mode", temperature=0.3, response_parser=parser, cancel_check=check)


def test_translate_segments_fails_immediately_when_batch_translation_cannot_fallback(monkeypatch):
    llm_translator = make_translator()
    segments = [
        SubtitleSegment(id=str(i), start=float(i), end=float(i + 1), text=f"line {i}")
        for i in range(25)
    ]

    def fail_batch(*args, **kwargs):
        raise ConnectionError("Network unreachable while contacting LLM provider")

    monkeypatch.setattr(llm_translator, "_translate_batch_struct", fail_batch)

    with pytest.raises(RuntimeError, match="before single-line fallback could complete"):
        llm_translator.translate_segments(segments, "SimplifiedChinese", batch_size=10)


def test_build_translation_batches_uses_source_overlap():
    segments = [
        SubtitleSegment(id=str(i + 1), start=float(i), end=float(i + 1), text=f"line {i + 1}")
        for i in range(25)
    ]

    batches = build_translation_batches(segments, batch_size=10, mode="standard")

    assert [batch.index for batch in batches] == [1, 2, 3]
    assert batches[0].context_before is None
    assert [segment.id for segment in batches[1].context_before] == ["8", "9", "10"]
    assert [segment.id for segment in batches[2].context_before] == ["18", "19", "20"]


def test_translate_segments_parallel_batches_preserve_output_order(monkeypatch):
    llm_translator = make_translator()
    segments = [
        SubtitleSegment(id=str(i + 1), start=float(i), end=float(i + 1), text=f"line {i + 1}")
        for i in range(6)
    ]

    lock = threading.Lock()
    active_calls = 0
    peak_active_calls = 0

    def fake_translate_planned_batch(batch, target_language, mode, cancel_check=None):
        nonlocal active_calls, peak_active_calls
        with lock:
            active_calls += 1
            peak_active_calls = max(peak_active_calls, active_calls)
        time.sleep(0.02 * (4 - batch.index))
        translated = []
        for segment in batch.segments:
            updated = segment.model_copy()
            updated.text = f"translated-{segment.id}"
            translated.append(updated)
        with lock:
            active_calls -= 1
        return translated

    monkeypatch.setattr(llm_translator, "_translate_planned_batch", fake_translate_planned_batch)

    result = llm_translator.translate_segments(
        segments,
        "SimplifiedChinese",
        batch_size=2,
        max_concurrency=3,
    )

    assert [segment.id for segment in result] == ["1", "2", "3", "4", "5", "6"]
    assert [segment.text for segment in result] == [
        "translated-1",
        "translated-2",
        "translated-3",
        "translated-4",
        "translated-5",
        "translated-6",
    ]
    assert peak_active_calls >= 2


def test_translate_segments_parallel_failure_drains_already_started_batches(monkeypatch):
    llm_translator = make_translator()
    segments = [
        SubtitleSegment(id=str(i + 1), start=float(i), end=float(i + 1), text=f"line {i + 1}")
        for i in range(4)
    ]

    second_started = threading.Event()
    second_finished = threading.Event()

    def fake_translate_planned_batch(batch, target_language, mode, cancel_check=None):
        if batch.index == 1:
            assert second_started.wait(1)
            raise ConnectionError("batch 1 failed")
        second_started.set()
        time.sleep(0.4)
        second_finished.set()
        return batch.segments

    monkeypatch.setattr(llm_translator, "_translate_planned_batch", fake_translate_planned_batch)

    with pytest.raises(RuntimeError, match="Batch 1/2. Last error: batch 1 failed"):
        llm_translator.translate_segments(
            segments,
            "SimplifiedChinese",
            batch_size=2,
            max_concurrency=2,
        )

    assert second_finished.is_set()


def test_translate_segments_parallel_batches_respect_cancel_check(monkeypatch):
    llm_translator = make_translator()
    segments = [
        SubtitleSegment(id=str(i + 1), start=float(i), end=float(i + 1), text=f"line {i + 1}")
        for i in range(4)
    ]

    started_batch = threading.Event()
    cancel_checks = 0
    started_batches = []
    finished_batches = []

    def fake_translate_planned_batch(batch, target_language, mode, cancel_check=None):
        started_batches.append(batch.index)
        started_batch.set()
        time.sleep(0.4)
        finished_batches.append(batch.index)
        return batch.segments

    def cancel_check():
        nonlocal cancel_checks
        cancel_checks += 1
        if started_batch.is_set() and cancel_checks >= 3:
            raise TaskCancelRequested("Task cancelled by user")

    monkeypatch.setattr(llm_translator, "_translate_planned_batch", fake_translate_planned_batch)

    with pytest.raises(TaskCancelRequested, match="Task cancelled by user"):
        llm_translator.translate_segments(
            segments,
            "SimplifiedChinese",
            batch_size=2,
            max_concurrency=2,
            cancel_check=cancel_check,
        )

    assert started_batches
    assert sorted(finished_batches) == sorted(started_batches)


def test_validate_response_rejects_same_count_but_wrong_ids():
    segments = [
        SubtitleSegment(id="14", start=40.0, end=44.0, text="Line 14"),
        SubtitleSegment(id="15", start=44.0, end=45.0, text="Line 15"),
    ]
    resp = TranslationResponse(
        segments=[
            TranslatorSegment(id="15", source_text="Line 15", text="第15条"),
            TranslatorSegment(id="16", source_text="Line 16", text="第16条"),
        ]
    )

    is_valid, error_msg, mapped = validate_response(resp, segments, "SimplifiedChinese")

    assert is_valid is False
    assert mapped == []
    assert "Segment IDs/order did not match the input." in error_msg
    assert "Expected order: ['14', '15']." in error_msg
    assert "Received order: ['15', '16']." in error_msg
    assert "Missing IDs: ['14']." in error_msg
    assert "Extra IDs: ['16']." in error_msg


def test_validate_response_rejects_duplicate_ids():
    segments = [
        SubtitleSegment(id="14", start=40.0, end=44.0, text="Line 14"),
        SubtitleSegment(id="15", start=44.0, end=45.0, text="Line 15"),
    ]
    resp = TranslationResponse(
        segments=[
            TranslatorSegment(id="14", source_text="Line 14", text="第14条"),
            TranslatorSegment(id="14", source_text="Line 15", text="重复14"),
        ]
    )

    is_valid, error_msg, mapped = validate_response(resp, segments, "SimplifiedChinese")

    assert is_valid is False
    assert mapped == []
    assert "duplicate IDs" in error_msg


def test_translate_with_correction_falls_back_when_ids_do_not_match(monkeypatch):
    llm_translator = make_translator()
    segments = [
        SubtitleSegment(id="14", start=40.0, end=44.0, text="Line 14"),
        SubtitleSegment(id="15", start=44.0, end=45.0, text="Line 15"),
    ]

    bad_response = TranslationResponse(
        segments=[
            TranslatorSegment(id="15", source_text="Line 15", text="最后一点"),
            TranslatorSegment(id="16", source_text="Line 16", text="价格变化每天都在发生"),
        ]
    )

    class FakeCompletions:
        def __init__(self):
            self.calls = 0

        def create(self, **kwargs):
            self.calls += 1
            return bad_response

    class FakeClient:
        def __init__(self):
            self.chat = type("Chat", (), {"completions": FakeCompletions()})()

    fallback_result = [
        SubtitleSegment(id="14", start=40.0, end=44.0, text="正确14"),
        SubtitleSegment(id="15", start=44.0, end=45.0, text="正确15"),
    ]

    monkeypatch.setattr(
        llm_translator,
        "_translate_single_fallback",
        lambda *args, **kwargs: TranslationOutcome(
            segments=fallback_result,
            cacheable=True,
        ),
    )

    result = llm_translator._translate_with_correction(
        client=FakeClient(),
        model_name="test-model",
        system_prompt="test",
        segments=segments,
        input_json_str='[{"id":"14","source_text":"Line 14"},{"id":"15","source_text":"Line 15"}]',
        target_language="SimplifiedChinese",
        mode_label="Standard",
    )

    assert result.segments == fallback_result
    assert result.cacheable is True


def test_validate_response_rejects_empty_translated_text():
    segments = [
        SubtitleSegment(id="14", start=40.0, end=44.0, text="Line 14"),
    ]
    resp = TranslationResponse(
        segments=[
            TranslatorSegment(id="14", source_text="Line 14", text="   "),
        ]
    )

    is_valid, error_msg, mapped = validate_response(resp, segments, "SimplifiedChinese")

    assert is_valid is False
    assert mapped == []
    assert "must not be empty" in error_msg


def test_validate_response_rejects_source_text_shift():
    segments = [
        SubtitleSegment(id="36", start=167.0, end=169.0, text="but, you know, it's a free world,"),
        SubtitleSegment(id="37", start=169.0, end=171.0, text="and everybody can invest in those sort of things,"),
    ]
    resp = TranslationResponse(
        segments=[
            TranslatorSegment(
                id="36",
                source_text="and everybody can invest in those sort of things,",
                text="每个人都可以投资那些类型的东西，",
            ),
            TranslatorSegment(
                id="37",
                source_text="but, you know, it's a free world,",
                text="但你知道，这是一个自由的世界，",
            ),
        ]
    )

    is_valid, error_msg, mapped = validate_response(resp, segments, "SimplifiedChinese")

    assert is_valid is False
    assert mapped == []
    assert "shifted across segments" in error_msg


def test_validate_response_normalizes_casual_em_dash_for_chinese():
    segments = [
        SubtitleSegment(id="14", start=40.0, end=44.0, text="Line 14"),
    ]
    resp = TranslationResponse(
        segments=[
            TranslatorSegment(id="14", source_text="Line 14", text="这里——不是重点"),
        ]
    )

    is_valid, error_msg, mapped = validate_response(resp, segments, "SimplifiedChinese")

    assert is_valid is True
    assert error_msg == ""
    assert mapped[0].text == "这里，不是重点"


def test_translate_with_correction_recovers_broken_tool_call_json():
    llm_translator = make_translator()
    segments = [
        SubtitleSegment(
            id="19",
            start=54.76,
            end=60.50,
            text="And I've never found anyone who said no or hung up the phone when I called.",
        ),
    ]

    broken_arguments = (
        "{\"segments\": [{\"id\": \"19\", \"source_text\": "
        "\"And I've never found anyone who said no or hung up the phone when I called.\", "
        "\"text\": \"而且我从未遇到过任何人在我打电话时说\"不\"或挂断电话。\"}]}"
    )
    completion = SimpleNamespace(
        choices=[
            SimpleNamespace(
                message=SimpleNamespace(
                    content="",
                    tool_calls=[
                        SimpleNamespace(
                            function=SimpleNamespace(arguments=broken_arguments),
                        )
                    ],
                )
            )
        ]
    )

    class FakeCompletions:
        def create(self, **kwargs):
            error = RuntimeError("Invalid JSON")
            error.failed_attempts = [
                SimpleNamespace(attempt_number=1, exception=RuntimeError("Invalid JSON"), completion=completion)
            ]
            raise error

    client = SimpleNamespace(
        chat=SimpleNamespace(completions=FakeCompletions())
    )

    result = llm_translator._translate_with_correction(
        client=client,
        model_name="test-model",
        system_prompt="test",
        segments=segments,
        input_json_str="""[{"id":"19","source_text":"And I've never found anyone who said no or hung up the phone when I called."}]""",
        target_language="SimplifiedChinese",
        mode_label="Standard",
    )

    assert result.cacheable is True
    assert result.segments[0].text == '而且我从未遇到过任何人在我打电话时说"不"或挂断电话。'


def test_translate_single_fallback_uses_plain_text_completion():
    llm_translator = make_translator()
    segments = [
        SubtitleSegment(
            id="19",
            start=54.76,
            end=60.50,
            text="And I've never found anyone who said no or hung up the phone when I called.",
        ),
    ]

    completion = SimpleNamespace(
        choices=[
            SimpleNamespace(
                message=SimpleNamespace(
                    content="而且我从未遇到过任何人在我打电话时说“不”或挂断电话。",
                    tool_calls=[],
                )
            )
        ]
    )

    class FakeCompletions:
        def create(self, **kwargs):
            return completion

    client = SimpleNamespace(
        chat=SimpleNamespace(completions=FakeCompletions())
    )

    result = llm_translator._translate_single_fallback(
        client=client,
        model_name="test-model",
        segments=segments,
        target_language="SimplifiedChinese",
        mode_label="Standard",
    )

    assert result.cacheable is True
    assert result.segments[0].text == "而且我从未遇到过任何人在我打电话时说“不”或挂断电话。"


def test_translate_single_fallback_normalizes_casual_em_dash_for_chinese():
    llm_translator = make_translator()
    segments = [
        SubtitleSegment(
            id="19",
            start=54.76,
            end=60.50,
            text="And I've never found anyone who said no or hung up the phone when I called.",
        ),
    ]

    completion = SimpleNamespace(
        choices=[
            SimpleNamespace(
                message=SimpleNamespace(
                    content="而且——我从未遇到过任何人在我打电话时说“不”或挂断电话。",
                    tool_calls=[],
                )
            )
        ]
    )

    class FakeCompletions:
        def create(self, **kwargs):
            return completion

    client = SimpleNamespace(
        chat=SimpleNamespace(completions=FakeCompletions())
    )

    result = llm_translator._translate_single_fallback(
        client=client,
        model_name="test-model",
        segments=segments,
        target_language="SimplifiedChinese",
        mode_label="Standard",
    )

    assert result.cacheable is True
    assert result.segments[0].text == "而且，我从未遇到过任何人在我打电话时说“不”或挂断电话。"


@pytest.mark.parametrize("mode", ["standard", "proofread"])
def test_translate_batch_struct_skips_cache_when_fallback_keeps_source(monkeypatch, mode):
    llm_translator = make_translator()
    segments = [
        SubtitleSegment(id="19", start=54.76, end=60.50, text="source line"),
    ]

    monkeypatch.setattr(
        llm_translator._client_factory,
        "get_client",
        lambda: (SimpleNamespace(), "test-model"),
    )

    cache_put_calls = []
    monkeypatch.setattr(llm_translator._cache, "get", lambda *args, **kwargs: None)
    monkeypatch.setattr(
        llm_translator._cache,
        "put",
        lambda *args, **kwargs: cache_put_calls.append((args, kwargs)),
    )
    monkeypatch.setattr(
        llm_translator,
        "_translate_with_correction",
        lambda *args, **kwargs: TranslationOutcome(segments=segments, cacheable=False),
    )

    result = llm_translator._translate_batch_struct(
        segments=segments,
        target_language="SimplifiedChinese",
        mode=mode,
    )

    assert result == segments
    assert cache_put_calls == []


@pytest.mark.parametrize("mode", ["standard", "proofread"])
def test_translate_batch_struct_normalizes_cached_chinese_text(monkeypatch, mode):
    llm_translator = make_translator()
    segments = [
        SubtitleSegment(id="19", start=54.76, end=60.50, text="source line"),
    ]

    monkeypatch.setattr(
        llm_translator._client_factory,
        "get_client",
        lambda: (SimpleNamespace(), "test-model"),
    )

    cache_put_calls = []
    monkeypatch.setattr(
        llm_translator._cache,
        "get",
        lambda *args, **kwargs: {"19": "缓存——结果"},
    )
    monkeypatch.setattr(
        llm_translator._cache,
        "put",
        lambda *args, **kwargs: cache_put_calls.append((args, kwargs)),
    )

    result = llm_translator._translate_batch_struct(
        segments=segments,
        target_language="SimplifiedChinese",
        mode=mode,
    )

    assert result[0].text == "缓存，结果"
    assert len(cache_put_calls) == 1
    assert cache_put_calls[0][0][-1] == {"19": "缓存，结果"}


def test_intelligent_mode_recovers_broken_tool_call_json(monkeypatch):
    llm_translator = make_translator()
    segments = [
        SubtitleSegment(id="1", start=0.0, end=2.0, text='He said "no".'),
    ]

    broken_arguments = (
        "{\"segments\": [{\"text\": \"他说\"不\"。\", \"time_percentage\": 1.0}]}"
    )
    completion = SimpleNamespace(
        choices=[
            SimpleNamespace(
                message=SimpleNamespace(
                    content="",
                    tool_calls=[
                        SimpleNamespace(
                            function=SimpleNamespace(arguments=broken_arguments),
                        )
                    ],
                )
            )
        ]
    )

    class FakeCompletions:
        def create(self, **kwargs):
            error = RuntimeError("Invalid JSON")
            error.failed_attempts = [
                SimpleNamespace(
                    attempt_number=1,
                    exception=RuntimeError("Invalid JSON"),
                    completion=completion,
                )
            ]
            raise error

    monkeypatch.setattr(
        llm_translator._client_factory,
        "get_client",
        lambda: (SimpleNamespace(chat=SimpleNamespace(completions=FakeCompletions())), "test-model"),
    )

    result = llm_translator._translate_batch_struct(
        segments=segments,
        target_language="SimplifiedChinese",
        mode="intelligent",
    )

    assert len(result) == 1
    assert result[0].text == '他说"不"。'


def test_standard_and_proofread_reuse_their_own_cached_outputs(monkeypatch):
    translator = make_translator()
    client = SimpleNamespace()
    monkeypatch.setattr(translator._client_factory, "get_client", lambda: (client, "model"))
    cache, calls = {}, []
    monkeypatch.setattr(translator._cache, "get", lambda *args, **kwargs: cache.get((args[3], kwargs["request_identity"])))

    def put(*args, **kwargs):
        cache[(args[3], kwargs["request_identity"])] = args[4]

    def translate(*args, **kwargs):
        label = args[6]
        calls.append(label)
        return TranslationOutcome(segments=[segment.model_copy(update={"text": label}) for segment in args[3]], cacheable=True)

    monkeypatch.setattr(translator._cache, "put", put)
    monkeypatch.setattr(translator, "_translate_with_correction", translate)
    source = [SubtitleSegment(id="source-id", start=2.5, end=4.5, text="source")]
    for mode, expected in [("standard", "Standard"), ("proofread", "Proofread")]:
        for _ in range(2):
            result = translator._translate_batch_struct(source, "English", mode)
            assert result[0].model_dump() == {"id": "source-id", "start": 2.5, "end": 4.5, "text": expected}
    assert calls == ["Standard", "Proofread"]
