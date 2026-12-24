mod auth;
mod config;
mod doctor;
mod store;
mod views;
mod web;

use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use clap::Parser;
use config::Options;
use std::{
    io::{Read, Write},
    net::{Ipv4Addr, SocketAddr, TcpStream},
    process::ExitCode,
    time::{Duration, Instant},
};
use store::Store;
use tokio::{net::TcpListener, time::MissedTickBehavior};

fn random_token() -> String {
    let mut bytes = [0; 32];
    getrandom::fill(&mut bytes).expect("OS randomness unavailable");
    URL_SAFE_NO_PAD.encode(bytes)
}

async fn sweep(store: Store) {
    let mut interval = tokio::time::interval(Duration::from_secs(60));
    interval.set_missed_tick_behavior(MissedTickBehavior::Skip);
    loop {
        interval.tick().await;
        if let Err(error) = store.cleanup().await {
            eprintln!("Cleanup failed ({error}). Retrying in one minute.");
        }
    }
}

// Probe the container itself. Do not send a request through the external proxy.
fn check(options: &Options) -> Result<(), Box<dyn std::error::Error>> {
    let address = SocketAddr::from((Ipv4Addr::LOCALHOST, options.port));
    let origin = options.origin(address)?;
    let timeout = Duration::from_secs(2);
    let mut client = TcpStream::connect_timeout(&address, timeout)?;
    client.set_write_timeout(Some(timeout))?;
    write!(
        client,
        "GET /healthz HTTP/1.1\r\nHost: {}\r\nConnection: close\r\n\r\n",
        origin.host()
    )?;
    // Connection: close lets us check the entire body, including unexpected bytes.
    let deadline = Instant::now() + timeout;
    let mut response = [0; 8192];
    let mut used = 0;
    while used < response.len() {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            break;
        }
        client.set_read_timeout(Some(remaining))?;
        let count = client.read(&mut response[used..])?;
        if count == 0 {
            if healthy_response(std::str::from_utf8(&response[..used])?) {
                return Ok(());
            }
            break;
        }
        used += count;
    }
    Err("Service is not ready".into())
}

fn healthy_response(response: &str) -> bool {
    let Some((headers, "ok\n")) = response.split_once("\r\n\r\n") else {
        return false;
    };
    let mut lines = headers.split("\r\n");
    if lines.next() != Some("HTTP/1.1 200 OK") {
        return false;
    }
    let mut ready = false;
    for line in lines {
        let Some((name, value)) = line.split_once(':') else {
            return false;
        };
        if name.eq_ignore_ascii_case(web::HEALTH_HEADER) {
            if ready || value.trim() != "ready" {
                return false;
            }
            ready = true;
        }
        if name.eq_ignore_ascii_case("transfer-encoding")
            || (name.eq_ignore_ascii_case("content-length") && value.trim() != "3")
        {
            return false;
        }
    }
    ready
}

#[tokio::main(worker_threads = 2)]
async fn main() -> Result<ExitCode, Box<dyn std::error::Error>> {
    let options = match Options::try_parse() {
        Ok(options) => options,
        // Clap's parse errors can include the original argument or environment value.
        Err(error)
            if error.use_stderr() && std::env::args_os().skip(1).any(|arg| arg == "doctor") =>
        {
            eprintln!("FAIL  Configuration — invalid arguments or environment settings");
            return Ok(ExitCode::from(2));
        }
        Err(error) => error.exit(),
    };
    match options.command.as_deref() {
        Some("check") => return check(&options).map(|()| ExitCode::SUCCESS),
        Some("doctor") => return Ok(doctor::run(&options).await),
        _ => {}
    }
    let listener = TcpListener::bind((options.bind, options.port)).await?;
    let origin = options.origin(listener.local_addr()?)?;
    let (signer, cipher) = config::keys(&options.data_dir)?;
    let store = Store::open(&options.data_dir.join("secrets.db"), cipher).await?;
    let state = web::App {
        templates: views::templates()?,
        store: store.clone(),
        origin,
        signer,
        creations: options.creations_per_minute,
        global_creations: options.global_creations_per_minute,
    };
    println!(
        "One-Time Secret Share {} — {}",
        env!("CARGO_PKG_VERSION"),
        state.origin.base
    );
    let service = web::router(state).into_make_service_with_connect_info::<SocketAddr>();
    let task = tokio::spawn(sweep(store));
    let result = axum::serve(listener, service)
        .with_graceful_shutdown(shutdown())
        .await;
    task.abort();
    result?;
    Ok(ExitCode::SUCCESS)
}

