"""Run explicitly against a local Rust build. All messages and keys are disposable."""

import os
import re
import subprocess
from contextlib import contextmanager
from html import unescape
from http.client import HTTPConnection
from pathlib import Path
from urllib.parse import urlencode, urlsplit

from cryptography.fernet import Fernet

from app.main import create_app


@contextmanager
def server(directory, key=None, *options):
    binary = Path(os.environ.get("V2_BINARY", "target/debug/secret-share")).resolve()
    env = {"PATH": os.environ["PATH"]}
    if key:
        env["SECRET_KEY"] = key
    with subprocess.Popen(
        [binary, "serve", "--port", "0", "--data-dir", directory, *options],
        cwd=directory.parent,
        env=env,
        stdout=subprocess.PIPE,
        text=True,
    ) as process:
        try:
            line = process.stdout.readline()
            assert "http://127.0.0.1:" in line, "Rust server failed to start"
            yield urlsplit(line.strip().split()[-1]).port
        finally:
            process.terminate()
            try:
                process.wait(timeout=3)
            except subprocess.TimeoutExpired:
                process.kill()
                raise


def request(port, path="/", cookie="", form=None, host=None):
    headers = {"Cookie": cookie, "Content-Type": "application/x-www-form-urlencoded"}
    if host:
        headers["Host"] = host
    conn = HTTPConnection("127.0.0.1", port, timeout=4)
    try:
        conn.request("GET" if form is None else "POST", path, urlencode(form or {}), headers)
        response = conn.getresponse()
        assert response.getheader("Cache-Control") == "no-store"
        assert response.getheader("Referrer-Policy") == "no-referrer"
        assert "frame-ancestors 'none'" in response.getheader("Content-Security-Policy")
        cookie = response.getheader("Set-Cookie", "").split(";")[0]
        return response.status, response.read().decode(), cookie
    finally:
        conn.close()


def value(page, name="form_token"):
    return re.search(rf'name="{name}" value="([^"]+)"', page)[1]


def link(page):
    return urlsplit(unescape(re.search(r'id="secret-url"[^>]*>([^<]+)', page)[1])).path


def create(port, message="sample"):
    _, page, cookie = request(port)
    data = {"form_token": value(page), "secret": message}
    status, result, _ = request(port, cookie=cookie, form=data)
    assert status == 200
    assert request(port, cookie=cookie, form=data)[0] == 409
    return link(result), cookie, result


def reveal(port, path):
    _, page, cookie = request(port, path)
    return request(port, path, cookie, {"form_token": value(page)})


def test_read_links_in_both_directions(tmp_path):
    key = Fernet.generate_key().decode()
    app = create_app({
        "SECRET_KEY": key,
        "PREVIOUS_SECRET_KEYS": "",
        "DATABASE_PATH": str(tmp_path / "secrets.db"),
        "PUBLIC_ORIGIN": "",
        "TRUST_PROXY": False,
    })
    python = app.test_client()
    message = "chave 🔑 <&>\n"
    form = value(python.get("/").text)
    old = link(python.post("/", data={"form_token": form, "secret": message}).text)
    with server(tmp_path, key) as port:
        status, result, _ = reveal(port, old)
        assert status == 200 and message in unescape(result)
        assert reveal(port, old)[0] == 404
        new, _, _ = create(port, message)
    assert python.get(old).status_code == 200
    for path, expected in [(old, 404), (new, 200), (new, 404)]:
        form = value(python.get(path).text)
        response = python.post(path, data={"form_token": form})
        assert response.status_code == expected
        assert (message in unescape(response.text)) == (expected == 200)


def test_restart_form_binding_revoke_and_private_assets(tmp_path):
    directory = tmp_path / "state"
    with server(directory) as port:
        assert request(port, "/healthz")[0] == 200
        assert request(port, host="foreign.example")[0] == 400
        assert request(port, "/static/secret.key")[0] == 404
        assert request(port, "/static/styles.css")[0] == 200
        first, sender, result = create(port)
        second, _, _ = create(port, "survives restart")
        _, preview, cookie = request(port, first)
        assert request(port, second, cookie, {"form_token": value(preview)})[0] == 403
        cancel = {"form_token": value(result), "revoke_token": value(result, "revoke_token")}
        assert request(port, "/revoke", cookie, cancel)[0] == 403
        assert request(port, "/revoke", sender, cancel)[0] == 200
        assert reveal(port, first)[0] == 404
    key = directory / "secret.key"
    assert key.stat().st_mode & 0o077 == 0
    with server(directory) as port:
        status, page, _ = reveal(port, second)
        assert status == 200 and "survives restart" in page


def test_invalid_inputs_and_request_limits(tmp_path):
    with server(tmp_path, None, "--creations-per-minute", "4") as port:
        for text, expected in [("   ", 400), ("a\0b", 400), ("🔑" * 4097, 413),
                               ("🔑" * 4096, 200), ("limited", 429)]:
            _, page, cookie = request(port)
            status, body, _ = request(port, cookie=cookie, form={"form_token": value(page), "secret": text})
            assert status == expected
            assert "🔑" not in body
