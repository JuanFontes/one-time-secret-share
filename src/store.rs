use std::{path::Path, sync::Arc, time::Duration};

use fernet::MultiFernet;
use sha2::{Digest, Sha256};
use sqlx::{
    ConnectOptions, Sqlite, SqliteConnection, SqlitePool, Transaction,
    sqlite::{SqliteConnectOptions, SqlitePoolOptions},
};
use thiserror::Error;
use time::OffsetDateTime;

const BATCH_SIZE: i64 = 256;

struct Table {
    name: &'static str,
    create: &'static str,
    create_index: &'static str,
    delete_expired: &'static str,
}

// SQLite cannot bind identifiers. Build static SQL from the v1 declarations.
macro_rules! table {
    ($name:literal, $columns:literal $(,)?) => {
        Table {
            name: $name,
            create: concat!("CREATE TABLE ", $name, " (", $columns, ")"),
            create_index: concat!(
                "CREATE INDEX IF NOT EXISTS ",
                $name,
                "_expiry ON ",
                $name,
                "(expires_at)"
            ),
            delete_expired: concat!(
                "DELETE FROM ",
                $name,
                " WHERE rowid IN (SELECT rowid FROM ",
                $name,
                " WHERE expires_at <= ? ORDER BY expires_at LIMIT ?)"
            ),
        }
    };
}

const TABLES: [Table; 3] = [
    table!(
        "secrets",
        "id BLOB PRIMARY KEY NOT NULL,
         secret BLOB NOT NULL,
         expires_at INTEGER NOT NULL,
         revoke_hash BLOB UNIQUE",
    ),
    table!(
        "submissions",
        "request_hash BLOB PRIMARY KEY NOT NULL, expires_at INTEGER NOT NULL",
    ),
    table!(
        "rate_limits",
        "bucket TEXT PRIMARY KEY NOT NULL,
         attempts INTEGER NOT NULL,
         expires_at INTEGER NOT NULL",
    ),
];

#[derive(Debug, Error)]
pub(crate) enum StoreError {
    #[error("submission already processed")]
    Duplicate,
    #[error("unsupported database schema")]
    Schema,
    #[error("could not decrypt the secret")]
    Decrypt,
    #[error("database operation failed")]
    Database(#[from] sqlx::Error),
}

#[derive(Clone)]
pub(crate) struct Store {
    pool: SqlitePool,
    cipher: Arc<MultiFernet>,
}

fn digest(value: &str) -> Vec<u8> {
    Sha256::digest(value.as_bytes()).to_vec()
}

impl Store {
    pub(crate) async fn open(path: &Path, cipher: MultiFernet) -> Result<Self, StoreError> {
        let options = SqliteConnectOptions::new()
            .filename(path)
            .create_if_missing(true)
            .busy_timeout(Duration::from_millis(500))
            .pragma("secure_delete", "ON");
        let pool = SqlitePoolOptions::new()
            .max_connections(4)
            .acquire_timeout(Duration::from_secs(1))
            .connect_with(options)
            .await?;
        let store = Self {
            pool,
            cipher: Arc::new(cipher),
        };
        store.initialize().await?;
        Ok(store)
    }

    async fn write(&self) -> Result<Transaction<'static, Sqlite>, StoreError> {
        Ok(self.pool.begin_with("BEGIN IMMEDIATE").await?)
    }

    async fn has_schema(db: &mut SqliteConnection) -> Result<bool, StoreError> {
        let existing = sqlx::query_as::<_, (String, String)>(
            "SELECT name, sql FROM sqlite_schema WHERE type = 'table' AND name NOT GLOB 'sqlite_*'",
        )
        .fetch_all(db)
        .await?;
        // Accept the v1 declarations including their constraints. Never migrate an older
        // database on startup or add missing tables to an unrelated database.
        if existing.is_empty() {
            return Ok(false);
        }
        let normalize = |s: &str| s.split_ascii_whitespace().collect::<String>();
        if existing.len() != TABLES.len()
            || !TABLES.iter().all(|table| {
                existing.iter().any(|(name, sql)| {
                    name == table.name
                        && normalize(sql).eq_ignore_ascii_case(&normalize(table.create))
                })
            })
        {
            return Err(StoreError::Schema);
        }
        Ok(true)
    }