async fn shutdown() {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{SignalKind, signal};
        let mut terminate = signal(SignalKind::terminate()).expect("SIGTERM handler");
        tokio::select! {
            _ = tokio::signal::ctrl_c() => (),
            _ = terminate.recv() => (),
        }
    }
    #[cfg(not(unix))]
    let _ = tokio::signal::ctrl_c().await;
}

#[cfg(test)]
mod tests {
    use super::*;
    use fernet::{Fernet, MultiFernet};
    use std::io::{BufRead, BufReader};

    fn check_options(address: SocketAddr) -> Options {
        Options::parse_from([
            "secret-share",
            "check",
            "--port",
            &address.port().to_string(),
            "--origin",
            "https://share.example.org",
        ])
    }

    fn probe(response: &str) -> bool {
        let listener = std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let options = check_options(listener.local_addr().unwrap());
        std::thread::scope(|scope| {
            scope.spawn(|| {
                let (mut client, _) = listener.accept().unwrap();
                for line in BufReader::new(&client).lines() {
                    if line.unwrap().is_empty() {
                        break;
                    }
                }
                client.write_all(response.as_bytes()).unwrap();
            });
            check(&options).is_ok()
        })
    }

    #[test]
    fn readiness_rejects_another_service_on_the_same_port() {
        assert!(!probe("HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\nhello"));
        assert!(!probe("HTTP/1.1 200 OK\r\nContent-Length: 3\r\n\r\nok\n"));
        assert!(!probe(
            "HTTP/1.1 503 Unavailable\r\nX-Secret-Share-Health: ready\r\nContent-Length: 3\r\n\r\nok\n"
        ));
    }

    #[test]
    fn readiness_rejects_incomplete_or_malformed_responses() {
        let prefix = "HTTP/1.1 200 OK\r\nX-Secret-Share-Health: ready\r\n";
        assert!(healthy_response(&format!(
            "{prefix}Content-Length: 3\r\n\r\nok\n"
        )));
        for suffix in [
            "",
            "Content-Length: 3\r\n\r\nok",
            "Content-Length: 4\r\n\r\nok\n",
            "Content-Length: 3\r\n\r\nok\nextra",
            "X-Secret-Share-Health: ready\r\nContent-Length: 3\r\n\r\nok\n",
            "X-Secret-Share-Health: unavailable\r\nContent-Length: 3\r\n\r\nok\n",
            "Transfer-Encoding: chunked\r\n\r\nok\n",
            "broken header\r\n\r\nok\n",
        ] {
            assert!(
                !healthy_response(&format!("{prefix}{suffix}")),
                "{suffix:?}"
            );
        }
        assert!(!probe(&format!(
            "{prefix}X-Test: {}\r\nContent-Length: 3\r\n\r\nok\n",
            "x".repeat(8192)
        )));
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn readiness_accepts_the_running_application() {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let address = listener.local_addr().unwrap();
        let options = check_options(address);
        let dir = tempfile::tempdir().unwrap();
        let key = Fernet::generate_key();
        let cipher = MultiFernet::new(vec![Fernet::new(&key).unwrap()]);
        let service = web::router(web::App {
            templates: views::templates().unwrap(),
            store: Store::open(&dir.path().join("secrets.db"), cipher)
                .await
                .unwrap(),
            origin: options.origin(address).unwrap(),
            signer: auth::Signer::new(&key),
            creations: options.creations_per_minute,
            global_creations: options.global_creations_per_minute,
        });
        let task = tokio::spawn(async move { axum::serve(listener, service).await.unwrap() });
        check(&options).unwrap();
        task.abort();
    }
}
