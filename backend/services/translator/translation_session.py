"""Immutable provider and glossary settings for one translation execution."""
from copy import deepcopy

from backend.models.settings_contracts import LLMProvider
from backend.utils.security import SecurityManager


def capture_translation_settings(settings_manager, glossary_service) -> dict:
    provider = settings_manager.get_active_llm_provider()
    if provider is None:
        return {"provider": None, "terms": []}
    payload = provider.model_dump(mode="json") if provider is not None else None
    if payload:
        secret = payload["api_key"]
        payload["api_key"] = SecurityManager.encrypt(secret)
        payload["api_key_encrypted"] = payload["api_key"] != secret
    return {"provider": payload, "terms": [term.model_dump(mode="json") for term in glossary_service.list_terms()]}


def provider_from_snapshot(snapshot: dict) -> LLMProvider | None:
    payload = deepcopy(snapshot.get("provider"))
    if not payload:
        return None
    if payload.pop("api_key_encrypted", False):
        payload["api_key"] = SecurityManager.decrypt(payload["api_key"])
    return LLMProvider.model_validate(payload)
