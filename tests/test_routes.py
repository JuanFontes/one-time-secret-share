import re
import sqlite3
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from threading import Barrier
from urllib.parse import urlsplit

import pytest
from cryptography.fernet import Fernet

from app import main


@pytest.fixture
def config(tmp_path):
    return {
        "TESTING": True,
        "SECRET_KEY": Fernet.generate_key().decode(),
        "PREVIOUS_SECRET_KEYS": "",
        "DATABASE_PATH": str(tmp_path / "test.db"),
        "PUBLIC_ORIGIN": "",
    }


@pytest.fixture
def app(config):
    return main.create_app(config)


def field(response, name="form_token"):
    match = re.search(rf'name="{name}" value="([^"]+)"', response.text)
    assert match, f"missing {name} on HTTP {response.status_code}"
    return match[1]


def create(client, text="test message", **options):
    data = {"secret": text, "form_token": field(client.get("/")), **options}
    result = client.post("/", data=data)
    assert result.status_code == 200
    link = re.search(r'https?://[^<"]+/secret/[\w-]+', result.text)
    assert link
    return urlsplit(link[0]).path, result


def test_previews_never_consume_and_only_one_post_succeeds(app):
    sender = app.test_client()
    path, result = create(sender, "only the recipient", expire="60")
    assert "only the recipient" not in result.text
    assert "1 hour" in result.text and "10 minutes" not in result.text
    reader = app.test_client()
    assert reader.head(path).status_code == 200
    assert "only the recipient" not in reader.get(path).text
    form = field(reader.get(path))
    assert reader.post(path).status_code == 403
    assert sender.post(path, data={"form_token": form}).status_code == 403
    assert reader.post(path, data={"form_token": form}).status_code == 200
    replay = reader.post(path, data={"form_token": form})
    assert replay.status_code == 404
    assert "only the recipient" not in replay.text


def test_only_one_reader_under_concurrent_http_requests(app):
    path, _ = create(app.test_client(), "one concurrent winner")
    barrier = Barrier(4, timeout=4)

    def reveal():
        reader = app.test_client()
        form = field(reader.get(path))
        barrier.wait()
        response = reader.post(path, data={"form_token": form})
        return response.status_code, "one concurrent winner" in response.text

    with ThreadPoolExecutor(max_workers=4) as pool:
        assert sorted(pool.map(lambda _: reveal(), range(4))) == [
            (200, True),
            (404, False),
            (404, False),
            (404, False),
        ]


def test_revocation_is_bound_to_creator_session_and_action(app):
    sender, recipient = app.test_client(), app.test_client()
    path, result = create(sender)
    revoke = {name: field(result, name) for name in ("form_token", "revoke_token")}
    reveal = field(recipient.get(path))
    assert revoke["revoke_token"] not in recipient.get(path).text
    assert recipient.post("/revoke", data=revoke).status_code == 403
    assert sender.post(path, data=revoke).status_code == 403
    assert sender.post("/revoke", data=revoke).status_code == 200
    assert recipient.post(path, data={"form_token": reveal}).status_code == 404


@pytest.mark.parametrize(
    "form",
    [
        {},
        {"secret": ""},
        {"secret": "  \t"},
        {"secret": "a\x00b"},
        *(
            {"secret": "unpublished", "expire": t}
            for t in ("", "-1", "15", "bad", "9" * 50)
        ),
    ],
)
def test_invalid_form_never_writes_or_echoes(app, form):
    client = app.test_client()
    response = client.post("/", data={**form, "form_token": field(client.get("/"))})
    assert response.status_code == 400
    assert "unpublished" not in response.text
    with closing(sqlite3.connect(app.config["DATABASE_PATH"])) as db:
        assert db.execute("SELECT count(*) FROM secrets").fetchone()[0] == 0


