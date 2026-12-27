"""Keep the launcher console quiet while retaining failed requests and exceptions."""

import logging
import re
import sys
from copy import deepcopy
from contextvars import ContextVar

from loguru import logger
from starlette.responses import JSONResponse
from uvicorn.config import LOGGING_CONFIG

_console_sink_id: int | None = None
_console_notices: set[str] = set()
_expected_health_probe = ContextVar("expected_health_probe", default=False)


class HealthProbeResponse(JSONResponse):
    """A not-ready startup probe is expected; a failed health check is an error."""

    def __init__(self, content: dict, **kwargs):
        super().__init__(content, **kwargs)
        self._starting = content.get("status") == "starting" and not content.get("error")

    async def __call__(self, scope, receive, send):
        expected = self.status_code == 503 and scope.get("path") == "/health" and self._starting
        token = _expected_health_probe.set(expected)
        try:
            await super().__call__(scope, receive, send)
        finally:
            _expected_health_probe.reset(token)


_LINK = re.compile(r"(?i)(?:https?|wss?|ftp)(?:://|%3a%2f%2f)[^\s<>]+")
_SECRET = re.compile(
    r"""(?i)\b(?:authorization|cookie|token|password|api[_-]?key|access_token|signature|secret)["']?\s*[:=][^\r\n]+"""
)


def _redact(message: str) -> str:
    return _SECRET.sub("[credential]", _LINK.sub("[url]", message))


def _error_location(error_type, traceback) -> str:
    if not traceback:
        return error_type.__name__
    while traceback.tb_next:
        traceback = traceback.tb_next
    code = traceback.tb_frame.f_code
    return f"{error_type.__name__} in {code.co_name} line {traceback.tb_lineno}"


def _filter_loguru(record) -> None:
    record["message"] = _redact(record["message"])
    exception = record["exception"]
    if exception and exception.type:
        record["message"] += " | " + _error_location(exception.type, exception.traceback)
        record["exception"] = None


class ServerErrorFilter(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        record.msg = _redact(record.getMessage())
        record.args = ()
        if record.exc_info and record.exc_info[0]:
            record.msg += " | " + _error_location(record.exc_info[0], record.exc_info[2])
        record.exc_info = record.exc_text = None
        return True


class FailedRequestFilter(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        # Uvicorn access records contain client, method, path, HTTP version, status.
        if not isinstance(record.args, tuple) or len(record.args) != 5:
            return True
        try:
            status = int(record.args[4])
        except (ValueError, TypeError):
            return True
        if status < 400:
            return False
        if status == 503 and str(record.args[2]).partition("?")[0] == "/health" and _expected_health_probe.get():
            return False
        record.args = (*record.args[:2], _redact(str(record.args[2]).partition("?")[0]), *record.args[3:])
        record.levelno = logging.ERROR if status >= 500 else logging.WARNING
        record.levelname = logging.getLevelName(record.levelno)
        return True


def uvicorn_logging_config() -> dict:
    config = deepcopy(LOGGING_CONFIG)
    config["filters"] = {"failed_requests": {"()": FailedRequestFilter}}
    config["filters"]["redacted"] = {"()": ServerErrorFilter}
    config["handlers"]["default"]["filters"] = ["redacted"]
    config["handlers"]["access"]["filters"] = ["failed_requests"]
    config["loggers"]["uvicorn"]["level"] = "WARNING"
    config["loggers"]["uvicorn.error"]["level"] = "WARNING"
    return config


def configure_console_logging() -> None:
    global _console_sink_id
    if _console_sink_id is not None:
        return
    try:
        logger.remove(0)
    except ValueError:
        pass
    logger.configure(patcher=_filter_loguru)
    _console_sink_id = logger.add(
        sys.stderr,
        level="DEBUG",
        filter=_console_filter,
        backtrace=False,
        diagnose=False,
    )


def _console_filter(record) -> bool:
    if record["level"].no < logging.WARNING and not record["extra"].get("console_notice", False):
        return False
    if record["extra"].get("console_once", False):
        message = record["message"]
        if message in _console_notices:
            return False
        _console_notices.add(message)
    return True
