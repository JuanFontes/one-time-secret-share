import sqlite3
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from hashlib import sha256
from threading import Barrier
from uuid import uuid4

import pytest
from cryptography.fernet import Fernet, InvalidToken, MultiFernet

from app import database
from app.database import DuplicateSubmission, SecretStore


@pytest.fixture
def store(tmp_path):
    store = SecretStore(tmp_path / "secrets.db", Fernet(Fernet.generate_key()))
    store.init_db()
    return store


def test_only_ciphertext_and_hashes_are_stored(store):
    message = "\n  Keep everything! <&> é 🔑\r\n "
    request_id, revoke = str(uuid4()), str(uuid4())
    token, expires = store.save(message, 10, request_id, revoke)
    with closing(sqlite3.connect(store.path)) as db:
        row = db.execute("SELECT id, secret, expires_at FROM secrets").fetchone()
        assert row[0] == sha256(token.encode()).digest()
        assert store.cipher.decrypt(row[1]).decode() == message
        assert row[2] == expires
    data = store.path.read_bytes()
    for value in (message, token, request_id, revoke):
        assert value.encode() not in data
    assert store.consume(token) == message
    assert store.consume(token) is None


def test_only_one_concurrent_reader_receives_the_secret(store):
    token, _ = store.save("once", 10, "request", "revoke")
    ready = Barrier(4, timeout=5)

    def read():
        ready.wait()
        return store.consume(token)

    with ThreadPoolExecutor(max_workers=4) as pool:
        readers = [pool.submit(read) for _ in range(4)]
        results = [reader.result(timeout=5) for reader in readers]
    assert results.count("once") == 1
    assert results.count(None) == 3


def test_concurrent_reveal_and_revocation_have_exactly_one_winner(store):
    token, _ = store.save("once", 1, "request", "cancel")
    ready = Barrier(2, timeout=5)

    def reveal():
        ready.wait()
        return store.consume(token)

    with ThreadPoolExecutor(max_workers=1) as pool:
        reader = pool.submit(reveal)
        ready.wait()
        revoked = store.revoke("cancel")
        revealed = reader.result(timeout=5)
    assert (revoked, revealed) in {(True, None), (False, "once")}
    assert store.consume(token) is None
    assert not store.revoke("cancel")


def test_commit_failure_returns_no_plaintext_and_rolls_back(store):
    token, _ = store.save("recoverable", 10, "request", "revoke")
    # A shared lock permits BEGIN IMMEDIATE and DELETE but blocks COMMIT.
    with closing(sqlite3.connect(store.path)) as reader:
        reader.execute("BEGIN")
        reader.execute("SELECT * FROM secrets").fetchall()
        with pytest.raises(sqlite3.OperationalError, match="locked"):
            store.consume(token)
    assert store.consume(token) == "recoverable"


def test_key_failure_preserves_ciphertext_for_rotation(store):
    token, _ = store.save("old", 10, "request", "revoke")
    new_key = Fernet(Fernet.generate_key())
    new_store = SecretStore(store.path, new_key)
    with pytest.raises(InvalidToken):
        new_store.consume(token)
    rotated = SecretStore(store.path, MultiFernet([new_key, store.cipher]))
    assert rotated.consume(token) == "old"
    new_token, _ = rotated.save("new", 10, "next", "cancel")
    assert new_store.consume(new_token) == "new"


def test_expiration_is_checked_under_the_write_lock(store, monkeypatch):
    monkeypatch.setattr(database, "time", lambda: 100)
    token, expires = store.save("expired", 1, "request", "revoke")
    assert expires == 160

    def deadline():
        with (
            closing(sqlite3.connect(store.path, timeout=0)) as other,
            pytest.raises(sqlite3.OperationalError, match="locked"),
        ):
            other.execute("BEGIN IMMEDIATE")
        return expires

    monkeypatch.setattr(database, "time", deadline)
    assert store.consume(token) is None
    with closing(sqlite3.connect(store.path)) as db:
        assert db.execute("SELECT count(*) FROM secrets").fetchone() == (0,)


def test_revocation_rejects_expired_links_even_before_cleanup(store, monkeypatch):
    monkeypatch.setattr(database, "time", lambda: 100)
    _, deadline = store.save("expired", 1, "request", "cancel")
    monkeypatch.setattr(database, "time", lambda: deadline)
    assert not store.revoke("cancel")
    store.cleanup()
    assert not store.revoke("cancel")


