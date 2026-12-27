import pytest
import threading
from types import SimpleNamespace
from unittest.mock import AsyncMock
from http.server import SimpleHTTPRequestHandler, HTTPServer
from backend.core.container import container, Services
from backend.services.browser_service import BrowserService
from backend.services.sniffer import NetworkSniffer


async def test_browser_recovers_after_a_previous_shared_browser_disconnects(monkeypatch):
    stale = SimpleNamespace(is_connected=lambda: False, close=AsyncMock())
    previous = SimpleNamespace(stop=AsyncMock())
    fresh = SimpleNamespace(is_connected=lambda: True, close=AsyncMock())
    current = SimpleNamespace(chromium=SimpleNamespace(launch=AsyncMock(return_value=fresh)), stop=AsyncMock())
    monkeypatch.setattr("backend.services.browser_service.async_playwright", lambda: SimpleNamespace(start=AsyncMock(return_value=current)))
    service = BrowserService()
    service._browser, service._playwright = stale, previous
    service._contexts.add(object())
    service._contexts_drained.clear()
    await service.start()
    assert service._browser is fresh
    previous.stop.assert_awaited_once()
    assert not service._contexts and service._contexts_drained.is_set()
    await service.stop()


async def test_failed_browser_launch_releases_the_driver_and_allows_retry(monkeypatch):
    first = SimpleNamespace(chromium=SimpleNamespace(launch=AsyncMock(side_effect=RuntimeError("launch failed"))), stop=AsyncMock())
    fresh = SimpleNamespace(close=AsyncMock(), is_connected=lambda: True)
    second = SimpleNamespace(chromium=SimpleNamespace(launch=AsyncMock(return_value=fresh)), stop=AsyncMock())
    start = AsyncMock(side_effect=[first, second])
    monkeypatch.setattr("backend.services.browser_service.async_playwright", lambda: SimpleNamespace(start=start))
    service = BrowserService()
    with pytest.raises(RuntimeError, match="launch failed"):
        await service.start()
    first.stop.assert_awaited_once()
    assert service._browser is None and service._playwright is None
    await service.start()
    assert service._browser is fresh
    await service.stop()

# --- Local Server Setup ---
HTML_CONTENT = b"""
<html>
<head><title>E2E Test Page</title></head>
<body>
    <h1>Hello World</h1>
    <video src="/test_video_with_very_long_name_to_pass_sniff_filter_logic_which_requires_50_chars.mp4" autoplay loop muted></video>
    <script>
        console.log("Page Loaded");
    </script>
</body>
</html>
"""

class MockRequestHandler(SimpleHTTPRequestHandler):
    def do_GET(self):
        if self.path == "/":
            self.send_response(200)
            self.send_header("Content-type", "text/html")
            self.end_headers()
            self.wfile.write(HTML_CONTENT)
        elif self.path == "/test_video_with_very_long_name_to_pass_sniff_filter_logic_which_requires_50_chars.mp4":
            self.send_response(200)
            self.send_header("Content-type", "video/mp4")
            self.end_headers()
            self.wfile.write(b"fake video content")
        else:
            self.send_response(404)
            self.end_headers()

    def log_message(self, format, *args):
        pass # Silence logs

@pytest.fixture(scope="module")
def local_server():
    # Start server in thread
    server = HTTPServer(("127.0.0.1", 0), MockRequestHandler)
    port = server.server_port
    thread = threading.Thread(target=server.serve_forever)
    thread.daemon = True
    thread.start()
    
    base_url = f"http://127.0.0.1:{port}"
    yield base_url
    
async def _ensure_clean_browser():
    browser_service = container.get(Services.BROWSER)
    try:
        if browser_service._browser or browser_service._playwright:
            await browser_service.stop()
    except:
        pass

# --- Tests ---

@pytest.mark.asyncio
async def test_browser_sniffing(local_server):
    container.clear()
    container.register(Services.BROWSER, BrowserService)
    container.register(
        Services.SNIFFER,
        lambda: NetworkSniffer(container.get(Services.BROWSER)),
    )
    browser_service = container.get(Services.BROWSER)
    sniffer = container.get(Services.SNIFFER)
    await _ensure_clean_browser()
    try:
        # Test Sniffing Logic
        try:
            await browser_service.start()
        except PermissionError as e:
            pytest.skip(f"Playwright subprocess not permitted in this environment: {e}")
        
        # We need a longer timeout for sniffing usually, but local is fast
        result = await sniffer.sniff(url=local_server, timeout=10)
        
        assert result is not None, "Sniffer returned None"
        assert "test_video_with_very_long_name" in result["url"]
        assert result["title"] == "E2E Test Page"
    finally:
        await browser_service.stop()
        container.clear()


@pytest.mark.asyncio
async def test_missing_chromium_has_repair_command(tmp_path, monkeypatch):
    from backend.models.application_errors import DependencyUnavailableError
    monkeypatch.setenv("PLAYWRIGHT_BROWSERS_PATH", str(tmp_path / "empty"))
    service = BrowserService()
    with pytest.raises(DependencyUnavailableError, match="--install-browser") as caught:
        await service.start()
    assert caught.value.code == "browser_missing"
    assert service._playwright is None
