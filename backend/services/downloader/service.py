import asyncio
from typing import Optional

from backend.core.task_runtime import await_worker
from backend.models.media_contracts import TaskResult
from backend.models.task_message import TaskProgressCallback
from backend.services.cookie_manager import CookieManager
from backend.services.platforms.factory import PlatformFactory

from .executor import DownloadExecutor
from .platform_resolution import resolve_source
from .progress import CancelCheckCallback


class DownloaderService:
    def __init__(
        self,
        *,
        platform_factory: PlatformFactory,
        cookie_manager: CookieManager,
        run_worker=None,
    ):
        self._run_worker = run_worker
        self._cookie_manager = cookie_manager
        self._platform_factory = platform_factory
        self.executor = DownloadExecutor(cookie_manager=cookie_manager)

    @property
    def output_dir(self):
        return self.executor.output_dir

    async def download(
        self,
        url: str,
        proxy: Optional[str] = None,
        output_dir: Optional[str] = None,
        playlist_title: Optional[str] = None,
        playlist_items: Optional[str] = None,
        progress_callback: Optional[TaskProgressCallback] = None,
        check_cancel_callback: Optional[CancelCheckCallback] = None,
        download_subs: bool = False,
        resolution: str = "best",
        task_id: Optional[str] = None,
        cookie_file: Optional[str] = None,
        filename: Optional[str] = None,
        local_source: Optional[str] = None,
        codec: str = "best",
    ) -> TaskResult:
        source = await resolve_source(
            self._platform_factory, url, filename, resolution, download_subs, check_cancel_callback,
        )
        arguments = dict(
            **source.worker_args(), proxy=proxy, output_dir=output_dir, playlist_title=playlist_title,
            playlist_items=playlist_items, task_id=task_id, cookie_file=cookie_file,
            local_source=local_source, codec=codec,
        )
        if self._run_worker is not None:
            return await self._run_worker(
                self._cookie_manager.cookie_dir, arguments,
                progress_callback, check_cancel_callback, checkpoint=check_cancel_callback,
            )
        return await await_worker(asyncio.get_running_loop().run_in_executor(
            None, lambda: self.executor.execute(
                **arguments, progress_callback=progress_callback, check_cancel_callback=check_cancel_callback,
            ),
        ))
