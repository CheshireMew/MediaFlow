"""A download is interruptible even while its extractor or FFmpeg produces no output."""

import multiprocessing
import os

from backend.core.owned_work import check_work_control
from backend.core.task_control import TaskCancelRequested
from backend.models.media_contracts import TaskResult
from backend.utils.process_tree import own_worker


def encode_worker_result(result: TaskResult) -> dict:
    # The diagnostic is internal to execution and is omitted from saved results.
    return {"result": result.model_dump(mode="json"), "error_code": result.error_code}


def decode_worker_result(payload: dict) -> TaskResult:
    return TaskResult.model_validate({**payload["result"], "error_code": payload["error_code"]})


def _download_child(pipe):
    from backend.config import settings
    from backend.services.cookie_manager import CookieManager
    from .executor import DownloadExecutor

    with pipe:
        if os.name == "posix":
            os.setsid()
        # The parent first registers this process in the desktop job, then
        # sends input over a private pipe, never via the command line.
        cookie_dir, arguments = pipe.recv()
        try:
            settings.prepare_runtime_environment()
            executor = DownloadExecutor(cookie_manager=CookieManager(cookie_dir))
            result = executor.execute(
                **arguments,
                progress_callback=lambda *args: pipe.send(("progress", args)),
            )
            pipe.send(("result", encode_worker_result(result)))
        except Exception as error:
            pipe.send(("error", type(error).__name__))


def run_download(
    cookie_dir, arguments, progress, check_cancel, *, target=_download_child
):
    context = multiprocessing.get_context("spawn")
    parent, child = context.Pipe()
    with parent, child:
        check_work_control()
        process = context.Process(
            target=target, args=(child,), name="MediaFlow download"
        )
        process.start()
        child.close()
        with own_worker(process):
            parent.send((cookie_dir, arguments))
            while True:
                check_work_control()
                if check_cancel and check_cancel():
                    raise TaskCancelRequested("Download cancelled")
                if not parent.poll(0.1):
                    if not process.is_alive():
                        raise RuntimeError("Download worker exited without a result")
                    continue
                try:
                    event, payload = parent.recv()
                except EOFError as error:
                    raise RuntimeError("Download worker disconnected") from error
                if event == "progress":
                    if progress:
                        progress(*payload)
                elif event == "result":
                    return decode_worker_result(payload)
                else:
                    raise RuntimeError(f"Download worker failed ({payload})")