    pub(crate) async fn check_database(path: &Path) -> Result<(), StoreError> {
        let mut db = SqliteConnectOptions::new()
            .filename(path)
            .read_only(true)
            // Even read-only SQLite can create WAL sidecars. Inspect only the
            // main file's table declarations. Never read application data here.
            .immutable(true)
            .connect()
            .await?;
        if !Self::has_schema(&mut db).await? {
            return Err(StoreError::Schema);
        }
        Ok(())
    }

    async fn initialize(&self) -> Result<(), StoreError> {
        let mut tx = self.write().await?;
        let initialized = Self::has_schema(&mut tx).await?;
        for table in TABLES {
            if !initialized {
                sqlx::query(table.create).execute(&mut *tx).await?;
            }
            sqlx::query(table.create_index).execute(&mut *tx).await?;
        }
        tx.commit().await?;
        Ok(())
    }

    pub(crate) async fn check_ready(&self) -> Result<(), StoreError> {
        // A pooled connection could still refer to an unlinked database file.
        let mut db = self
            .pool
            .connect_options()
            .as_ref()
            .clone()
            .create_if_missing(false)
            .read_only(true)
            .connect()
            .await?;
        for statement in [
            "SELECT id, secret, expires_at, revoke_hash FROM secrets LIMIT 0",
            "SELECT request_hash, expires_at FROM submissions LIMIT 0",
            "SELECT bucket, attempts, expires_at FROM rate_limits LIMIT 0",
        ] {
            sqlx::query(statement).execute(&mut db).await?;
        }
        Ok(())
    }

    pub(crate) async fn save(
        &self,
        text: &str,
        minutes: i64,
        intent: &str,
        revoke: &str,
    ) -> Result<(String, i64), StoreError> {
        let key = crate::random_token();
        let ciphertext = self.cipher.encrypt(text.as_bytes());
        let mut tx = self.write().await?;
        let now = OffsetDateTime::now_utc().unix_timestamp();
        let expires_at = now + minutes * 60;
        let claimed = sqlx::query(
            "INSERT INTO submissions (request_hash, expires_at) VALUES (?, ?)
             ON CONFLICT(request_hash) DO NOTHING",
        )
        .bind(digest(intent))
        .bind(expires_at.max(now + 3600))
        .execute(&mut *tx)
        .await?;
        if claimed.rows_affected() == 0 {
            return Err(StoreError::Duplicate);
        }
        // Python Fernet returns the URL-safe base64 token as bytes, stored as a BLOB.
        sqlx::query(
            "INSERT INTO secrets (id, secret, expires_at, revoke_hash) VALUES (?, ?, ?, ?)",
        )
        .bind(digest(&key))
        .bind(ciphertext.into_bytes())
        .bind(expires_at)
        .bind(digest(revoke))
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok((key, expires_at))
    }

    pub(crate) async fn pending_deadline(&self, key: &str) -> Result<Option<i64>, StoreError> {
        let deadline = sqlx::query_scalar(
            "SELECT expires_at FROM secrets WHERE id = ? AND expires_at > unixepoch()",
        )
        .bind(digest(key))
        .fetch_optional(&self.pool)
        .await?;
        Ok(deadline)
    }

    pub(crate) async fn consume(&self, key: &str) -> Result<Option<String>, StoreError> {
        let mut tx = self.write().await?;
        let row = sqlx::query_as::<_, (Vec<u8>, i64)>(
            "DELETE FROM secrets WHERE id = ? RETURNING secret, expires_at",
        )
        .bind(digest(key))
        .fetch_optional(&mut *tx)
        .await?;
        // SQLx rolls back the transaction on drop, including on decryption and commit errors.
        let plaintext = match row {
            Some((bytes, deadline)) if OffsetDateTime::now_utc().unix_timestamp() < deadline => {
                let ciphertext = std::str::from_utf8(&bytes).map_err(|_| StoreError::Decrypt)?;
                let text = self
                    .cipher
                    .decrypt(ciphertext)
                    .map_err(|_| StoreError::Decrypt)?;
                Some(String::from_utf8(text).map_err(|_| StoreError::Decrypt)?)
            }
            _ => None,
        };
        tx.commit().await?;
        Ok(plaintext)
    }

