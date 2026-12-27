"""Parent-owned control pipe, independent of Windows signal emulation."""
from contextlib import contextmanager, nullcontext
import json
import os
import sys
import threading


def _control_reader(stream):
    if os.name != "nt" or stream is not sys.stdin:
        return nullcontext(stream)

    # A pending read on Windows stdin can block a spawned Python worker during
    # interpreter startup. Keep the desktop pipe private and let children see NUL.
    fd = stream.fileno()
    with open(os.devnull, "rb") as empty:
        reader = os.fdopen(os.dup(fd), "r", encoding="utf-8", errors="replace")
        try:
            os.dup2(empty.fileno(), fd, inheritable=False)
        except OSError:
            reader.close()
            raise
    return reader


def start_desktop_control(server, stream) -> threading.Thread:
    reader = _control_reader(stream)

    def listen():
        try:
            with reader as commands:
                for line in commands:
                    try:
                        command = json.loads(line)
                    except ValueError:
                        continue
                    if command == {"version": 1, "command": "shutdown"}:
                        break
        finally:
            # EOF also means the owning desktop process has gone away.
            server.should_exit = True

    thread = threading.Thread(target=listen, name="desktop-control", daemon=True)
    thread.start()
    return thread


@contextmanager
def own_runtime(runtime_dir):
    """Hold an OS lock through recovery, task execution and shutdown, including ASGI launches."""
    runtime_dir.mkdir(parents=True, exist_ok=True)
    with (runtime_dir / ".mediaflow.lock").open("a+b") as handle:
        handle.seek(0)
        try:
            if os.name == "nt":
                import msvcrt
                msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as exc:
            raise RuntimeError("MediaFlow runtime is busy. Close the other instance first.") from exc
        yield
