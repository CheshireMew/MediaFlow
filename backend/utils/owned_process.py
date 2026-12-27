"""Poll cancellation while draining a subprocess, including silent intervals."""
import queue
import subprocess
import threading
from contextlib import contextmanager

from backend.core.owned_work import check_work_control


def terminate_process(process, *, timeout=5):
    """Stop and reap a child, escalating only if graceful shutdown times out."""
    if process is None or process.poll() is not None:
        return
    process.terminate()
    try:
        process.wait(timeout=timeout)
    except subprocess.TimeoutExpired:
        process.kill()
        process.wait(timeout=timeout)


@contextmanager
def own_process(process):
    try:
        yield process
    finally:
        if process.poll() is None:
            process.kill()
            process.communicate(timeout=10)
        for pipe in (process.stdout, process.stderr, process.stdin):
            if pipe is not None:
                pipe.close()


def run_process(command, *, check=False, capture_output=False, timeout=None, **kwargs):
    check_work_control()
    if capture_output:
        kwargs["stdout"] = kwargs["stderr"] = subprocess.PIPE
    import time

    deadline = time.monotonic() + timeout if timeout is not None else None
    with own_process(subprocess.Popen(command, **kwargs)) as process:
        while True:
            check_work_control()
            if deadline is not None and time.monotonic() >= deadline:
                raise subprocess.TimeoutExpired(command, timeout)
            try:
                stdout, stderr = process.communicate(timeout=0.1)
                break
            except subprocess.TimeoutExpired:
                continue
        result = subprocess.CompletedProcess(command, process.returncode, stdout, stderr)
        if check:
            result.check_returncode()
        return result


def wait_process(process, *, checkpoint=None):
    try:
        while True:
            check_work_control()
            if checkpoint:
                checkpoint()
            try:
                return process.wait(timeout=0.1)
            except subprocess.TimeoutExpired:
                continue
    except BaseException:
        if process.poll() is None:
            process.kill()
            process.wait(timeout=10)
        raise


def iter_output(process, *, chunk_size=None, checkpoint=None):
    messages = queue.Queue(maxsize=8)
    stopped = threading.Event()

    def read():
        try:
            while not stopped.is_set():
                chunk = process.stdout.read(chunk_size) if chunk_size else process.stdout.readline()
                while not stopped.is_set():
                    try:
                        messages.put(chunk, timeout=0.1)
                        break
                    except queue.Full:
                        continue
                if not chunk:
                    return
        except (OSError, ValueError):
            return

    reader = threading.Thread(target=read, name="owned-process-output", daemon=True)
    reader.start()
    exhausted = False
    try:
        while True:
            check_work_control()
            if checkpoint:
                checkpoint()
            try:
                chunk = messages.get(timeout=0.1)
            except queue.Empty:
                if not reader.is_alive():
                    exhausted = True
                    return
                continue
            if not chunk:
                exhausted = True
                return
            yield chunk
    finally:
        stopped.set()
        if not exhausted and process.poll() is None:
            process.kill()
            process.wait(timeout=10)
        reader.join(timeout=2)
