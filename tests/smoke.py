"""Exercise a disposable local service. Never point this at user data."""

import os
import re
from concurrent.futures import ThreadPoolExecutor
from html import unescape
from http.client import HTTPConnection
from secrets import token_hex
from threading import Barrier
from urllib.parse import urlencode

PORT = int(os.environ.get("PORT", "5000"))


def request(method, path, cookie="", **form):
    headers = {"Cookie": cookie, "Content-Type": "application/x-www-form-urlencoded"}
    conn = HTTPConnection("127.0.0.1", PORT, timeout=5)
    try:
        conn.request(method, path, urlencode(form), headers)
        response = conn.getresponse()
        body = response.read().decode()
        assert "no-store" in response.getheader("Cache-Control", "")
        return response.status, body, response.getheader("Set-Cookie", "").split(";")[0]
    finally:
        conn.close()


def form_for(path):
    status, html, session = request("GET", path)
    assert status == 200 and session
    return re.search(r'name="form_token" value="([^"]+)"', html)[1], session


def exercise(pool):
    form, session = form_for("/")
    message = token_hex(16)
    status, page, _ = request("POST", "/", session, form_token=form, secret=message)
    assert status == 200 and message not in page
    # MiniJinja escapes slashes in textareas. Browsers decode these on display.
    path = re.search(r"/secret/[a-zA-Z0-9_-]{43}", unescape(page))[0]
    assert request("HEAD", path)[0] == 200
    status, preview, _ = request("GET", path)
    assert status == 200 and message not in preview
    ready = Barrier(2, timeout=5)

    def reveal():
        token, cookie = form_for(path)
        ready.wait()
        status, text, _ = request("POST", path, cookie, form_token=token)
        return status, message in text

    pair = [pool.submit(reveal) for _ in range(2)]
    assert sorted(f.result(timeout=10) for f in pair) == [(200, True), (404, False)]


if __name__ == "__main__":
    with ThreadPoolExecutor(max_workers=2) as workers:
        for _ in range(10):
            exercise(workers)
    print("10/10 links survived previews and allowed exactly one concurrent reveal.")
