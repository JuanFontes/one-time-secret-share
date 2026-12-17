import sqlite3
from contextlib import closing, contextmanager
from datetime import UTC, datetime
from hashlib import sha256
from pathlib import Path
from secrets import token_urlsafe
from time import time

from cryptography.fernet import Fernet, MultiFernet

BATCH_SIZE = 256


class DuplicateSubmission(Exception):
    """This creation request already committed, even if the link is gone."""


def _digest(value: str) -> bytes:
    return sha256(value.encode()).digest()


def _legacy_expiry(value: str) -> int:
    # The original application wrote datetime.utcnow().isoformat() without a zone.
    try:
        deadline = datetime.fromisoformat(value)
        if deadline.tzinfo is None:
            deadline = deadline.replace(tzinfo=UTC)
        return int(deadline.timestamp())
    except (TypeError, ValueError, OverflowError, OSError):
        raise sqlite3.DatabaseError("Invalid legacy expiration date") from None


class SecretStore:
    def __init__(self, path: str | Path, cipher: Fernet | MultiFernet):
        self.path = path
        self.cipher = cipher

    @contextmanager
    def _transaction(self):
        # The inner context commits or rolls back. The outer one always closes.
        with closing(sqlite3.connect(self.path, timeout=0.5)) as db, db:
            db.execute("PRAGMA secure_delete = ON")
            db.execute("BEGIN IMMEDIATE")
            yield db

    def check_ready(self):
        """Check the schema without creating a database or reading any secret."""
        uri = Path(self.path).resolve().as_uri() + "?mode=ro"
        with closing(sqlite3.connect(uri, uri=True, timeout=0.5)) as db:
            db.execute("SELECT id, expires_at, revoke_hash FROM secrets LIMIT 0")

    def init_db(self) -> None:
        with self._transaction() as db:
            columns = {row[1] for row in db.execute("PRAGMA table_info(secrets)")}
            legacy = columns == {"id", "secret", "created_at", "expires_at"}
            if legacy:
                db.execute("ALTER TABLE secrets RENAME TO legacy_secrets")
            elif columns and columns != {"id", "secret", "expires_at", "revoke_hash"}:
                raise sqlite3.DatabaseError("Unsupported secrets table schema")
            db.execute(
                """CREATE TABLE IF NOT EXISTS secrets (
                    id BLOB PRIMARY KEY NOT NULL,
                    secret BLOB NOT NULL,
                    expires_at INTEGER NOT NULL,
                    revoke_hash BLOB UNIQUE
                )"""
            )
            if legacy:
                rows = db.execute("SELECT id, secret, expires_at FROM legacy_secrets")
                db.executemany(
                    "INSERT INTO secrets (id, secret, expires_at) VALUES (?, ?, ?)",
                    (
                        (_digest(key), data, _legacy_expiry(end))
                        for key, data, end in rows
                    ),
                )
                db.execute("DROP TABLE legacy_secrets")
            db.execute(
                """CREATE TABLE IF NOT EXISTS submissions (
                    request_hash BLOB PRIMARY KEY NOT NULL,
                    expires_at INTEGER NOT NULL
                )"""
            )
            db.execute(
                """CREATE TABLE IF NOT EXISTS rate_limits (
                    bucket TEXT PRIMARY KEY NOT NULL,
                    attempts INTEGER NOT NULL,
                    expires_at INTEGER NOT NULL
                )"""
            )
            for table in ("secrets", "submissions", "rate_limits"):
                db.execute(
                    f"CREATE INDEX IF NOT EXISTS {table}_expiry ON {table}(expires_at)"
                )

    def save(
        self, secret_text: str, minutes: int, request_id: str, revoke_token: str
    ) -> tuple[str, int]:
        token = token_urlsafe(32)
        ciphertext = self.cipher.encrypt(secret_text.encode())
        with self._transaction() as db:
            now = int(time())
            expires_at = now + minutes * 60
            claimed = db.execute(
                "INSERT INTO submissions (request_hash, expires_at) VALUES (?, ?) "
                "ON CONFLICT(request_hash) DO NOTHING",
                (_digest(request_id), max(now + 3600, expires_at)),
            )
            if not claimed.rowcount:
                raise DuplicateSubmission
            db.execute(
                "INSERT INTO secrets (id, secret, expires_at, revoke_hash) "
                "VALUES (?, ?, ?, ?)",
                (_digest(token), ciphertext, expires_at, _digest(revoke_token)),
            )
        return token, expires_at

    def consume(self, token: str) -> str | None:
        key = _digest(token)
        with self._transaction() as db:
            # Acquire the write lock before reading either the row or the clock.
            row = db.execute(
                "SELECT secret, expires_at FROM secrets WHERE id = ?", (key,)
            ).fetchone()
            if row is None:
                return None
            deleted = db.execute("DELETE FROM secrets WHERE id = ?", (key,))
            if deleted.rowcount != 1:
                raise sqlite3.DatabaseError("Secret withdrawal failed")
            ciphertext, expires_at = row
            if time() >= expires_at:
                return None
            plaintext = self.cipher.decrypt(ciphertext).decode()
        # Both decryption and commit must succeed before releasing the plaintext.
        return plaintext

    def revoke(self, revoke_token: str) -> bool:
        with self._transaction() as db:
            deleted = db.execute(
                "DELETE FROM secrets WHERE revoke_hash = ? AND expires_at > ?",
                (_digest(revoke_token), time()),
            )
            return deleted.rowcount == 1

    def allow(self, bucket: str, limit: int, window: int) -> bool:
        """Share a fixed request window across all workers using this database."""
        if limit <= 0 or window <= 0:
            return False
        with self._transaction() as db:
            now = int(time())
            row = db.execute(
                "SELECT attempts, expires_at FROM rate_limits WHERE bucket = ?",
                (bucket,),
            ).fetchone()
            if row is None or row[1] <= now:
                db.execute(
                    "INSERT OR REPLACE INTO rate_limits (bucket, attempts, expires_at) "
                    "VALUES (?, 1, ?)",
                    (bucket, now + window),
                )
            elif row[0] >= limit:
                return False
            else:
                db.execute(
                    "UPDATE rate_limits SET attempts = attempts + 1 WHERE bucket = ?",
                    (bucket,),
                )
        return True

    def cleanup(self) -> int:
        """Drain expired records in short transactions. Count only secrets."""
        cutoff = int(time())
        deleted = 0
        for table in ("secrets", "submissions", "rate_limits"):
            while True:
                with self._transaction() as db:
                    count = db.execute(
                        f"DELETE FROM {table} WHERE rowid IN "
                        f"(SELECT rowid FROM {table} WHERE expires_at <= ? "
                        "ORDER BY expires_at LIMIT ?)",
                        (cutoff, BATCH_SIZE),
                    ).rowcount
                if table == "secrets":
                    deleted += count
                if count < BATCH_SIZE:
                    break
        return deleted
