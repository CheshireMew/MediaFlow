import backend.config as config_module
import logging
import logging.config
import subprocess
import sys

import pytest

from backend.runtime.logging_config import FailedRequestFilter, HealthProbeResponse


def _isolated_settings(tmp_path, monkeypatch, **env):
    monkeypatch.setattr(config_module, "_load_env_file", lambda _path: {})
    monkeypatch.setattr(config_module.sys, "path", list(config_module.sys.path))
    monkeypatch.setenv(config_module.RUNTIME_DIR_ENV, str(tmp_path))
    for key in ("DEBUG", "LOG_LEVEL", "ENABLE_DETAILED_LLM_LOGGING"):
        monkeypatch.delenv(key, raising=False)
    for key, value in env.items():
        monkeypatch.setenv(key, value)
    return config_module.Settings()


def test_production_logging_defaults_to_info_without_llm_payloads(tmp_path, monkeypatch):
    configured = _isolated_settings(tmp_path, monkeypatch)

    assert configured.LOG_LEVEL == "INFO"
    assert configured.ENABLE_DETAILED_LLM_LOGGING is False


def test_detailed_llm_logging_requires_explicit_environment_switch(
    tmp_path,
    monkeypatch,
):
    configured = _isolated_settings(
        tmp_path,
        monkeypatch,
        ENABLE_DETAILED_LLM_LOGGING="true",
    )

    assert configured.ENABLE_DETAILED_LLM_LOGGING is True


def test_debug_mode_raises_default_log_verbosity_without_enabling_payloads(
    tmp_path,
    monkeypatch,
):
    configured = _isolated_settings(tmp_path, monkeypatch, DEBUG="true")

    assert configured.LOG_LEVEL == "DEBUG"
    assert configured.ENABLE_DETAILED_LLM_LOGGING is False


def test_settings_construction_does_not_create_runtime_state_or_mutate_process_env(
    tmp_path,
    monkeypatch,
):
    runtime_root = tmp_path / "runtime"
    monkeypatch.setattr(config_module, "_load_env_file", lambda _path: {})
    monkeypatch.setenv(config_module.RUNTIME_DIR_ENV, str(runtime_root))
    monkeypatch.delenv("HF_HOME", raising=False)

    configured = config_module.Settings()

    assert configured.RUNTIME_DIR == runtime_root
    assert not runtime_root.exists()
    assert "HF_HOME" not in config_module.os.environ

    configured.prepare_runtime_environment()
    assert configured.USER_DATA_DIR.is_dir()
    assert config_module.os.environ["HF_HOME"] == str(configured.HUGGINGFACE_CACHE_DIR)


@pytest.mark.parametrize("status", [200, 204, 206, 304])
def test_successful_http_requests_do_not_reach_console(status):
    record = logging.LogRecord("uvicorn.access", logging.INFO, "", 0,
                               '%s - "%s %s HTTP/%s" %d',
                               ("127.0.0.1:9000", "GET", "/api/v1/tasks/task", "1.1", status), None)
    assert FailedRequestFilter().filter(record) is False


@pytest.mark.parametrize(("status", "level"), [(400, logging.WARNING), (404, logging.WARNING), (500, logging.ERROR)])
def test_failed_http_requests_remain_visible_at_their_actual_severity(status, level):
    record = logging.LogRecord("uvicorn.access", logging.INFO, "", 0,
                               '%s - "%s %s HTTP/%s" %d',
                               ("127.0.0.1:9000", "GET", "/api/v1/tasks/task", "1.1", status), None)
    assert FailedRequestFilter().filter(record) is True
    assert record.levelno == level


@pytest.mark.asyncio
@pytest.mark.parametrize(("state", "error", "path", "visible"), [
    ("starting", None, "/health", False),
    ("starting", "task runtime unavailable", "/health", True),
    ("failed", "startup failed", "/health", True),
    ("starting", None, "/api/v1/tasks/", True),
])
async def test_only_expected_startup_health_probes_are_quiet(state, error, path, visible):
    results = []

    def access_record():
        return logging.LogRecord("uvicorn.access", logging.INFO, "", 0,
                                 '%s - "%s %s HTTP/%s" %d',
                                 ("local", "GET", path, "1.1", 503), None)

    async def send(message):
        if message["type"] == "http.response.start":
            assert message["status"] == 503
            results.append(FailedRequestFilter().filter(access_record()))

    response = HealthProbeResponse({"status": state, "error": error}, status_code=503)
    await response({"type": "http", "path": path}, None, send)
    assert results == [visible]
    # The per-response marker cannot hide a later unrelated failure.
    assert FailedRequestFilter().filter(access_record()) is True


def test_console_suppresses_routine_output_without_suppressing_diagnostics():
    result = subprocess.run([sys.executable, "-c", '''
import logging.config
from loguru import logger
from backend.runtime.logging_config import configure_console_logging, uvicorn_logging_config
configure_console_logging()
configure_console_logging()
from backend.services.download_errors import YtDlpErrorCapture
logging.config.dictConfig(uvicorn_logging_config())
details = []
logger.add(lambda message: details.append(str(message)), level="DEBUG", format="{message}")
secret = "https://private.example/sensitive-id?token=hidden-key"
capture = YtDlpErrorCapture()
capture.warning("user-text " + secret)
capture.error("user-text " + secret)
try:
    raise ValueError(secret + " user-text")
except ValueError:
    logger.exception("download task-73 {}", secret)
    logging.getLogger("uvicorn.error").exception("test-failure")
logging.getLogger("uvicorn.access").info('%s - "%s %s HTTP/%s" %d', "local", "GET", "/missing?text=user-text", "1.1", 404)
assert "task-73" in "".join(details) and "ValueError" in "".join(details)
assert not any(token in "".join(details) for token in ("private.example", "hidden-key", "user-text"))
for _ in range(20):
    logging.getLogger("uvicorn.access").info('%s - "%s %s HTTP/%s" %d', "local", "GET", "/tasks/t", "1.1", 200)
    logger.info("routine-info")
    logger.debug("routine-debug")
logger.bind(console_notice=True).info("ready-notice")
logger.warning("visible-warning")
logger.error("visible-error")
for _ in range(3):
    logger.bind(console_once=True).warning("repeated-advisory")
    logger.error("repeated-error")
logging.getLogger("uvicorn.error").error("server-error")
logging.getLogger("uvicorn.access").info('%s - "%s %s HTTP/%s" %d', "local", "GET", "/missing", "1.1", 404)
logging.getLogger("uvicorn.access").info('%s - "%s %s HTTP/%s" %d', "local", "GET", "/broken", "1.1", 500)
assert sum("routine-info" in item for item in details) == 20
assert sum("routine-debug" in item for item in details) == 20
assert sum("repeated-advisory" in item for item in details) == 3
'''], capture_output=True, text=True, encoding="utf-8", timeout=15)
    assert result.returncode == 0, result.stderr
    output = result.stdout + result.stderr
    assert "private.example" not in output and "hidden-key" not in output and "user-text" not in output
    assert "task-73" in output and "ValueError" in output
    assert "200 OK" not in output
    assert "routine-info" not in output
    assert "routine-debug" not in output
    assert output.count("ready-notice") == 1
    assert "visible-warning" in output
    assert "visible-error" in output
    assert output.count("repeated-advisory") == 1
    assert output.count("repeated-error") == 3
    assert "server-error" in output
    assert "404 Not Found" in output
    assert "500 Internal Server Error" in output
