import asyncio
import os
from pathlib import Path
import sys


def _ensure_project_venv():
    if getattr(sys, "frozen", False):
        return

    if sys.prefix != sys.base_prefix:
        return

    project_root = Path(__file__).resolve().parent
    if sys.platform == "win32":
        venv_python = project_root / ".venv" / "Scripts" / "python.exe"
    else:
        venv_python = project_root / ".venv" / "bin" / "python"

    if not venv_python.exists():
        return

    if Path(sys.executable).resolve() == venv_python.resolve():
        return

    os.execv(str(venv_python), [str(venv_python), str(Path(__file__).resolve()), *sys.argv[1:]])


def main():
    _ensure_project_venv()

    try:
        import uvicorn
    except ModuleNotFoundError as exc:
        if exc.name != "uvicorn":
            raise

        print("Missing backend dependencies.")
        print("Run setup.bat first, or run: npm run setup")
        raise SystemExit(1) from exc

    from backend.config import settings
    from backend.runtime.logging_config import configure_console_logging, uvicorn_logging_config

    configure_console_logging()

    if sys.argv[1:2] == ["--install-browser"]:
        settings.prepare_runtime_environment()
        from playwright.__main__ import main as install_browser
        sys.argv = ["playwright", "install", "--only-shell", "chromium", *sys.argv[2:]]
        return install_browser()

    # Critical: Force ProactorEventLoop on Windows BEFORE uvicorn starts
    if sys.platform == "win32":
        asyncio.set_event_loop_policy(asyncio.WindowsProactorEventLoopPolicy())

    try:
        # A direct import lets PyInstaller discover the ASGI entrypoint.
        from backend.main import app

        server = uvicorn.Server(uvicorn.Config(
            app, host=settings.HOST, port=settings.PORT, reload=False,
            log_config=uvicorn_logging_config(),
        ))
        if os.environ.get("MEDIAFLOW_DESKTOP_CONTROL") == "1":
            from backend.runtime.desktop_control import start_desktop_control

            start_desktop_control(server, sys.stdin)
        server.run()
        if server.lifespan.shutdown_failed or server.lifespan.startup_failed:
            raise RuntimeError("Backend lifespan did not complete successfully")
    except KeyboardInterrupt:
        pass
    except Exception as e:
        # Only print if it's not a cancellation
        if "CancelledError" not in str(type(e)):
            print(f"Server error: {e}")
        raise

if __name__ == "__main__":
    from multiprocessing import freeze_support
    freeze_support()
    main()
