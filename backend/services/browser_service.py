import asyncio

from playwright.async_api import async_playwright, Browser, BrowserContext
from loguru import logger
from typing import Optional
from backend.services.utils.user_agents import build_chromium_identity

class BrowserService:
    def __init__(self):
        self._browser: Optional[Browser] = None
        self._playwright = None
        self._lifecycle_lock = asyncio.Lock()
        self._contexts: set[BrowserContext] = set()
        self._contexts_drained = asyncio.Event()
        self._contexts_drained.set()
        self._stopping = False

    async def start(self):
        async with self._lifecycle_lock:
            if self._stopping:
                raise RuntimeError("Browser is shutting down")
            await self._start_locked()

    async def _start_locked(self):
        """Start the browser with stealth settings."""
        if self._browser is not None and not getattr(self._browser, "is_connected", lambda: True)():
            try:
                await self._stop_locked()
            except Exception as error:
                logger.warning("Discarding disconnected browser: {}", error)
            self._contexts.clear()
            self._contexts_drained.set()
        if self._browser is None:
            logger.info("[BrowserService] Starting Playwright with Stealth Mode...")
            self._playwright = await async_playwright().start()
            
            # Stealth Args
            args = [
                '--disable-blink-features=AutomationControlled',
                '--disable-dev-shm-usage',
                '--no-sandbox',
                '--disable-setuid-sandbox',
                '--disable-web-security',
                '--disable-features=IsolateOrigins,site-per-process',
                '--disable-infobars',
                '--window-position=0,0',
                '--ignore-certificate-errors',
                '--disable-renderer-backgrounding',
            ]
            
            try:
                self._browser = await self._playwright.chromium.launch(headless=True, args=args)
            except BaseException as error:
                await self._stop_locked()
                if "Executable doesn't exist" in str(error) or "playwright install" in str(error):
                    from backend.models.application_errors import DependencyUnavailableError
                    raise DependencyUnavailableError(
                        "Chromium is missing. Run setup.bat or resources\\backend\\mediaflow-backend.exe --install-browser",
                        code="browser_missing") from error
                raise
            logger.info("[BrowserService] Stealth Browser started.")

    async def stop(self):
        async with self._lifecycle_lock:
            self._stopping = True
        await self._contexts_drained.wait()
        async with self._lifecycle_lock:
            try:
                await self._stop_locked()
            finally:
                self._stopping = False

    async def _stop_locked(self):
        browser, self._browser = self._browser, None
        playwright, self._playwright = self._playwright, None
        try:
            if browser:
                await browser.close()
        finally:
            if playwright:
                await playwright.stop()
        logger.info("[BrowserService] Browser stopped.")

    async def get_stealth_context(self, user_agent: str = None) -> BrowserContext:
        """
        Public method to get a stealth context.
        Internal _create_stealth_context logic promoted to public/shared use.
        """
        async with self._lifecycle_lock:
            if self._stopping:
                raise RuntimeError("Browser is shutting down")
            await self._start_locked()
            return await self._create_stealth_context(user_agent)

    async def _create_stealth_context(self, user_agent: str = None) -> BrowserContext:
        """Create a browser context with advanced stealth configurations."""
        identity = build_chromium_identity(self._browser.version, user_agent)
        context = await self._browser.new_context(**identity.context_options())
        self._contexts.add(context)
        self._contexts_drained.clear()

        def released(*_):
            self._contexts.discard(context)
            if not self._contexts:
                self._contexts_drained.set()

        context.on("close", released)
        
        # 3. Inject Stealth Scripts (Mask WebDriver)
        try:
            await context.add_init_script("""
            // Mask WebDriver
            Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
            
            """)
            await context.set_extra_http_headers(identity.extra_http_headers())
        except BaseException:
            await context.close()
            raise
            
        return context
