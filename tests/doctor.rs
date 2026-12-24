use std::{
    fs,
    io::{BufRead, BufReader},
    path::Path,
    process::{Command, Output, Stdio},
};

const SENSITIVE: &str = "SENTINEL-PRIVATE";
const BINARY: &str = env!("CARGO_BIN_EXE_secret-share");

fn private_directory() -> tempfile::TempDir {
    let dir = tempfile::tempdir().unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(dir.path(), fs::Permissions::from_mode(0o700)).unwrap();
    }
    dir
}

fn invoke(dir: &Path, port: &str, env: &[(&str, &str)]) -> Output {
    Command::new(BINARY)
        .env_clear()
        .envs(env.iter().copied())
        .args(["doctor", "--port", port, "--data-dir"])
        .arg(dir)
        .output()
        .unwrap()
}

fn report(dir: &Path, output: Output, code: i32) -> String {
    let report = String::from_utf8([output.stdout, output.stderr].concat()).unwrap();
    assert!(!report.contains(SENSITIVE));
    assert!(!report.contains(dir.to_str().unwrap()));
    assert!(!report.contains("://"));
    assert_eq!(output.status.code(), Some(code), "{report}");
    report
}

fn doctor(dir: &Path, port: &str, env: &[(&str, &str)], code: i32) -> String {
    report(dir, invoke(dir, port, env), code)
}

#[test]
fn doctor_never_initializes_missing_storage() {
    let root = private_directory();
    let dir = root.path().join(SENSITIVE);
    let report = doctor(&dir, "0", &[], 1);
    assert!(report.contains("FAIL  Server"));
    assert!(report.contains("FAIL  Storage"));
    assert!(report.contains("FAIL  Database"));
    assert!(report.contains("FAIL  Encryption"));
    assert!(!dir.exists());

    let report = doctor(root.path(), "0", &[], 1);
    assert!(report.contains("FAIL  Database"));
    assert!(report.contains("FAIL  Encryption"));
    assert_eq!(fs::read_dir(root.path()).unwrap().count(), 0);
}

#[test]
fn doctor_redacts_invalid_options_and_keys() {
    let dir = private_directory();
    let env = [
        ("PUBLIC_ORIGIN", "http://example.org/SENTINEL-PRIVATE"),
        ("SECRET_KEY", SENSITIVE),
    ];
    let report = doctor(dir.path(), "0", &env, 1);
    assert!(report.contains("FAIL  Encryption"));
    assert!(report.contains("FAIL  Origin"));
    doctor(dir.path(), SENSITIVE, &env, 2);

    let key = fernet::Fernet::generate_key();
    let env = [
        ("SECRET_KEY", key.as_str()),
        ("PREVIOUS_SECRET_KEYS", SENSITIVE),
    ];
    let report = doctor(dir.path(), "0", &env, 1);
    assert!(report.contains("FAIL  Encryption"));
    assert!(!report.contains(&key));
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
}

#[test]
fn doctor_checks_the_live_service_and_offline_storage_independently() {
    let root = private_directory();
    let dir = root.path().join(SENSITIVE);
    let mut child = Command::new(BINARY)
        .env_clear()
        .args(["serve", "--port", "0", "--data-dir"])
        .arg(&dir)
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut line = String::new();
    BufReader::new(child.stdout.take().unwrap())
        .read_line(&mut line)
        .unwrap();
    let port = line.trim().rsplit_once(':').unwrap().1;
    let output = invoke(&dir, port, &[]);
    child.kill().unwrap();
    child.wait().unwrap();
    let report = report(&dir, output, 0);
    assert!(report.contains("OK    Server"));
    assert!(report.contains("WARN  Origin"));
    let key = fs::read_to_string(dir.join("secret.key")).unwrap();
    assert!(!report.contains(key.trim()));

    let db = dir.join("secrets.db");
    let before = fs::read(&db).unwrap();
    let report = doctor(
        &dir,
        "0",
        &[("PUBLIC_ORIGIN", "https://share.example.org")],
        1,
    );
    assert!(report.contains("FAIL  Server"));
    if cfg!(unix) {
        assert!(report.contains("OK    Storage"));
    }
    for check in ["Database", "Encryption", "Origin"] {
        assert!(report.contains(&format!("OK    {check}")), "{report}");
    }
    assert_eq!(fs::read(db).unwrap(), before);
    assert_eq!(fs::read_dir(&dir).unwrap().count(), 2);
}

#[tokio::test]
async fn doctor_rejects_incompatible_schema_without_creating_wal_files() {
    use sqlx::{
        ConnectOptions, Connection,
        sqlite::{SqliteConnectOptions, SqliteJournalMode},
    };

    let dir = private_directory();
    let file = dir.path().join("secrets.db");
    let mut db = SqliteConnectOptions::new()
        .filename(&file)
        .create_if_missing(true)
        .journal_mode(SqliteJournalMode::Wal)
        .connect()
        .await
        .unwrap();
    sqlx::query("CREATE TABLE unrelated (text TEXT)")
        .execute(&mut db)
        .await
        .unwrap();
    let wal = dir.path().join("secrets.db-wal");
    let pending = fs::read(&wal).unwrap();
    assert!(!pending.is_empty());
    let report = doctor(dir.path(), "0", &[], 1);
    assert!(report.contains("WARN  Database"), "{report}");
    assert_eq!(fs::read(&wal).unwrap(), pending);

    db.close().await.unwrap();
    let before = fs::read(&file).unwrap();
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    let report = doctor(
        dir.path(),
        "0",
        &[("PUBLIC_ORIGIN", "https://localhost")],
        1,
    );
    assert!(report.contains("FAIL  Database — empty or incompatible"));
    assert!(report.contains("WARN  Origin — local-only HTTPS"));
    assert_eq!(fs::read(file).unwrap(), before);
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);

    let journal = dir.path().join("secrets.db-journal");
    fs::write(&journal, SENSITIVE).unwrap();
    let report = doctor(dir.path(), "0", &[], 1);
    assert!(report.contains("WARN  Database"), "{report}");
    assert_eq!(fs::read_to_string(journal).unwrap(), SENSITIVE);
}

#[cfg(unix)]
#[test]
fn doctor_reports_unsafe_permissions_and_honors_key_precedence() {
    use std::os::unix::fs::PermissionsExt;

    let dir = private_directory();
    let file = dir.path().join("secret.key");
    let key = fernet::Fernet::generate_key();
    fs::write(&file, &key).unwrap();
    fs::set_permissions(&file, fs::Permissions::from_mode(0o644)).unwrap();
    let report = doctor(dir.path(), "0", &[], 1);
    assert!(report.contains("FAIL  Encryption"));
    let report = doctor(dir.path(), "0", &[("SECRET_KEY", &key)], 1);
    assert!(report.contains("OK    Encryption"));
    assert!(!report.contains(&key));

    let db = dir.path().join("secrets.db");
    fs::write(&db, []).unwrap();
    for mode in [0o400, 0o460, 0o260] {
        fs::set_permissions(&db, fs::Permissions::from_mode(mode)).unwrap();
        assert!(
            doctor(dir.path(), "0", &[], 1).contains("FAIL  Storage"),
            "{mode:o}"
        );
    }
    fs::set_permissions(&db, fs::Permissions::from_mode(0o600)).unwrap();
    fs::set_permissions(dir.path(), fs::Permissions::from_mode(0o755)).unwrap();
    assert!(doctor(dir.path(), "0", &[], 1).contains("FAIL  Storage"));
}
