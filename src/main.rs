mod auth;
mod config;
mod store;
mod views;
mod web;

use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use clap::Parser;
use config::Options;
use std::{
    io::{BufRead, BufReader, Write},
    net::{Ipv4Addr, SocketAddr, TcpStream},
    time::Duration,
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
    client.set_read_timeout(Some(timeout))?;
    client.set_write_timeout(Some(timeout))?;
    write!(
        client,
        "GET /healthz HTTP/1.1\r\nHost: {}\r\nConnection: close\r\n\r\n",
        origin.host()
    )?;
    let mut status = String::new();
    BufReader::new(client).read_line(&mut status)?;
    if !status.starts_with("HTTP/1.1 200 ") {
        return Err("Service is not ready".into());
    }
    Ok(())
}

#[tokio::main(worker_threads = 2)]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let options = Options::parse();
    if options.command.as_deref() == Some("check") {
        return check(&options);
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
    Ok(())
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
