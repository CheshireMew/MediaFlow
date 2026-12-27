"""Own a spawned worker and all of its descendants, including silent FFmpeg jobs."""

import os
from contextlib import contextmanager


def _windows_job(pid):
    import ctypes as ct
    from ctypes import wintypes as wt

    class Limits(ct.Structure):
        _fields_ = [
            ("process_time", ct.c_int64),
            ("job_time", ct.c_int64),
            ("flags", wt.DWORD),
            ("min_working", ct.c_size_t),
            ("max_working", ct.c_size_t),
            ("active", wt.DWORD),
            ("affinity", ct.c_size_t),
            ("priority", wt.DWORD),
            ("schedule", wt.DWORD),
            ("io", ct.c_uint64 * 6),
            ("memory", ct.c_size_t * 4),
        ]

    kernel = ct.WinDLL("kernel32", use_last_error=True)

    def api(name, result, *params):
        method = getattr(kernel, name)
        method.argtypes, method.restype = params, result
        return method

    create = api("CreateJobObjectW", wt.HANDLE, wt.LPVOID, wt.LPCWSTR)
    limits = api(
        "SetInformationJobObject", wt.BOOL, wt.HANDLE, ct.c_int, wt.LPVOID, wt.DWORD
    )
    assign = api("AssignProcessToJobObject", wt.BOOL, wt.HANDLE, wt.HANDLE)
    open_process = api("OpenProcess", wt.HANDLE, wt.DWORD, wt.BOOL, wt.DWORD)
    close = api("CloseHandle", wt.BOOL, wt.HANDLE)
    job = create(None, None)
    if not job:
        raise ct.WinError(ct.get_last_error())
    try:
        info = Limits(flags=0x2000)  # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        if not limits(job, 9, ct.byref(info), ct.sizeof(info)):
            raise ct.WinError(ct.get_last_error())
        handle = open_process(
            0x0101, False, pid
        )  # PROCESS_SET_QUOTA | PROCESS_TERMINATE
        if not handle:
            raise ct.WinError(ct.get_last_error())
        try:
            if not assign(job, handle):
                raise ct.WinError(ct.get_last_error())
        finally:
            close(handle)
        return lambda: close(job)
    except BaseException:
        close(job)
        raise


@contextmanager
def own_worker(process):
    release = None
    try:
        if os.name == "nt":
            release = _windows_job(process.pid)
        yield
    finally:
        if release:
            release()
        elif os.name == "posix":
            import signal

            try:
                os.killpg(process.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
        if process.is_alive():
            process.kill()
        process.join(timeout=5)
        if process.is_alive():
            raise RuntimeError("Download worker did not exit")
        process.close()
