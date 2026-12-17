import hashlib
import hmac
import logging
import os
import secrets
import sqlite3
import time
from datetime import UTC, datetime
from pathlib import Path
from urllib.parse import urlsplit

import click
from cryptography.fernet import Fernet, InvalidToken, MultiFernet
from dotenv import load_dotenv
from flask import Flask, abort, render_template, request, session, url_for
from itsdangerous import BadData, URLSafeTimedSerializer
from werkzeug.exceptions import SecurityError
from werkzeug.middleware.proxy_fix import ProxyFix

from .database import DuplicateSubmission, SecretStore

EXPIRATIONS = {"1": "1 minute", "10": "10 minutes", "60": "1 hour", "1440": "1 day"}
MAX_BYTES = 16 * 1024
FORM_LIFETIME = 30 * 60
LOCAL_HOSTS = ("localhost", "127.0.0.1")


class SecretApp(Flask):
    def log_exception(self, exc_info):
        # Flask's default message includes the request path (the bearer token).
        self.logger.error("Unhandled application error: %s", exc_info[0].__name__)


def _origin(value):
    if not value:
        return "", list(LOCAL_HOSTS)
    url = urlsplit(value)
    if (
        not url.hostname
        or url.hostname.startswith(".")
        or ":" in url.hostname
        or url.scheme not in ("https", "http")
        or (url.scheme == "http" and url.hostname not in LOCAL_HOSTS)
        or url.username is not None
        or url.path not in ("", "/")
        or url.query
        or url.fragment
        or any(c.isspace() or c in "\\?#" for c in value)
    ):
        raise ValueError(
            "PUBLIC_ORIGIN must be an HTTPS origin (HTTP only on loopback)"
        )
    # Accessing port also validates that it is a number in range.
    if url.port == 0:
        raise ValueError("Invalid PUBLIC_ORIGIN port")
    return f"{url.scheme}://{url.netloc}", [url.hostname]


def _cipher(key, previous):
    if not key:
        raise ValueError("Set SECRET_KEY to a persistent Fernet key before starting")
    try:
        return MultiFernet(
            [
                Fernet(key),
                *(Fernet(k.strip()) for k in previous.split(",") if k.strip()),
            ]
        )
    except (ValueError, TypeError):
        raise ValueError("Invalid SECRET_KEY or PREVIOUS_SECRET_KEYS") from None


