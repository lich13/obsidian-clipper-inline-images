"""Clip a page with the built extension in an isolated Chromium profile and check the saved note."""
import base64
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory

from playwright.sync_api import sync_playwright

PARAGRAPH = 'Ordinary article text that is long enough to be kept by the content extractor. ' * 5
IMAGE = b'<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"><rect width="400" height="300"/></svg>'
PAGE = f'''<!doctype html><title>fixture article</title><article><h1>fixture article</h1>
<p>{PARAGRAPH}</p><p><img src="http://cdn.test/photo.svg" alt="photo" width="400" height="300"></p>
<p>{PARAGRAPH}</p></article>'''.encode()


class Site(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        status, content_type, body = 200, 'text/html', PAGE
        if self.headers['Host'] == 'cdn.test':
            # Hotlink protection: only requests that name the article's site get the image.
            if self.headers.get('Referer', '').startswith('http://page.test/'):
                content_type, body = 'image/svg+xml', IMAGE
            else:
                status, body = 403, b'hotlink'
        self.send_response(status)
        self.send_header('Content-Type', content_type)
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def wait_until(page, check, message, timeout=20):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        result = check()
        if result:
            return result
        page.wait_for_timeout(50)  # Unlike time.sleep, this lets Playwright process events.
    raise TimeoutError(message)


def main():
    extension = Path('dist').resolve()
    assert (extension / 'manifest.json').is_file()
    server = ThreadingHTTPServer(('127.0.0.1', 0), Site)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    address = f'127.0.0.1:{server.server_port}'

    with TemporaryDirectory(prefix='extension-fixture-') as profile, sync_playwright() as playwright:
        context = playwright.chromium.launch_persistent_context(
            profile, channel='chromium', headless=True, accept_downloads=True,
            args=[f'--disable-extensions-except={extension}', f'--load-extension={extension}', '--no-proxy-server',
                  f'--host-resolver-rules=MAP page.test:80 {address}, MAP cdn.test:80 {address}'],
        )
        try:
            worker = context.service_workers[0] if context.service_workers else context.wait_for_event('serviceworker')
            assert worker.evaluate('chrome.runtime.getManifest().name') == 'Obsidian Web Clipper Inline Images'
            worker.evaluate("chrome.storage.sync.set({ general_settings: { saveBehavior: 'saveFile' } })")

            page = context.new_page()
            page.goto('http://page.test/article')

            popup = context.new_page()
            popup.goto(f"chrome-extension://{worker.url.split('/')[2]}/popup.html")
            assert popup.locator('body').inner_text().strip()
            assert popup.locator('button, input, select').count() > 0

            # Open the embedded clipper, which runs the same code as the popup.
            page.bring_to_front()
            result = popup.evaluate("chrome.runtime.sendMessage({ action: 'getActiveTabAndToggleIframe' })")
            assert result['success'], result
            clipper = wait_until(
                page,
                lambda: next((frame for frame in page.frames if 'side-panel.html' in frame.url), None),
                'The clipper did not open')
            wait_until(
                page,
                lambda: 'photo.svg' in (clipper.evaluate("document.getElementById('note-content-field')?.value") or ''),
                'The clipper fields were not filled')

            with page.expect_download(timeout=30000) as download:
                clipper.click('#clip-btn')
            note = Path(download.value.path()).read_text(encoding='utf-8')
            image = base64.b64encode(IMAGE).decode()
            assert f'![photo](data:image/svg+xml;base64,{image})' in note, note[:1000]
            assert 'Ordinary article text' in note
            print('The extension clipped a page with a hotlink-protected image in bundled Chromium.')
        finally:
            context.close()


if __name__ == '__main__':
    main()