    pub(crate) async fn revoke(&self, token: &str) -> Result<bool, StoreError> {
        let mut tx = self.write().await?;
        let result =
            sqlx::query("DELETE FROM secrets WHERE revoke_hash = ? AND expires_at > unixepoch()")
                .bind(digest(token))
                .execute(&mut *tx)
                .await?;
        tx.commit().await?;
        Ok(result.rows_affected() == 1)
    }

    pub(crate) async fn allow(&self, bucket: &str, limit: i64) -> Result<bool, StoreError> {
        if limit <= 0 {
            return Ok(false);
        }
        let mut tx = self.write().await?;
        let result = sqlx::query(
            "INSERT INTO rate_limits (bucket, attempts, expires_at) VALUES (?, 1, unixepoch() + 60)
             ON CONFLICT(bucket) DO UPDATE SET
                 attempts = CASE WHEN expires_at <= unixepoch() THEN 1 ELSE attempts + 1 END,
                 expires_at = CASE WHEN expires_at <= unixepoch() THEN excluded.expires_at ELSE expires_at END
             WHERE expires_at <= unixepoch() OR attempts < ?",
        )
        .bind(bucket)
        .bind(limit)
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(result.rows_affected() == 1)
    }

    pub(crate) async fn cleanup(&self) -> Result<u64, StoreError> {
        let cutoff = OffsetDateTime::now_utc().unix_timestamp();
        let mut removed = 0;
        for table in TABLES {
            loop {
                let mut tx = self.write().await?;
                let count = sqlx::query(table.delete_expired)
                    .bind(cutoff)
                    .bind(BATCH_SIZE)
                    .execute(&mut *tx)
                    .await?
                    .rows_affected();
                tx.commit().await?;
                if table.name == "secrets" {
                    removed += count;
                }
                if count < BATCH_SIZE as u64 {
                    break;
                }
            }
        }
        Ok(removed)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::{Engine, engine::general_purpose::URL_SAFE};
    use fernet::Fernet;
    use tempfile::{TempDir, tempdir};

    fn key() -> Fernet {
        Fernet::new(&Fernet::generate_key()).unwrap()
    }

    async fn database() -> (TempDir, Store) {
        let dir = tempdir().unwrap();
        let store = Store::open(&dir.path().join("data.db"), MultiFernet::new(vec![key()]))
            .await
            .unwrap();
        (dir, store)
    }

    #[tokio::test]
    async fn reads_python_v1_blobs_during_key_rotation_and_writes_with_the_new_key() {
        let (dir, original) = database().await;
        // Python cryptography.fernet.Fernet with a synthetic 32-byte zero key.
        let old = Fernet::new(&URL_SAFE.encode([0; 32])).unwrap();
        let blob = b"gAAAAABrI9yM2itLfNJx9aDwZ3L_b2fs36RbmwvSSg-35JitAr7Yh12PozaglQYFtOo6o8rixFLN0pyIoHg8IvQrOoPb4bXUckz25uV8bG-CiX5IOX6ijEI=";
        sqlx::query(
            "INSERT INTO secrets (id, secret, expires_at)
             VALUES (X'61b1a84a7b0582a151e17d1908d4fd80fa48872add1e8dd152e08ca359ec79ba', ?, unixepoch() + 60)",
        )
        .bind(blob.as_slice())
        .execute(&original.pool)
        .await
        .unwrap();
        assert!(matches!(
            original.consume("old-link").await,
            Err(StoreError::Decrypt)
        ));
        let new = key();
        let store = Store::open(
            &dir.path().join("data.db"),
            MultiFernet::new(vec![new.clone(), old]),
        )
        .await
        .unwrap();
        assert_eq!(
            store.consume("old-link").await.unwrap().as_deref(),
            Some("\n  déjà 🔑 <&>\n")
        );
        let (token, expires) = store.save("new", 1, "request", "cancel").await.unwrap();
        let (blob, deadline) = sqlx::query_as::<_, (Vec<u8>, i64)>(
            "SELECT secret, expires_at FROM secrets
             WHERE id = ? AND revoke_hash = ? AND typeof(secret) = 'blob'",
        )
        .bind(digest(&token))
        .bind(digest("cancel"))
        .fetch_one(&store.pool)
        .await
        .unwrap();
        assert_eq!(deadline, expires);
        assert_eq!(
            new.decrypt(std::str::from_utf8(&blob).unwrap()).unwrap(),
            b"new"
        );
    }

    #[tokio::test]
    async fn incompatible_schema_is_rejected_without_migration() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("old.db");
        let mut db = SqliteConnectOptions::new()
            .filename(&path)
            .create_if_missing(true)
            .connect()
            .await
            .unwrap();
        sqlx::query(
            "CREATE TABLE secrets (id TEXT PRIMARY KEY, secret TEXT,
                                   created_at DATETIME, expires_at DATETIME)",
        )
        .execute(&mut db)
        .await
        .unwrap();
        assert!(matches!(
            Store::open(&path, MultiFernet::new(vec![key()])).await,
            Err(StoreError::Schema)
        ));
        let count: i64 =
            sqlx::query_scalar("SELECT count(*) FROM sqlite_schema WHERE type = 'table'")
                .fetch_one(&mut db)
                .await
                .unwrap();
        assert_eq!(count, 1);
        sqlx::query("SELECT created_at FROM secrets LIMIT 0")
            .execute(&mut db)
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn missing_primary_key_rejects_the_schema_and_rolls_back_index_creation() {
        let (dir, store) = database().await;
        sqlx::query("DROP INDEX secrets_expiry")
            .execute(&store.pool)
            .await
            .unwrap();
        sqlx::query("DROP TABLE rate_limits")
            .execute(&store.pool)
            .await
            .unwrap();
        sqlx::query(
            "CREATE TABLE rate_limits (bucket TEXT NOT NULL, attempts INTEGER NOT NULL,
                                       expires_at INTEGER NOT NULL)",
        )
        .execute(&store.pool)
        .await
        .unwrap();