def create_app(config=None):
    app = SecretApp(__name__)
    if config is None:
        load_dotenv(Path(app.root_path).parent / ".env")
    app.config.from_mapping(
        SECRET_KEY=os.getenv("SECRET_KEY"),
        PREVIOUS_SECRET_KEYS=os.getenv("PREVIOUS_SECRET_KEYS", ""),
        DATABASE_PATH=os.getenv("DATABASE_PATH")
        or Path(app.instance_path) / "secrets.db",
        PUBLIC_ORIGIN=os.getenv("PUBLIC_ORIGIN", ""),
        TRUST_PROXY=os.getenv("TRUST_PROXY") == "1",
        CREATIONS_PER_MINUTE=int(os.getenv("CREATIONS_PER_MINUTE", "20")),
        GLOBAL_CREATIONS_PER_MINUTE=int(
            os.getenv("GLOBAL_CREATIONS_PER_MINUTE", "120")
        ),
        # A normalized LF can be sent as %0D%0A, plus form fields.
        MAX_CONTENT_LENGTH=6 * MAX_BYTES + 2048,
        MAX_FORM_PARTS=8,
    )
    app.config.update(config or {})
    origin, hosts = _origin(app.config["PUBLIC_ORIGIN"])
    secure = origin.startswith("https://")
    encryption_key = app.config["SECRET_KEY"]
    if isinstance(encryption_key, bytes):
        encryption_key = encryption_key.decode("ascii")
    cipher = _cipher(encryption_key, app.config.pop("PREVIOUS_SECRET_KEYS"))
    # Separate signing from encryption. Never put secrets or link IDs in sessions.
    signing_key = hmac.digest(encryption_key.encode(), b"flask-session-v1", "sha256")
    app.config.update(
        SECRET_KEY=signing_key,
        TRUSTED_HOSTS=hosts,
        SESSION_COOKIE_NAME="__Host-ots" if secure else "ots",
        SESSION_COOKIE_SECURE=secure,
        SESSION_COOKIE_HTTPONLY=True,
        SESSION_COOKIE_SAMESITE="Lax",
    )
    if app.config["TRUST_PROXY"]:
        app.wsgi_app = ProxyFix(app.wsgi_app, x_for=1, x_proto=0)
    path = Path(app.config["DATABASE_PATH"])
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    store = SecretStore(path, cipher)
    store.init_db()
    forms = URLSafeTimedSerializer(
        signing_key, signer_kwargs={"digest_method": hashlib.sha256}
    )

    def issue(action):
        session.setdefault("browser", secrets.token_urlsafe(24))
        return forms.dumps([session["browser"], secrets.token_urlsafe(24)], salt=action)

    def verify(action, max_age=FORM_LIFETIME):
        try:
            browser, intent = forms.loads(
                request.form.get("form_token", ""), salt=action, max_age=max_age
            )
        except BadData:
            abort(403)
        if not hmac.compare_digest(session.get("browser", ""), browser):
            abort(403)
        return intent

    def limit(action, per_minute):
        source = f"{action}:{request.remote_addr}".encode()
        bucket = hmac.digest(signing_key, source, "sha256").hex()
        if not store.allow(bucket, per_minute, 60):
            abort(429)

    @app.after_request
    def privacy_headers(response):
        response.headers.update(
            {
                "Cache-Control": "no-store",
                "Referrer-Policy": "no-referrer",
                "Content-Security-Policy": (
                    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; "
                    "form-action 'self'; frame-ancestors 'none'; base-uri 'none'"
                ),
                "X-Content-Type-Options": "nosniff",
                "X-Frame-Options": "DENY",
                "X-Robots-Tag": "noindex, nofollow, noarchive",
            }
        )
        if secure:
            response.headers["Strict-Transport-Security"] = "max-age=31536000"
        if response.status_code in (429, 503):
            response.headers["Retry-After"] = (
                "60" if response.status_code == 429 else "5"
            )
        return response

    def editor(expire="10", error=None, error_field="secret"):
        return render_template(
            "index.html",
            form_token=issue("create"),
            max_bytes=MAX_BYTES,
            expire=expire,
            error=error,
            error_field=error_field,
        )

    @app.route("/", methods=["GET", "POST"])
    def index():
        if request.method != "POST":
            return editor()
        intent = verify("create")
        limit("create", app.config["CREATIONS_PER_MINUTE"])
        expire = request.form.get("expire", "10")
        if expire not in EXPIRATIONS:
            return editor(
                error="Choose a listed expiration time.", error_field="expire"
            ), 400
        secret = (
            request.form.get("secret", "").replace("\r\n", "\n").replace("\r", "\n")
        )
        if not secret.strip() or "\x00" in secret:
            return editor(
                expire, "Enter a nonblank message without null characters."
            ), 400
        if len(secret.encode()) > MAX_BYTES:
            abort(413)
        if not store.allow(
            "global-create", app.config["GLOBAL_CREATIONS_PER_MINUTE"], 60
        ):
            abort(429)
        revoke_token = secrets.token_urlsafe(32)
        try:
            key, deadline = store.save(secret, int(expire), intent, revoke_token)
        except DuplicateSubmission:
            abort(409)
        base = origin or request.host_url.rstrip("/")
        return render_template(
            "result.html",
            secret_url=base + url_for("read_secret", key=key),
            expires_at=datetime.fromtimestamp(deadline, UTC).isoformat(),
            remaining_ms=max(0, int((deadline - time.time()) * 1000)),
            expire_label=EXPIRATIONS[expire],
            revoke_token=revoke_token,
            form_token=issue("revoke:" + revoke_token),
        )

    @app.route("/secret/<key>", methods=["GET", "POST"])
    def read_secret(key):
        if request.method != "POST":
            return render_template("reveal.html", form_token=issue("reveal:" + key))
        verify("reveal:" + key)
        limit("reveal", 60)
        secret = store.consume(key)
        if secret is None:
            abort(404)
        return render_template("secret.html", secret=secret)

    @app.post("/revoke")
    def revoke():
        token = request.form.get("revoke_token", "")
        verify("revoke:" + token, max_age=86400)
        if not store.revoke(token):
            abort(404)
        return render_template("revoked.html")

    @app.get("/closed")
    def closed():
        return render_template("closed.html")

    @app.get("/healthz")
    def health():
        store.check_ready()
        return "ok\n"

    @app.cli.command("cleanup")
    @click.option("--watch", is_flag=True, help="Repeat every minute.")
    @click.option("--heartbeat", type=click.Path(path_type=Path), help="Touch this file after each successful cleanup.")
    def cleanup(watch, heartbeat):
        """Delete expired secrets, submission IDs and rate limit counters."""
        while True:
            try:
                removed = store.cleanup()
            except sqlite3.OperationalError as exc:
                if not watch or getattr(exc, "sqlite_errorcode", None) not in (
                    sqlite3.SQLITE_BUSY, sqlite3.SQLITE_LOCKED
                ):
                    raise
                click.echo("Database busy. Retrying cleanup in one minute.", err=True)
            else:
                if heartbeat is not None:
                    heartbeat.touch()
                if removed or not watch:
                    click.echo(f"Removed {removed} expired secrets.")
            if not watch:
                return
            time.sleep(60)

    @app.errorhandler(SecurityError)
    def invalid_host(error):
        # No URL adapter is available when Flask rejects the Host header.
        return "Invalid request host.", 400

    @app.errorhandler(InvalidToken)
    @app.errorhandler(sqlite3.Error)
    def storage_error(error):
        app.logger.error("Storage failure: %s", type(error).__name__)
        return error_page(503)

    def error_page(code):
        title, message = ERRORS[code]
        return render_template(
            "error.html", code=code, title=title, message=message
        ), code

    for status in ERRORS:
        app.register_error_handler(status, lambda error: error_page(error.code))
    return app


ERRORS = {
    400: ("Invalid request", "Check the address and try again."),
    403: (
        "Form unavailable",
        "Reopen the original page with cookies enabled and try again.",
    ),
    404: (
        "Link unavailable",
        "This link is invalid, expired, revoked or already used. Ask the sender for a new link.",
    ),
    409: (
        "Already submitted",
        "This form already created a link. No additional link was created.",
    ),
    413: (
        "Message too large",
        f"Shorten the message to {MAX_BYTES:,} UTF-8 bytes or fewer.",
    ),
    429: ("Too many requests", "Wait one minute before trying again."),
    500: (
        "Something went wrong",
        "The request could not be completed. Please try again later.",
    ),
    503: ("Temporarily unavailable", "Please wait and try the original link again."),
}


if __name__ == "__main__":
    # The development server logs full paths at INFO by default.
    logging.getLogger("werkzeug").setLevel(logging.WARNING)
    create_app().run(host="127.0.0.1", port=5000)