def test_creation_limit_counts_utf8_bytes_and_normalizes_newlines(app):
    client = app.test_client()
    text = "\r\n" + "á" * 8191 + " "
    path, _ = create(client, text)
    res = client.post(path, data={"form_token": field(client.get(path))})
    assert "\n\n" + "á" * 8191 + " </textarea>" in res.text
    for extra in ("a", "b" * 120000):
        data = {"form_token": field(client.get("/")), "secret": text + extra}
        assert client.post("/", data=data).status_code == 413


def test_creation_intent_cannot_be_replayed(app):
    c = app.test_client()
    data = {"form_token": field(c.get("/")), "secret": "original"}
    assert c.post("/", data=data).status_code == 200
    assert c.post("/", data=data).status_code == 409
    create(c, "original")


def test_security_headers_and_untrusted_host(app):
    c = app.test_client()
    assert c.get("/", base_url="http://bad.example").status_code == 400
    path, result = create(c)
    preview = c.get(path)
    assert path not in preview.text
    for response in (
        result,
        preview,
        c.post(path, data={"form_token": field(preview)}),
        c.post(path),
        c.get("/missing"),
    ):
        assert response.cache_control.no_store
        assert response.headers["Referrer-Policy"] == "no-referrer"
        assert "frame-ancestors 'none'" in response.headers["Content-Security-Policy"]
        assert "unsafe-inline" not in response.headers["Content-Security-Policy"]


def test_public_origin_canonical_link_and_secure_cookie(config):
    config["PUBLIC_ORIGIN"] = "https://secret.example.org"
    client = main.create_app(config).test_client()
    base_url = config["PUBLIC_ORIGIN"]
    home = client.get("/", base_url=base_url)
    assert "Secure" in home.headers["Set-Cookie"]
    result = client.post(
        "/", base_url=base_url, data={"form_token": field(home), "secret": "private"}
    )
    assert "https://secret.example.org/secret/" in result.text
    assert "Strict-Transport-Security" in result.headers


@pytest.mark.parametrize("key", ["", "invalid"])
def test_key_required(config, key):
    config["SECRET_KEY"] = key
    with pytest.raises(ValueError, match="SECRET_KEY"):
        main.create_app(config)


def test_key_mismatch_fails_without_consuming(config):
    original = main.create_app(config).test_client()
    path, _ = create(original, "recoverable")
    wrong = main.create_app({**config, "SECRET_KEY": Fernet.generate_key().decode()})
    other = wrong.test_client()
    response = other.post(path, data={"form_token": field(other.get(path))})
    assert response.status_code == 503 and "recoverable" not in response.text
    assert (
        "recoverable"
        in original.post(path, data={"form_token": field(original.get(path))}).text
    )


def test_rate_limit_and_cleanup(config):
    config["CREATIONS_PER_MINUTE"] = 1
    app = main.create_app(config)
    client = app.test_client()
    create(client)
    form = field(client.get("/"))
    response = client.post("/", data={"secret": "limited", "form_token": form})
    assert response.status_code == 429 and response.headers["Retry-After"]
    assert client.get("/healthz").status_code == 200
    with closing(sqlite3.connect(config["DATABASE_PATH"])) as db, db:
        db.execute("UPDATE secrets SET expires_at = 0")
    assert app.test_cli_runner().invoke(args=["cleanup"]).exit_code == 0
    with closing(sqlite3.connect(config["DATABASE_PATH"])) as db:
        assert db.execute("SELECT count(*) FROM secrets").fetchone() == (0,)


def test_https_required_for_public_origins(config):
    for invalid in (
        "http://share.example.org",
        "https://example.org/path",
        "https://login@example.org",
    ):
        with pytest.raises(ValueError):
            main.create_app({**config, "PUBLIC_ORIGIN": invalid})


def test_reveal_form_is_link_specific(app):
    client = app.test_client()
    first, _ = create(client, "first")
    second, _ = create(client, "second")
    data = {"form_token": field(client.get(first))}
    assert client.post(second, data=data).status_code == 403
    assert client.post(first, data=data).status_code == 200


