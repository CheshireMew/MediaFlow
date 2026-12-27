from __future__ import annotations

import json
import os
import socket
import subprocess
import sys
import time
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.request import urlopen


def _allocate_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as server:
        server.bind(("127.0.0.1", 0))
        return int(server.getsockname()[1])


def _wait_for_ready(url: str, process: subprocess.Popen[str], timeout: float = 90) -> dict:
    deadline = time.monotonic() + timeout
    last_status = "unreachable"
    while time.monotonic() < deadline:
        exit_code = process.poll()
        if exit_code is not None:
            raise RuntimeError(f"Production backend exited before readiness with code {exit_code}")
        try:
            with urlopen(url, timeout=2) as response:
                payload = json.load(response)
                status_code = response.status
        except HTTPError as exc:
            status_code = exc.code
            try:
                with exc:
                    payload = json.load(exc)
            except (OSError, ValueError):
                payload = {}
        except (OSError, URLError, ValueError):
            time.sleep(0.2)
            continue
        last_status = str(payload.get("status") or f"HTTP {status_code}")
        if last_status == "failed":
            raise RuntimeError(f"Production backend bootstrap failed: {payload.get('error') or 'unknown error'}")
        if status_code == 200 and last_status == "ready":
            return payload
        time.sleep(0.2)
    raise RuntimeError(f"Production backend did not become ready; last status: {last_status}")


def main() -> None:
    root = Path(__file__).resolve().parents[1]
    executable = root / "dist-desktop-backend" / "mediaflow-backend" / "mediaflow-backend.exe"
    if not executable.is_file():
        raise FileNotFoundError(f"Production backend executable not found: {executable}")

    port = _allocate_port()
    runtime_root = root / ".tmp" / f"mediaflow-backend-smoke-{os.getpid()}"
    environment = os.environ.copy()
    environment.update(
        {
            "PORT": str(port),
            "MEDIAFLOW_DESKTOP_CONTROL": "1",
            "MEDIAFLOW_RUNTIME_DIR": str(runtime_root),
            "MEDIAFLOW_RUNTIME_MAX_MANAGED_BYTES": str(4 * 1024 * 1024 * 1024),
            "MEDIAFLOW_RUNTIME_MIN_FREE_BYTES": str(512 * 1024 * 1024),
        }
    )
    process = subprocess.Popen(
        [str(executable)],
        cwd=runtime_root.parent,
        env=environment,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    ready = False
    try:
        payload = _wait_for_ready(f"http://127.0.0.1:{port}/health", process)
        ready = True
        print(f"Production backend ready: {payload}")
    finally:
        try:
            output, _ = process.communicate('{"version":1,"command":"shutdown"}\n', timeout=90)
        except subprocess.TimeoutExpired:
            process.kill()
            process.communicate(timeout=10)
            raise RuntimeError("Production backend shutdown timed out")
        if not ready or process.returncode != 0:
            if output:
                print(output[-8000:], file=sys.stderr)
            if ready:
                raise RuntimeError(f"Production backend shutdown failed ({process.returncode})")
    (executable.parent / "verified-build.json").write_text(
        json.dumps({"revision": os.environ.get("GITHUB_SHA", "local")}), encoding="utf-8")


if __name__ == "__main__":
    main()
