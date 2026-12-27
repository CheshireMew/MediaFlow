import hashlib
import json
from collections.abc import Callable
from contextvars import ContextVar
from copy import deepcopy
from typing import Literal

from loguru import logger

from backend.config import settings
from backend.core.task_control import TaskControlRequested
from backend.models.glossary_contracts import GlossaryTerm
from backend.models.subtitle_contracts import SubtitleSegment
from backend.services.llm_clients import LlmClientProvider
from backend.services.translator.provider_errors import ProviderUnavailable, provider_completion
from backend.services.llm_io_logger import log_llm_messages, log_llm_response
from backend.services.translator.intelligent_timing import map_intelligent_timing
from backend.services.translator.structured_request import request_structured
from backend.services.translator.translation_batch_runner import (
    build_translation_batches,
    checkpoint,
    normalize_batch_size,
    resolve_max_concurrency,
    run_translation_batches,
)
from backend.services.translator.translation_cache import TranslationCache
from backend.services.translator.translation_models import (
    IntelligentTranslationResponse,
    TranslationBatch,
    TranslationOutcome,
    TranslationResponse,
)
from backend.services.translator.translation_prompts import TranslationPromptBuilder
from backend.services.translator.translation_response_parser import (
    TranslationResponseParser,
)
from backend.services.translator.translation_session import provider_from_snapshot
from backend.services.translator.translation_validator import (
    TranslationResponseValidator,
)

_execution_session = ContextVar("translation_execution_session", default=None)


