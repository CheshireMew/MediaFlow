"""One structured-request and recovery path for all translation modes."""
from backend.core.task_control import TaskControlRequested
from backend.services.translator.provider_errors import ProviderUnavailable, provider_completion
from backend.services.llm_io_logger import log_llm_messages, log_llm_response
from backend.services.translator.translation_batch_runner import checkpoint


def request_structured(*, client, model_name, messages, response_model, mode_label,
                       temperature, response_parser, cancel_check=None):
    log_llm_messages(mode_label, messages)
    checkpoint(cancel_check)
    try:
        response = provider_completion(client, cancel_check=cancel_check,
            model=model_name, response_model=response_model, messages=messages,
            temperature=temperature, max_retries=1,
        )
        checkpoint(cancel_check)
    except (TaskControlRequested, ProviderUnavailable):
        raise
    except Exception as exc:
        checkpoint(cancel_check)
        response = response_parser.recover_structured_response_from_exception(
            exc, response_model, mode_label,
        )
        if response is None:
            response = response_parser.request_raw_structured_response(
                client, model_name, messages, response_model, mode_label,
                cancel_check=cancel_check,
            )
        if response is None:
            raise
    checkpoint(cancel_check)
    log_llm_response(mode_label, response)
    return response
