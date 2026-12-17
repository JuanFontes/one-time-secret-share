import re
from pathlib import Path

import pytest
from flask import Flask, render_template
from markupsafe import escape

APP_DIR = Path(__file__).resolve().parents[1] / "app"


@pytest.fixture
def render():
    app = Flask(__name__, root_path=str(APP_DIR))
    app.add_url_rule("/", "index")
    app.add_url_rule("/revoke", "revoke")
    app.add_url_rule("/closed", "closed")
    with app.test_request_context():
        yield render_template


@pytest.mark.parametrize("prefix", ["", "\n", "\n\n"])
def test_revealed_secret_is_escaped_with_an_extra_initial_newline(render, prefix):
    secret = prefix + "  ação & 🔑 </textarea><script>bad()</script>  \n"
    page = render("secret.html", secret=secret)
    # The HTML parser drops exactly one initial LF from a textarea.
    assert f">\n{escape(secret)}</textarea>" in page
    assert page.count("</textarea>") == 1
    assert '<label for="secretText">' in page


def test_result_keeps_the_link_inert_and_revocation_separate(render):
    link = "https://example.org/secret/share-token"
    page = render(
        "result.html",
        secret_url=link,
        expire_label="1 hour",
        expires_at="2026-12-17T15:30:00+00:00",
        form_token="form-token",
        revoke_token="private-token",
    )
    assert page.count(link) == 1
    assert re.search(
        r"<textarea\b[^>]*readonly[^>]*>" + re.escape(link) + "</textarea>", page
    )
    assert "15:30:00 UTC" in page and "1 hour" in page
    assert page.count("private-token") == 1
    assert 'name="revoke_token" value="private-token"' in page.split("<details>")[1]
    assert 'role="status"' in page


@pytest.mark.parametrize(
    "name", ["index", "result", "reveal", "secret", "revoked", "closed", "error"]
)
def test_pages_have_one_heading_a_viewport_and_local_assets(render, name):
    page = render(f"{name}.html", max_bytes=16384, expires_at="2026-12-17T15:30:00Z")
    assert page.count("<h1>") == 1 and "<main>" in page
    assert "width=device-width, initial-scale=1" in page
    assert "<style" not in page and " onclick=" not in page
    for source in re.findall(r'(?:src|href)="([^"]+)"', page):
        if source != "/":
            assert source.startswith("/static/")
            assert (APP_DIR / source[1:].split("#")[0]).is_file()
