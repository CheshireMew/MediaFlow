"""Shared provider clients and explicitly scoped connection-test clients."""
import hashlib
import threading
from contextlib import contextmanager

from loguru import logger


_structured_client_lock = threading.Lock()


def create_llm_client(provider, *, timeout=60.0, structured=True, client_factory=None):
    if client_factory is None:
        from openai import OpenAI
        client_factory = OpenAI
    client = client_factory(api_key=provider.api_key, base_url=provider.base_url,
                            timeout=timeout, max_retries=0)
    if not structured:
        return client
    try:
        import instructor
        # Instructor 1.15.4 removes a lazy registry entry while loading handlers.
        # Resolve it before sharing a client with concurrent translation workers.
        with _structured_client_lock:
            try:
                from instructor.v2 import Mode, Provider, mode_registry
            except ModuleNotFoundError as exc:
                if exc.name != "instructor.v2":
                    raise
            else:
                mode_registry.get_handlers(Provider.OPENAI, Mode.TOOLS)
            return instructor.patch(client)
    except BaseException:
        client.close()
        raise


@contextmanager
def temporary_llm_client(provider, *, timeout=15.0, client_factory=None):
    client = create_llm_client(provider, timeout=timeout, structured=False,
                               client_factory=client_factory)
    try:
        yield client
    finally:
        client.close()


class LlmClientProvider:
    def __init__(self, settings_manager):
        self._settings_manager = settings_manager
        self._lock = threading.RLock()
        self._clients: dict[str, tuple[object, str]] = {}
        self._closed = False

    @staticmethod
    def provider_fingerprint(provider) -> str:
        secret_digest = hashlib.sha256(provider.api_key.encode("utf-8")).hexdigest()
        identity = "\0".join((provider.id, provider.base_url.rstrip("/"), provider.model, secret_digest))
        return hashlib.sha256(identity.encode("utf-8")).hexdigest()

    def get_client(self):
        return self.get_client_for(self._settings_manager.get_active_llm_provider())

    def get_client_for(self, provider):
        with self._lock:
            if self._closed:
                raise RuntimeError("LLM client provider is closed")
            if not provider:
                logger.error("No active LLM provider found in settings.")
                return None, None
            fingerprint = self.provider_fingerprint(provider)
            if fingerprint not in self._clients:
                self._clients[fingerprint] = (create_llm_client(provider), provider.model)
            return self._clients[fingerprint]

    def identity_for(self, client) -> str:
        with self._lock:
            return next((key for key, (candidate, _model) in self._clients.items() if candidate is client),
                        f"unregistered-client:{id(client)}")

    def close(self) -> None:
        with self._lock:
            self._closed = True
            clients = [client for client, _model in self._clients.values()]
            self._clients.clear()
        for client in clients:
            try:
                client.close()
            except Exception as exc:
                logger.warning("Failed to close an LLM client cleanly: {}", exc)
