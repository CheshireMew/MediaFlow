"""Parent-owned control pipe, independent of Windows signal emulation."""
import json
import threading


def start_desktop_control(server, stream) -> threading.Thread:
    def listen():
        try:
            for line in stream:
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