def test_health_endpoint_detects_missing_schema_without_recreating_it(app):
    with closing(sqlite3.connect(app.config["DATABASE_PATH"])) as db, db:
        db.execute("DROP TABLE secrets")
    assert app.test_client().get("/healthz").status_code == 503


def test_secret_paths_do_not_appear_in_error_logs(app, caplog):
    reader = app.test_client()
    path, _ = create(reader)
    form = field(reader.get(path))
    with closing(sqlite3.connect(app.config["DATABASE_PATH"])) as db, db:
        db.execute("UPDATE secrets SET secret = ?", (b"invalid",))
    response = reader.post(path, data={"form_token": form})
    assert response.status_code == 503
    assert "InvalidToken" in caplog.text and path not in caplog.text


def test_sensitive_posts_can_be_replaced_by_a_neutral_history_entry(app):
    client = app.test_client()
    path, result = create(client, "message to remove")
    revealed = client.post(path, data={"form_token": field(client.get(path))})
    for response in (result, revealed):
        assert 'data-closed-url="/closed"' in response.text
    closed = client.get("/closed")
    assert closed.status_code == 200
    assert "message to remove" not in closed.text and path not in closed.text


def test_maximum_valid_text_fits_even_when_newlines_are_form_encoded(app):
    # Each normalized LF travels as six bytes (%0D%0A) in a browser POST.
    create(app.test_client(), "x" + "\r\n" * 16383)


def test_global_creation_limit_cannot_be_reset_by_changing_client(config):
    config["GLOBAL_CREATIONS_PER_MINUTE"] = 1
    app = main.create_app(config)
    create(app.test_client())
    other = app.test_client()
    form = field(other.get("/"))
    result = other.post(
        "/",
        data={"form_token": form, "secret": "second"},
        environ_overrides={"REMOTE_ADDR": "192.0.2.55"},
    )
    assert result.status_code == 429


def test_previous_keys_decrypt_existing_links(config):
    path, _ = create(main.create_app(config).test_client(), "old secret")
    rotated = dict(
        config,
        PREVIOUS_SECRET_KEYS=config["SECRET_KEY"],
        SECRET_KEY=Fernet.generate_key().decode(),
    )
    client = main.create_app(rotated).test_client()
    result = client.post(path, data={"form_token": field(client.get(path))})
    assert result.status_code == 200 and "old secret" in result.text


@pytest.mark.parametrize("code", [sqlite3.SQLITE_BUSY, sqlite3.SQLITE_LOCKED])
def test_cleanup_watch_retries_transient_locks_only(app, monkeypatch, code):
    attempts = []
    locked = sqlite3.OperationalError("busy")
    locked.sqlite_errorcode = code

    def cleanup(store):
        attempts.append(True)
        if len(attempts) == 1:
            raise locked
        raise sqlite3.OperationalError("persistent failure")

    monkeypatch.setattr(main.SecretStore, "cleanup", cleanup)
    sleeps = []
    monkeypatch.setattr(main.time, "sleep", sleeps.append)
    runner = app.test_cli_runner()
    assert runner.invoke(args=["cleanup"]).exception is locked
    assert not sleeps
    attempts.clear()
    result = runner.invoke(args=["cleanup", "--watch"])
    assert str(result.exception) == "persistent failure"
    assert sleeps == [60]
    assert len(attempts) == 2


def test_cleanup_watch_signals_a_completed_pass(app, tmp_path, monkeypatch):
    heartbeat = tmp_path / "heartbeat"

    def stop_after_one_cycle(seconds):
        assert heartbeat.is_file()
        raise SystemExit(0)

    monkeypatch.setattr(main.time, "sleep", stop_after_one_cycle)
    result = app.test_cli_runner().invoke(
        args=["cleanup", "--watch", "--heartbeat", str(heartbeat)]
    )
    assert result.exit_code == 0, result.output
    assert heartbeat.is_file()
