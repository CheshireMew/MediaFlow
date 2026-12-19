"""Runtime options for anonymous YouTube downloads (no browser profile access)."""

from __future__ import annotations

import importlib
import json
import os
import shutil
import sys
from pathlib import Path
from urllib.parse import urlsplit

from backend.config import settings


PROVIDER_VERSION = "2.0.0"


def youtube_tools_dir() -> Path:
    configured = os.environ.get("MEDIAFLOW_YOUTUBE_TOOLS_DIR")
    if configured:
        return Path(configured).expanduser().resolve()
    if os.name == "nt" and Path("D:/").exists():
        return Path("D:/Tools/MediaFlow/youtube")
    return settings.TOOL_DIR / "youtube"


def is_youtube_url(url: str) -> bool:
    try:
        host = (urlsplit(url).hostname or "").lower()
    except ValueError:
        return False
    return host in {"youtu.be", "youtube.com"} or host.endswith(".youtube.com")


def activate_youtube_packages() -> None:
    packages = youtube_tools_dir() / "python-packages"
    if packages.is_dir() and str(packages) not in sys.path:
        # Contains the provider and EJS only; yt-dlp itself keeps its runtime priority.
        sys.path.append(str(packages))
        importlib.invalidate_caches()


def prepare_provider_launcher(server: Path) -> Path:
    """Keep the provider's version probe independent of its heavy JS imports."""
    launcher = server.parent.parent / f"bgutil-launcher-{PROVIDER_VERSION}"
    build = launcher / "build"
    build.mkdir(parents=True, exist_ok=True)
    (launcher / "package.json").write_text('{"type":"commonjs"}\n', encoding="utf-8")
    package_file = json.dumps(str((server / "package.json").resolve()))
    script_url = json.dumps((server / "build" / "generate_once.js").resolve().as_uri())
    (build / "generate_once.js").write_text(
        'if (process.argv.length === 3 && process.argv[2] === "--version") {\n'
        f'  const metadata = JSON.parse(require("node:fs").readFileSync({package_file}, "utf8"));\n'
        '  console.log(metadata.version);\n'
        '} else {\n'
        f'  import({script_url}).catch(error => {{\n'
        '    console.error(error);\n'
        '    process.exitCode = 1;\n'
        '  });\n'
        '}\n',
        encoding="utf-8",
    )
    return launcher


def youtube_options(*, metadata_only: bool = False) -> dict:
    if metadata_only:
        # download=False still resolves streams by default. Link analysis only needs
        # video details or playlist entries, so keep JS and token generation out of it.
        return {
            "cachedir": str(settings.CACHE_DIR / "yt-dlp"),
            "js_runtimes": {},
            "extractor_args": {
                "youtube": {
                    "player_client": ["default"],
                    "fetch_pot": ["never"],
                    "player_skip": ["js"],
                    "skip": ["hls", "dash", "translated_subs"],
                },
            },
            "socket_timeout": 10,
            "extractor_retries": 1,
        }

    activate_youtube_packages()
    root = youtube_tools_dir()
    opts: dict = {
        "cachedir": str(settings.CACHE_DIR / "yt-dlp"),
        # An in-app yt-dlp upgrade may require a newer EJS than the bundled copy.
        # yt-dlp checks the required version and caches the official matching scripts.
        "remote_components": {"ejs:github"},
        # Let yt-dlp choose a player variant compatible with the current player.
        "extractor_args": {"youtube": {}},
    }
    runtimes = {}
    for name in ("deno", "node"):
        executable = shutil.which(name)
        if executable:
            runtimes[name] = {"path": executable}
    if runtimes:
        opts["js_runtimes"] = runtimes

    server = root / f"bgutil-{PROVIDER_VERSION}" / "server"
    if (server / "build" / "generate_once.js").is_file() and "node" in runtimes:
        # Keep the provider available without forcing every download through mweb.
        launcher = root / f"bgutil-launcher-{PROVIDER_VERSION}"
        provider_home = launcher if (launcher / "build" / "generate_once.js").is_file() else server
        opts["extractor_args"]["youtubepot-bgutilscript"] = {"server_home": [str(provider_home)]}
        os.environ.setdefault("XDG_CACHE_HOME", str(settings.CACHE_DIR))
    return opts


def youtube_playback_fallback(options: dict) -> dict | None:
    """Try the installed mobile playback provider once if default clients failed."""
    args = options.get("extractor_args", {})
    youtube = args.get("youtube", {})
    if "youtubepot-bgutilscript" not in args or youtube.get("player_client"):
        return None
    return {
        **options,
        "extractor_args": {
            **args,
            "youtube": {**youtube, "player_client": ["mweb"]},
        },
    }
