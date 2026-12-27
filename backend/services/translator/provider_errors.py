"""Keep service failures out of content recovery and per-line translation."""

import time
from json import JSONDecodeError

import httpx
from pydantic import ValidationError

from backend.core.task_control import TaskControlRequested
from backend.services.translator.translation_batch_runner import checkpoint
from backend.services.translator.translation_models import ProviderUnavailable


def _errors(error):
    seen = set()
    stack = [error]
    while stack:
        exc = stack.pop()
        if not isinstance(exc, BaseException) or id(exc) in seen:
            continue
        seen.add(id(exc))
        yield exc
        stack.extend((exc.__cause__, exc.__context__))
        for attempt in getattr(exc, "failed_attempts", None) or ():
            stack.append(getattr(attempt, "exception", None))
        last = getattr(exc, "last_attempt", None)
        if (
            last
            and callable(getattr(last, "exception", None))
            and callable(getattr(last, "done", None))
            and last.done()
        ):
            stack.append(last.exception())


def _failure(error):
    network = malformed = False
    for exc in _errors(error):
        if isinstance(exc, (TaskControlRequested, ProviderUnavailable)):
            raise exc
        status = getattr(exc, "status_code", None) or getattr(
            getattr(exc, "response", None), "status_code", None
        )
        if getattr(exc, "code", None) in (
            "insufficient_quota",
            "billing_hard_limit_reached",
        ):
            return (
                False,
                "Translation service quota exhausted. Check the provider account.",
            )
        if isinstance(status, int) and status >= 400:
            if status in (408, 429) or status >= 500:
                return (
                    True,
                    f"Translation service temporarily unavailable (HTTP {status}).",
                )
            reason = (
                "credentials and permissions"
                if status in (401, 403)
                else "model, endpoint and request settings"
            )
            return (
                False,
                f"Translation service rejected the request (HTTP {status}). Check the {reason}.",
            )
        if isinstance(exc, (OSError, httpx.TransportError)) or type(exc).__name__ in (
            "APIConnectionError",
            "APITimeoutError",
        ):
            network = True
        malformed |= (
            isinstance(exc, (ValidationError, JSONDecodeError))
            or getattr(exc, "last_completion", None) is not None
            or getattr(exc, "completion", None) is not None
            or any(
                term in str(exc).lower()
                for term in ("json", "structured response", "validation error")
            )
        )
    if network:
        return (
            True,
            "Cannot connect to the translation service. Check connectivity and the configured endpoint.",
        )
    if not malformed:
        return (
            False,
            f"Translation service call failed ({type(error).__name__}). Check provider settings.",
        )
    return None


def provider_completion(client, *, cancel_check=None, **kwargs):
    for attempt in range(3):
        checkpoint(cancel_check)
        try:
            return client.chat.completions.create(**kwargs)
        except TaskControlRequested:
            raise
        except Exception as error:
            checkpoint(cancel_check)
            failure = _failure(error)
            if failure is None:
                raise
            retryable, message = failure
            if not retryable or attempt == 2:
                raise ProviderUnavailable(message) from error
            for _ in range(5 * 2**attempt):
                checkpoint(cancel_check)
                time.sleep(0.1)
