use crate::{Options, Store, check, config, store::StoreError};
use std::{fs, io, path::Path, process::ExitCode};

enum Finding {
    Ok(&'static str),
    Warn(&'static str),
    Fail(&'static str),
}

fn permissions(directory: &fs::Metadata, database: Option<&fs::Metadata>) -> Finding {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if directory.permissions().mode() & 0o700 != 0o700 {
            return Finding::Fail("set private data directory permissions to 0700");
        }
        if database.is_some_and(|file| file.permissions().mode() & 0o600 != 0o600) {
            return Finding::Fail("database owner needs read and write permissions");
        }
        Finding::Ok("private directory permissions, writes not tested")
    }
    #[cfg(not(unix))]
    {
        let _ = directory;
        if database.is_some_and(|file| file.permissions().readonly()) {
            return Finding::Fail("database file is read-only");
        }
        Finding::Warn("check directory access controls manually, writes not tested")
    }
}

// The main file alone may not reflect the latest committed schema. Do not
// replay a journal or open a WAL for recovery during read-only diagnostics.
fn journal_present(dir: &Path) -> bool {
    ["secrets.db-wal", "secrets.db-journal"].iter().any(|name| {
        match dir.join(name).symlink_metadata() {
            Ok(meta) => !meta.is_file() || meta.len() > 0,
            Err(error) => error.kind() != io::ErrorKind::NotFound,
        }
    })
}

async fn storage(options: &Options) -> (Finding, Finding) {
    let Ok(dir) = config::private_directory(&options.data_dir) else {
        return (
            Finding::Fail("check the data directory and its private permissions"),
            Finding::Fail("cannot inspect SQLite without a private directory"),
        );
    };
    let path = options.data_dir.join("secrets.db");
    let file = path.symlink_metadata().ok().filter(fs::Metadata::is_file);
    let storage = permissions(&dir, file.as_ref());
    let database = if file.is_none() {
        Finding::Fail("SQLite file missing or inaccessible")
    } else if journal_present(&options.data_dir) {
        if fs::File::open(&path).is_ok() {
            Finding::Warn("SQLite WAL or journal may be active, schema not confirmed")
        } else {
            Finding::Fail("cannot open SQLite file for reading")
        }
    } else {
        match Store::check_database(&path).await {
            Ok(()) => Finding::Ok("SQLite readable, compatible schema"),
            Err(StoreError::Schema) => Finding::Fail("empty or incompatible SQLite schema"),
            Err(_) => Finding::Fail("cannot read SQLite schema"),
        }
    };
    (storage, database)
}

pub(crate) async fn run(options: &Options) -> ExitCode {
    let origin = options.origin((options.bind, options.port).into());
    let server = if origin.is_err() {
        Finding::Fail("cannot check readiness with an invalid origin")
    } else if check(options).is_ok() {
        Finding::Ok("local service is ready")
    } else {
        Finding::Fail("local service unreachable or not ready, check port and origin")
    };
    let origin = match origin {
        Err(_) => {
            Finding::Fail("use a canonical HTTPS origin without credentials, paths or queries")
        }
        Ok(origin) if !origin.secure() => {
            Finding::Warn("local-only HTTP links, HTTPS is not configured")
        }
        Ok(origin) if origin.local_only => Finding::Warn("local-only HTTPS links, TLS not tested"),
        Ok(_) => Finding::Ok("HTTPS origin configured, proxy and TLS not tested"),
    };
    let keys = if config::check_keys(&options.data_dir) {
        Finding::Ok("valid key configuration, decryption not tested")
    } else {
        Finding::Fail("check the current and previous keys and key file permissions")
    };
    let (storage, database) = storage(options).await;
    let mut status = ExitCode::SUCCESS;
    for (name, finding) in [
        ("Server", server),
        ("Storage", storage),
        ("Database", database),
        ("Encryption", keys),
        ("Origin", origin),
    ] {
        let (label, message) = match finding {
            Finding::Ok(message) => ("OK", message),
            Finding::Warn(message) => ("WARN", message),
            Finding::Fail(message) => {
                status = ExitCode::FAILURE;
                ("FAIL", message)
            }
        };
        println!("{label:<4}  {name} — {message}");
    }
    status
}