def test_cleanup_drains_expired_secrets_and_metadata_in_batches(store, monkeypatch):
    monkeypatch.setattr(database, "time", lambda: 100)
    monkeypatch.setattr(database, "BATCH_SIZE", 2)
    for i in range(5):
        store.save("expired", 60, f"request-{i}", f"revoke-{i}")
        assert store.allow(f"bucket-{i}", 1, 3600)
    token, _ = store.save("live", 1440, "request", "revoke")
    assert store.allow("active", 1, 3601)
    monkeypatch.setattr(database, "time", lambda: 3700)
    assert store.cleanup() == 5
    assert store.cleanup() == 0
    with closing(sqlite3.connect(store.path)) as db:
        assert db.execute("SELECT bucket FROM rate_limits").fetchall() == [("active",)]
        assert db.execute("SELECT request_hash FROM submissions").fetchall() == [
            (sha256(b"request").digest(),)
        ]
    assert store.consume(token) == "live"


def test_only_sender_can_revoke_and_requests_cannot_be_replayed(store, monkeypatch):
    monkeypatch.setattr(database, "time", lambda: 100)
    first, _ = store.save("same", 1, "first", "cancel-first")
    with pytest.raises(DuplicateSubmission):
        store.save("same", 1, "first", "cancel-again")
    second, _ = store.save("same", 1, "second", "cancel-second")
    assert not store.revoke(first)
    assert store.revoke("cancel-first")
    assert not store.revoke("cancel-first")
    assert store.consume(first) is None
    assert store.consume(second) == "same"
    monkeypatch.setattr(database, "time", lambda: 3699)
    store.cleanup()
    for intent in ("first", "second"):
        with pytest.raises(DuplicateSubmission):
            store.save("other", 1, intent, "retry")


def test_rate_limit_is_shared_between_instances_and_resets(store, monkeypatch):
    other = SecretStore(store.path, store.cipher)
    monkeypatch.setattr(database, "time", lambda: 100)
    assert not store.allow("bucket", 0, 60)
    assert store.allow("bucket", 2, 60)
    assert other.allow("bucket", 2, 60)
    assert not store.allow("bucket", 2, 60)
    assert other.allow("another", 2, 60)
    monkeypatch.setattr(database, "time", lambda: 160)
    assert other.allow("bucket", 2, 60)


def test_legacy_links_migrate_once_using_utc(tmp_path, monkeypatch):
    store = SecretStore(tmp_path / "old.db", Fernet(Fernet.generate_key()))
    first, second = str(uuid4()), str(uuid4())
    with closing(sqlite3.connect(store.path)) as db, db:
        db.execute(
            "CREATE TABLE secrets (id TEXT PRIMARY KEY, secret TEXT NOT NULL, "
            "created_at DATETIME DEFAULT CURRENT_TIMESTAMP, expires_at DATETIME)"
        )
        db.executemany(
            "INSERT INTO secrets (id, secret, expires_at) VALUES (?, ?, ?)",
            [
                (first, store.cipher.encrypt(b"live"), "1970-01-01T00:01:41.123456"),
                (second, store.cipher.encrypt(b"expired"), "1970-01-01T01:01:40+01:00"),
            ],
        )
    monkeypatch.setattr(database, "time", lambda: 100)
    store.init_db()
    store.init_db()
    assert first.encode() not in store.path.read_bytes()
    assert store.consume(first) == "live"
    assert store.consume(second) is None


def test_failed_migration_keeps_the_original_database(tmp_path):
    store = SecretStore(tmp_path / "old.db", Fernet(Fernet.generate_key()))
    token = str(uuid4())
    ciphertext = store.cipher.encrypt(b"recoverable")
    with closing(sqlite3.connect(store.path)) as db, db:
        db.execute("CREATE TABLE secrets (id, secret, created_at, expires_at)")
        db.execute(
            "INSERT INTO secrets VALUES (?, ?, CURRENT_TIMESTAMP, NULL)",
            (token, ciphertext),
        )
    with pytest.raises(sqlite3.DatabaseError, match="Invalid legacy expiration"):
        store.init_db()
    with closing(sqlite3.connect(store.path)) as db:
        assert db.execute("SELECT id, secret FROM secrets").fetchone() == (
            token,
            ciphertext,
        )