class LLMTranslator:
    def __init__(self, *, settings_manager, glossary_service, client_provider=None):
        self._cache = TranslationCache()
        self.model = settings.LLM_MODEL
        self._glossary_service = glossary_service
        self._owns_clients = client_provider is None
        self._client_factory = client_provider if client_provider is not None else LlmClientProvider(settings_manager)
        self._prompt_builder = TranslationPromptBuilder()
        self._response_parser = TranslationResponseParser()
        self._response_validator = TranslationResponseValidator()

    def close(self) -> None:
        if self._owns_clients:
            self._client_factory.close()

    def _translate_planned_batch(
        self,
        batch: TranslationBatch,
        target_language: str,
        mode: str,
        cancel_check: Callable[[], None] | None = None,
    ) -> list[SubtitleSegment]:
        self._checkpoint(cancel_check)
        return self._translate_batch_struct(
            batch.segments,
            target_language,
            mode,
            context_before=batch.context_before,
            cancel_check=cancel_check,
        )

    @staticmethod
    def _checkpoint(cancel_check: Callable[[], None] | None) -> None:
        checkpoint(cancel_check)

    def _translate_single_fallback(
        self,
        client,
        model_name: str,
        segments: list[SubtitleSegment],
        target_language: str,
        mode_label: str,
        cancel_check: Callable[[], None] | None = None,
    ) -> TranslationOutcome:
        logger.warning(f"[LLM] {mode_label}: falling back to single-line translation for {len(segments)} segments")
        result = []
        failed_ids = []
        for segment in segments:
            self._checkpoint(cancel_check)
            try:
                messages = self._prompt_builder.build_single_line_messages(
                    segment,
                    target_language,
                    mode_label,
                )
                request_label = f"{mode_label} single [{segment.id}]"
                log_llm_messages(request_label, messages)
                completion = provider_completion(client, cancel_check=cancel_check,
                    model=model_name,
                    messages=messages,
                    temperature=0.3,
                    max_retries=1,
                )
                self._checkpoint(cancel_check)
                log_llm_response(request_label, completion)
                translated_text = self._response_parser.extract_plain_text_from_completion(completion)
                if translated_text:
                    result.append(
                        self._response_validator.map_segment(
                            segment,
                            translated_text,
                            target_language=target_language,
                        )
                    )
                else:
                    logger.warning(f"[LLM] Single-line returned empty text for [{segment.id}]")
                    failed_ids.append(str(segment.id))
            except (TaskControlRequested, ProviderUnavailable):
                raise
            except Exception as exc:  # noqa: BLE001 - provider SDK errors require fallback
                self._checkpoint(cancel_check)
                logger.warning(f"[LLM] Single-line failed for [{segment.id}]: {type(exc).__name__}")
                failed_ids.append(str(segment.id))
        if failed_ids:
            raise RuntimeError(
                f"Translation incomplete: {len(failed_ids)}/{len(segments)} segments failed "
                f"(IDs: {', '.join(failed_ids[:20])}). No subtitle output was published."
            )
        return TranslationOutcome(segments=result, cacheable=True)

    def _translate_with_correction(
        self,
        client,
        model_name: str,
        system_prompt: str,
        segments: list[SubtitleSegment],
        input_json_str: str,
        target_language: str,
        mode_label: str = "Standard",
        cancel_check: Callable[[], None] | None = None,
    ) -> TranslationOutcome:
        segment_count = len(segments)
        messages = [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": input_json_str},
        ]
        try:
            resp = request_structured(
                client=client, model_name=model_name, messages=messages,
                response_model=TranslationResponse, mode_label=mode_label,
                temperature=0.3, response_parser=self._response_parser,
                cancel_check=cancel_check,
            )
        except (TaskControlRequested, ProviderUnavailable):
            raise
        except Exception as exc:
            self._checkpoint(cancel_check)
            logger.warning(f"[LLM] {mode_label}: batch request failed, falling back to single-line: {type(exc).__name__}")
            return self._translate_single_fallback(
                client, model_name, segments, target_language, mode_label,
                cancel_check=cancel_check,
            )

        logger.info(f"[LLM IO] {mode_label}: input {segment_count}, output {len(resp.segments)}")

        is_valid, _, mapped = self._response_validator.validate(resp, segments, target_language)
        if is_valid:
            return TranslationOutcome(segments=mapped, cacheable=True)

        logger.warning(f"[LLM] {mode_label}: validation failed, falling back to single-line")
        return self._translate_single_fallback(
            client,
            model_name,
            segments,
            target_language,
            mode_label,
            cancel_check=cancel_check,
        )

    def _translate_batch_struct(
        self,
        segments: list[SubtitleSegment],
        target_language: str,
        mode: Literal["standard", "proofread", "intelligent"],
        context_before: list[SubtitleSegment] | None = None,
        cancel_check: Callable[[], None] | None = None,
    ) -> list[SubtitleSegment]:
        self._checkpoint(cancel_check)
        session = _execution_session.get()
        client, model_name = session[0] if session else self._client_factory.get_client()
        if not client:
            raise ValueError("LLM Client not initialized (Check Settings)")

        subtitle_rows = [{"id": str(segment.id), "source_text": segment.text} for segment in segments]
        subtitle_dict = {row["id"]: row["source_text"] for row in subtitle_rows}
        segment_count = len(segments)

        user_content = self._prompt_builder.build_user_content(subtitle_rows, mode, context_before)
        text = " ".join(subtitle_dict.values())
        relevant_terms = ([term for term in session[1] if term.source.lower() in text.lower()]
                          if session and session[1] is not None else self._glossary_service.get_relevant_terms(text))
        base_system_prompt = self._prompt_builder.build_base_system_prompt(target_language, relevant_terms)
        if mode == "proofread":
            system_prompt = self._prompt_builder.build_proofread_system_prompt(
                base_system_prompt, segment_count, bool(context_before),
            )
        elif mode == "intelligent":
            system_prompt = self._prompt_builder.build_intelligent_system_prompt(base_system_prompt, target_language)
        else:
            system_prompt = self._prompt_builder.build_standard_system_prompt(
                base_system_prompt, segment_count, bool(context_before),
            )
        request_identity = hashlib.sha256(json.dumps(
            [self._client_factory.identity_for(client), system_prompt, user_content],
            ensure_ascii=False,
        ).encode("utf-8")).hexdigest()

        if mode in ("standard", "proofread"):
            cached = self._cache.get(subtitle_dict, model_name, target_language, mode, request_identity=request_identity)
            if cached:
                normalized_cached = {
                    str(segment.id): self._response_validator.map_segment(
                        segment,
                        cached.get(str(segment.id), segment.text),
                        target_language=target_language,
                    ).text
                    for segment in segments
                }
                if normalized_cached != cached:
                    self._checkpoint(cancel_check)
                    self._cache.put(subtitle_dict, model_name, target_language, mode, normalized_cached, request_identity=request_identity)
                self._checkpoint(cancel_check)
                return [
                    self._response_validator.map_segment(
                        segment,
                        normalized_cached.get(str(segment.id), segment.text),
                        target_language=target_language,
                    )
                    for segment in segments
                ]

        if mode in ("standard", "proofread"):
            outcome = self._translate_with_correction(
                client,
                model_name,
                system_prompt,
                segments,
                user_content,
                target_language,
                "Standard" if mode == "standard" else "Proofread",
                cancel_check=cancel_check,
            )
            self._checkpoint(cancel_check)
            if outcome.cacheable:
                self._cache.put(
                    subtitle_dict,
                    model_name,
                    target_language,
                    mode,
                    {str(segment.id): segment.text for segment in outcome.segments},
                    request_identity=request_identity,
                )
            return outcome.segments

        if mode == "intelligent":
            return self._translate_intelligent(client, model_name, system_prompt, user_content,
                                               segments, target_language, cancel_check)

        return segments

    def _translate_intelligent(self, client, model_name, system_prompt, user_content,
                               segments, target_language, cancel_check):
        messages = [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_content},
        ]
        resp = request_structured(
            client=client, model_name=model_name, messages=messages,
            response_model=IntelligentTranslationResponse, mode_label="Intelligent",
            temperature=0.7, response_parser=self._response_parser,
            cancel_check=cancel_check,
        )
        logger.info(f"[LLM IO] Intelligent: input {len(segments)} -> output {len(resp.segments)}")

        return map_intelligent_timing(resp, segments, target_language, cancel_check)

    def translate_segments(
        self,
        segments: list[SubtitleSegment],
        target_language: str,
        mode: str = "standard",
        batch_size: int = 10,
        progress_callback=None,
        max_concurrency: int | None = None,
        cancel_check: Callable[[], None] | None = None,
        execution_settings: dict | None = None,
    ) -> list[SubtitleSegment]:
        if not segments:
            logger.warning("[Translate] Received empty segments list.")
            return []

        cancel_check = cancel_check or getattr(progress_callback, "checkpoint", None)
        self._cache.cleanup()
        self._checkpoint(cancel_check)

        effective_mode = mode if mode in ["standard", "intelligent", "proofread"] else "standard"
        normalized_batch_size = normalize_batch_size(batch_size)
        batches = build_translation_batches(segments, normalized_batch_size, effective_mode)
        total_batches = len(batches)
        resolved_max_concurrency = resolve_max_concurrency(total_batches, max_concurrency)

        logger.info(
            f"Starting translation: {len(segments)} segments, mode={effective_mode}, "
            f"batch_size={normalized_batch_size}, batches={total_batches}, "
            f"max_concurrency={resolved_max_concurrency}"
        )

        if execution_settings is not None:
            session = (self._client_factory.get_client_for(provider_from_snapshot(execution_settings)),
                       [GlossaryTerm.model_validate(term) for term in execution_settings["terms"]])
        else:
            list_terms = getattr(self._glossary_service, "list_terms", None)
            session = (self._client_factory.get_client(), deepcopy(list_terms()) if callable(list_terms) else None)

        def translate_batch(*args):
            token = _execution_session.set(session)
            try:
                return self._translate_planned_batch(*args)
            finally:
                _execution_session.reset(token)

        translated_segments = run_translation_batches(
            batches=batches,
            target_language=target_language,
            mode=effective_mode,
            max_concurrency=resolved_max_concurrency,
            translate_batch=translate_batch,
            progress_callback=progress_callback,
            cancel_check=cancel_check,
        )

        if effective_mode == "intelligent":
            for index, segment in enumerate(translated_segments):
                segment.id = str(index + 1)

        logger.info(f"[Translate] Done. Total segments: {len(translated_segments)}")

        if progress_callback:
            progress_callback(100, "translation_completed", {})

        return translated_segments
