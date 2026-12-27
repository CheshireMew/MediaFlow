import asyncio
from dataclasses import asdict, dataclass
from typing import Optional

from loguru import logger

from backend.core.task_control import TaskControlRequested, TaskCancelRequested
from backend.services.media_url import normalize_media_url
from backend.services.platforms.factory import PlatformFactory


@dataclass(frozen=True)
class DownloadSource:
    url: str
    start_url: str
    filename: str | None
    resolved_title: str | None
    resolved_duration: float | None
    resolution: str
    download_subs: bool

    def worker_args(self) -> dict:
        return asdict(self)


async def _analyze(operation, check_cancel):
    task = asyncio.ensure_future(operation)
    try:
        while not task.done():
            if check_cancel and check_cancel():
                raise TaskCancelRequested("Download cancelled")
            await asyncio.wait({task}, timeout=0.1)
        return task.result()
    finally:
        if not task.done():
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)


async def resolve_source(factory: PlatformFactory, url: str, filename: str | None,
                         resolution: str, download_subs: bool, check_cancel_callback) -> DownloadSource:
    url = normalize_media_url(url)

    handler = await _analyze(factory.get_handler(url), check_cancel_callback)
    final_url = url
    final_title = filename
    resolved_title: Optional[str] = None
    resolved_duration: Optional[float] = None

    if handler:
        logger.info(f"Using platform handler: {handler.__class__.__name__}")
        try:
            result = await _analyze(handler.analyze(url), check_cancel_callback)
            if result and result.type == "single":
                resolved_title = result.title
                resolved_duration = result.duration
                if result.direct_src:
                    logger.info("Resolved direct URL")
                    final_url = result.direct_src
                if not final_title:
                    final_title = result.suggested_filename or result.title
                if result.media_kind == "audio":
                    resolution = "audio"
                    download_subs = False
        except TaskControlRequested:
            raise
        except Exception as e:
            logger.error(f"Platform analysis failed, falling back to default: {type(e).__name__}")

    return DownloadSource(final_url, url, final_title, resolved_title, resolved_duration, resolution, download_subs)
