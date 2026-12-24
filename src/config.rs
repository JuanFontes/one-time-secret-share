use clap::Parser;
use fernet::{Fernet, MultiFernet};
use std::{
    env, fs,
    io::{self, Write},
    net::{Ipv4Addr, SocketAddr},
    path::{Path, PathBuf},
};
use url::{Host, Url};

use crate::auth::Signer;

#[derive(Parser)]
#[command(version, about = "Share a short message through a one-time link")]
pub(crate) struct Options {
    /// Serve by default, check local readiness, or run read-only diagnostics with doctor.
    #[arg(value_parser = ["serve", "check", "doctor"])]
    pub command: Option<String>,

    /// Private directory for secrets.db and the generated key.
    #[arg(
        long,
        hide_env_values = true,
        env = "SECRET_SHARE_DATA_DIR",
        default_value = ".secret-share"
    )]
    pub data_dir: PathBuf,

    /// Listen on this IPv4 address. Keep the default outside containers.
    #[arg(long, default_value = "127.0.0.1")]
    pub bind: Ipv4Addr,

    /// Local HTTP port. Use 0 to allocate an available port.
    #[arg(long, hide_env_values = true, env = "PORT", default_value_t = 5050)]
    pub port: u16,

    /// Canonical HTTPS origin behind a reverse proxy.
    #[arg(long, hide_env_values = true, env = "PUBLIC_ORIGIN")]
    origin: Option<String>,

    #[arg(
        long,
        hide_env_values = true,
        env = "CREATIONS_PER_MINUTE",
        default_value_t = 20
    )]
    pub creations_per_minute: i64,

    #[arg(
        long,
        hide_env_values = true,
        env = "GLOBAL_CREATIONS_PER_MINUTE",
        default_value_t = 120
    )]
    pub global_creations_per_minute: i64,
}

pub(crate) struct Origin {
    pub base: String,
    pub local_only: bool,
    hosts: Vec<String>,
}

impl Origin {
    pub fn host(&self) -> &str {
        &self.hosts[0]
    }
    pub fn accepts(&self, host: &str) -> bool {
        self.hosts
            .iter()
            .any(|allowed| allowed.eq_ignore_ascii_case(host))
    }
    pub fn secure(&self) -> bool {
        self.base.starts_with("https://")
    }
}

impl Options {
    pub fn origin(&self, address: SocketAddr) -> Result<Origin, &'static str> {
        let Some(value) = self.origin.as_deref().filter(|v| !v.is_empty()) else {
            let port = address.port();
            let suffix = if port == 80 {
                String::new()
            } else {
                format!(":{port}")
            };
            return Ok(Origin {
                base: format!("http://127.0.0.1{suffix}"),
                local_only: true,
                hosts: vec![format!("localhost{suffix}"), format!("127.0.0.1{suffix}")],
            });
        };
        const INVALID: &str = "Use a canonical HTTPS origin without a path, credentials or query";
        let parsed = Url::parse(value).map_err(|_| INVALID)?;
        let base = parsed.origin().ascii_serialization();
        if parsed.scheme() != "https"
            || parsed.port() == Some(0)
            || !(value == base || value == format!("{base}/"))
        {
            return Err(INVALID);
        }
        let local_only = match parsed.host().ok_or(INVALID)? {
            Host::Domain(domain) => {
                let name = domain.trim_end_matches('.');
                name == "localhost" || name.ends_with(".localhost")
            }
            Host::Ipv4(ip) => ip.is_loopback(),
            Host::Ipv6(ip) => {
                ip.is_loopback() || ip.to_ipv4_mapped().is_some_and(|v| v.is_loopback())
            }
        };
        Ok(Origin {
            local_only,
            hosts: vec![base["https://".len()..].to_owned()],
            base,
        })
    }
}

fn read_key(dir: &Path) -> io::Result<String> {
    let path = dir.join("secret.key");
    let meta = path.symlink_metadata()?;
    if !meta.is_file() {
        return Err(io::Error::other("Expected a regular secret.key file"));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if meta.permissions().mode() & 0o077 != 0 {
            return Err(io::Error::other("Restrict secret.key permissions to 0600"));
        }
    }
    Ok(fs::read_to_string(path)?.trim_end().to_owned())
}

