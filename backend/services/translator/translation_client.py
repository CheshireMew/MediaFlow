"""Compatibility import; client ownership is shared across LLM use cases."""
from backend.services.llm_clients import LlmClientProvider as TranslationClientFactory

__all__ = ["TranslationClientFactory"]