        assert!(matches!(
            Store::open(&dir.path().join("data.db"), MultiFernet::new(vec![key()])).await,
            Err(StoreError::Schema)
        ));
        let count: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM sqlite_schema WHERE type = 'index' AND name = 'secrets_expiry'",
        )
        .fetch_one(&store.pool)
        .await
        .unwrap();
        assert_eq!(count, 0);
    }

    #[tokio::test]
    async fn readiness_checks_the_current_file_without_recreating_it() {
        let (dir, store) = database().await;
        store.check_ready().await.unwrap();
        let path = dir.path().join("data.db");
        std::fs::rename(&path, dir.path().join("moved.db")).unwrap();
        assert!(store.check_ready().await.is_err());
        assert!(!path.exists());
    }

    #[tokio::test]
    async fn readiness_requires_each_runtime_table() {
        for statement in [
            "DROP TABLE secrets",
            "DROP TABLE submissions",
            "DROP TABLE rate_limits",
        ] {
            let (_dir, store) = database().await;
            sqlx::query(statement).execute(&store.pool).await.unwrap();
            assert!(store.check_ready().await.is_err(), "{statement}");
        }
    }

    #[tokio::test]
    async fn concurrent_readers_and_revocation_have_a_single_winner() {
        let (_dir, store) = database().await;
        let (token, _) = store.save("once", 1, "request", "cancel").await.unwrap();
        assert!(!store.revoke(&token).await.unwrap());
        let (first, second) = tokio::join!(store.consume(&token), store.consume(&token));
        assert!(matches!(
            (first.unwrap().as_deref(), second.unwrap().as_deref()),
            (Some("once"), None) | (None, Some("once"))
        ));
        let (token, _) = store.save("once", 1, "next", "stop").await.unwrap();
        let (reveal, revoke) = tokio::join!(store.consume(&token), store.revoke("stop"));
        assert!(matches!(
            (reveal.unwrap().as_deref(), revoke.unwrap()),
            (Some("once"), false) | (None, true)
        ));
        assert_eq!(store.consume(&token).await.unwrap(), None);
    }

    #[tokio::test]
    async fn failed_commit_does_not_disclose_or_delete_the_secret() {
        let (_dir, store) = database().await;
        let (token, _) = store.save("recover", 1, "request", "cancel").await.unwrap();
        // A shared reader permits BEGIN IMMEDIATE and DELETE but blocks COMMIT.
        let mut reader = store.pool.begin().await.unwrap();
        sqlx::query("SELECT id FROM secrets")
            .fetch_one(&mut *reader)
            .await
            .unwrap();
        assert!(matches!(
            store.consume(&token).await,
            Err(StoreError::Database(_))
        ));
        reader.rollback().await.unwrap();
        assert_eq!(
            store.consume(&token).await.unwrap().as_deref(),
            Some("recover")
        );
    }

    #[tokio::test]
    async fn submission_survives_revocation_and_rate_limit_is_shared() {
        let (dir, store) = database().await;
        let other = Store::open(&dir.path().join("data.db"), MultiFernet::new(vec![key()]))
            .await
            .unwrap();
        let (a, b) = tokio::join!(store.allow("bucket", 1), other.allow("bucket", 1));
        assert_ne!(a.unwrap(), b.unwrap());
        assert!(!store.allow("bucket", 0).await.unwrap());
        sqlx::query("UPDATE rate_limits SET expires_at = unixepoch()")
            .execute(&store.pool)
            .await
            .unwrap();
        assert!(other.allow("bucket", 1).await.unwrap());
        let (first, retry) = tokio::join!(
            store.save("one", 1, "request", "cancel"),
            other.save("one", 1, "request", "cancel")
        );
        assert!(matches!(
            (first, retry),
            (Ok(_), Err(StoreError::Duplicate)) | (Err(StoreError::Duplicate), Ok(_))
        ));
        assert!(store.revoke("cancel").await.unwrap());
        assert!(matches!(
            other.save("two", 1, "request", "retry").await,
            Err(StoreError::Duplicate)
        ));
    }

    #[tokio::test]
    async fn expired_links_are_unavailable_before_cleanup_and_batches_keep_live_rows() {
        let (_dir, store) = database().await;
        let (expired, _) = store.save("expired", 0, "old", "expired").await.unwrap();
        assert!(!store.revoke("expired").await.unwrap());
        assert_eq!(store.consume(&expired).await.unwrap(), None);
        let (live, _) = store.save("live", 1, "current", "active").await.unwrap();
        sqlx::query(
            "WITH RECURSIVE batch(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM batch WHERE n < ?)
             INSERT INTO secrets (id, secret, expires_at) SELECT randomblob(32), X'00', 0 FROM batch",
        )
        .bind(BATCH_SIZE + 1)
        .execute(&store.pool)
        .await
        .unwrap();
        sqlx::query("UPDATE submissions SET expires_at = 0 WHERE request_hash = ?")
            .bind(digest("old"))
            .execute(&store.pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO rate_limits VALUES ('expired', 1, 0)")
            .execute(&store.pool)
            .await
            .unwrap();
        assert_eq!(store.cleanup().await.unwrap(), BATCH_SIZE as u64 + 1);
        assert_eq!(store.cleanup().await.unwrap(), 0);
        let counts: (i64, i64) = sqlx::query_as(
            "SELECT (SELECT count(*) FROM submissions), (SELECT count(*) FROM rate_limits)",
        )
        .fetch_one(&store.pool)
        .await
        .unwrap();
        assert_eq!(counts, (1, 0));
        assert_eq!(store.consume(&live).await.unwrap().as_deref(), Some("live"));
    }
}