fn persistent_key(dir: &Path) -> io::Result<String> {
    match read_key(dir) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => {}
        result => return result,
    }
    if dir.join("secrets.db").try_exists()? {
        return Err(io::Error::other(
            "Database exists without secret.key. Restore its key or set SECRET_KEY.",
        ));
    }
    let key = Fernet::generate_key();
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(dir.join("secret.key"))?;
    writeln!(file, "{key}")?;
    file.sync_all()?;
    Ok(key)
}

pub(crate) fn private_directory(dir: &Path) -> io::Result<fs::Metadata> {
    let meta = dir.symlink_metadata()?;
    if !meta.is_dir() {
        return Err(io::Error::other(
            "Expected a private data directory, not a symlink",
        ));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if meta.permissions().mode() & 0o077 != 0 {
            return Err(io::Error::other(
                "Choose a private data directory with permissions 0700",
            ));
        }
    }
    Ok(meta)
}

pub(crate) fn keys(dir: &Path) -> Result<(Signer, MultiFernet), Box<dyn std::error::Error>> {
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.create(dir)?;
    private_directory(dir)?;
    configured_keys(|| persistent_key(dir))
}

pub(crate) fn check_keys(dir: &Path) -> bool {
    configured_keys(|| {
        private_directory(dir)?;
        read_key(dir)
    })
    .is_ok()
}

fn configured_keys(
    file_key: impl FnOnce() -> io::Result<String>,
) -> Result<(Signer, MultiFernet), Box<dyn std::error::Error>> {
    let key = match env::var("SECRET_KEY") {
        Ok(value) => value,
        Err(env::VarError::NotPresent) => file_key()?,
        Err(_) => return Err("Invalid SECRET_KEY".into()),
    };
    let mut ciphers = vec![Fernet::new(&key).ok_or("Invalid Fernet key")?];
    let previous = match env::var("PREVIOUS_SECRET_KEYS") {
        Ok(value) => value,
        Err(env::VarError::NotPresent) => String::new(),
        Err(_) => return Err("Invalid PREVIOUS_SECRET_KEYS".into()),
    };
    for old in previous.split(',').map(str::trim).filter(|s| !s.is_empty()) {
        ciphers.push(Fernet::new(old).ok_or("Invalid PREVIOUS_SECRET_KEYS")?);
    }
    Ok((Signer::new(&key), MultiFernet::new(ciphers)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reuse_key_and_refuse_silent_replacement() {
        let dir = tempfile::tempdir().unwrap();
        let key = persistent_key(dir.path()).unwrap();
        assert!(Fernet::new(&key).is_some());
        assert_eq!(persistent_key(dir.path()).unwrap(), key);
        fs::write(dir.path().join("secrets.db"), []).unwrap();
        fs::remove_file(dir.path().join("secret.key")).unwrap();
        assert!(persistent_key(dir.path()).is_err());
    }

    #[test]
    fn local_links_are_identified_by_their_destination_even_over_https() {
        let mut opts = Options::parse_from(["secret-share", "serve"]);
        let addr = "0.0.0.0:5050".parse().unwrap();
        for (base, local) in [
            ("", true),
            ("https://localhost:8443", true),
            ("https://test.localhost", true),
            ("https://127.0.0.2", true),
            ("https://[::1]", true),
            ("https://[::ffff:7f00:1]", true),
            ("https://localhost.example.org", false),
            ("https://share.example.org:8443", false),
        ] {
            opts.origin = Some(base.into());
            assert_eq!(opts.origin(addr).unwrap().local_only, local, "{base}");
        }
    }

    #[test]
    fn only_exact_https_authorities_are_accepted_behind_a_proxy() {
        let mut opts = Options::parse_from(["secret-share", "serve"]);
        let addr = "127.0.0.1:5050".parse().unwrap();
        opts.origin = Some("https://share.example.org:8080/".into());
        let origin = opts.origin(addr).unwrap();
        assert!(origin.secure() && origin.accepts("share.example.org:8080"));
        assert!(!origin.accepts("share.example.org"));
        for bad in [
            "http://example.org",
            "https://user@example.org",
            "https://example.org/secret",
            "https://example.org?x",
        ] {
            opts.origin = Some(bad.into());
            assert!(opts.origin(addr).is_err());
        }
    }
}
