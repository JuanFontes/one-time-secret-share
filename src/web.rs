use crate::{
    auth::Signer,
    config::Origin,
    random_token,
    store::{Store, StoreError},
    views,
};
use axum::{
    Extension, Form, Router,
    extract::{ConnectInfo, DefaultBodyLimit, Path, Request, State},
    http::{HeaderValue, Method, StatusCode as Status, header},
    middleware::{self, Next},
    response::{Html, IntoResponse, Response},
    routing::{get, post},
};
use minijinja::{Environment, Value, context};
use serde::Deserialize;
use std::{net::SocketAddr, sync::Arc};
use time::{OffsetDateTime, format_description::well_known::Rfc3339};

const MAX_BYTES: usize = 16 * 1024;
const FORM_LIFETIME: i64 = 1800;
const CSP: &str = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";
type Shared = Arc<App>;
type Reply = Result<Response, Status>;

pub(crate) struct App {
    pub templates: Environment<'static>,
    pub store: Store,
    pub origin: Origin,
    pub signer: Signer,
    pub creations: i64,
    pub global_creations: i64,
}

pub(crate) fn router(app: App) -> Router {
    let state = Arc::new(app);
    Router::new()
        .route("/", get(index).post(create))
        .route("/secret/{key}", get(preview).post(reveal))
        .route("/revoke", post(revoke))
        .route("/closed", get(closed))
        .route("/healthz", get(health))
        .route("/static/{name}", get(views::asset))
        .layer(DefaultBodyLimit::max(6 * MAX_BYTES + 2048))
        .layer(middleware::from_fn_with_state(state.clone(), protect))
        .with_state(state)
}

fn now() -> i64 {
    OffsetDateTime::now_utc().unix_timestamp()
}

#[derive(Clone)]
struct Browser(String);

async fn protect(State(app): State<Shared>, mut request: Request, next: Next) -> Response {
    let secure = app.origin.secure();
    let cookie_name = if secure { "__Host-ots2" } else { "ots2" };
    let headers = request.headers();
    let valid_host = headers
        .get(header::HOST)
        .and_then(|h| h.to_str().ok())
        .is_some_and(|host| app.origin.accepts(host));
    let cookie = headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|h| h.to_str().ok())
        .flat_map(|v| v.split(';'))
        .filter_map(|part| part.trim().split_once('='))
        .find(|(name, _)| *name == cookie_name)
        .map(|(_, value)| value);
    let (session, fresh) = app.signer.session(cookie);
    let needs_cookie = fresh
        && valid_host
        && request.method() == Method::GET
        && (request.uri().path() == "/" || request.uri().path().starts_with("/secret/"));
    request.extensions_mut().insert(Browser(session.clone()));
    let mut response = if valid_host {
        next.run(request).await
    } else {
        Status::BAD_REQUEST.into_response()
    };
    let status = response.status();
    if (status.is_client_error() || status.is_server_error())
        && !response
            .headers()
            .get(header::CONTENT_TYPE)
            .is_some_and(|h| h.as_bytes().starts_with(b"text/html"))
    {
        response = app.error(status);
    }
    let headers = response.headers_mut();
    if needs_cookie {
        let extra = if secure { "; Secure" } else { "" };
        let value = format!("{cookie_name}={session}; Path=/; HttpOnly; SameSite=Lax{extra}");
        headers.insert(header::SET_COOKIE, value.parse().expect("URL-safe cookie"));
    }
    for (key, value) in [
        ("cache-control", "no-store"),
        ("referrer-policy", "no-referrer"),
        ("x-frame-options", "DENY"),
        ("x-content-type-options", "nosniff"),
        ("x-robots-tag", "noindex, nofollow, noarchive"),
    ] {
        headers.insert(key, HeaderValue::from_static(value));
    }
    headers
        .entry(header::CONTENT_SECURITY_POLICY)
        .or_insert(HeaderValue::from_static(CSP));
    if secure {
        headers.insert(
            header::STRICT_TRANSPORT_SECURITY,
            HeaderValue::from_static("max-age=31536000"),
        );
    }
    if status == Status::TOO_MANY_REQUESTS || status == Status::SERVICE_UNAVAILABLE {
        headers.insert(
            header::RETRY_AFTER,
            HeaderValue::from_static(if status == Status::TOO_MANY_REQUESTS {
                "60"
            } else {
                "5"
            }),
        );
    }
    response
}

fn storage_failure(error: StoreError) -> Status {
    match error {
        StoreError::Duplicate => Status::CONFLICT,
        _ => Status::SERVICE_UNAVAILABLE,
    }
}

impl App {
    fn render(&self, template: &str, values: Value) -> Reply {
        let html = self
            .templates
            .get_template(template)
            .and_then(|page| page.render(values))
            .map_err(|_| Status::INTERNAL_SERVER_ERROR)?;
        Ok(Html(html).into_response())
    }

    fn error(&self, status: Status) -> Response {
        let (title, message) = match status.as_u16() {
            403 => (
                "Form unavailable",
                "Reopen the original page with cookies enabled and try again.",
            ),
            404 => (
                "Link unavailable",
                "This link is invalid, expired, revoked or already used. Ask the sender for a new link.",
            ),
            409 => (
                "Already submitted",
                "This form already created a link. No additional link was created.",
            ),
            413 => (
                "Message too large",
                "Shorten the message to 16,384 UTF-8 bytes or fewer.",
            ),
            429 => ("Too many requests", "Wait one minute before trying again."),
            503 => (
                "Temporarily unavailable",
                "Please wait and try the original link again.",
            ),
            500.. => ("Something went wrong", "Please try again later."),
            _ => ("Invalid request", "Check the address and try again."),
        };
        self.error_page(status, title, message)
    }

    fn error_page(&self, status: Status, title: &str, message: &str) -> Response {
        let page = self.render(
            "error.html",
            context! {title, message, code => status.as_u16()},
        );
        (
            status,
            page.unwrap_or_else(|_| "Request failed".into_response()),
        )
            .into_response()
    }

    fn editor(&self, browser: &Browser, expire: &str, error: &str, field: &str) -> Reply {
        let mut page = self.render(
            "index.html",
            context! {
                form_token => self.signer.issue(&browser.0, "create", now()),
                refresh_after => FORM_LIFETIME - 60,
                local_only => self.origin.local_only,
                max_bytes => MAX_BYTES, expire, error, error_field => field
            },
        )?;
        // Only the editor needs to request a fresh form before submitting.
        page.headers_mut().insert(
            header::CONTENT_SECURITY_POLICY,
            format!("{CSP}; connect-src 'self'")
                .parse()
                .expect("static policy"),
        );
        if !error.is_empty() {
            *page.status_mut() = Status::BAD_REQUEST;
        }
        Ok(page)
    }

    fn verify(
        &self,
        browser: &Browser,
        action: &str,
        form: &Submission,
        lifetime: i64,
    ) -> Result<(), Status> {
        self.signer
            .valid(&browser.0, action, &form.form_token, now(), lifetime)
            .then_some(())
            .ok_or(Status::FORBIDDEN)
    }

    async fn limit(&self, bucket: &str, max: i64) -> Result<(), Status> {
        self.store
            .allow(bucket, max)
            .await
            .map_err(storage_failure)?
            .then_some(())
            .ok_or(Status::TOO_MANY_REQUESTS)
    }
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct Submission {
    form_token: String,
    secret: String,
    expire: Option<String>,
    revoke_token: String,
}

async fn index(State(app): State<Shared>, Extension(browser): Extension<Browser>) -> Reply {
    app.editor(&browser, "10", "", "")
}

fn deadline_context(deadline: Option<i64>) -> Result<Value, Status> {
    let Some(deadline) = deadline else {
        return Ok(context! {});
    };
    let expires_at = OffsetDateTime::from_unix_timestamp(deadline)
        .map_err(|_| Status::INTERNAL_SERVER_ERROR)?
        .format(&Rfc3339)
        .map_err(|_| Status::INTERNAL_SERVER_ERROR)?;
    let remaining_ms = (i128::from(deadline) * 1000
        - OffsetDateTime::now_utc().unix_timestamp_nanos() / 1_000_000)
        .max(0) as i64;
    Ok(context! { expires_at, remaining_ms })
}

async fn create(
    State(app): State<Shared>,
    Extension(browser): Extension<Browser>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Form(form): Form<Submission>,
) -> Reply {
    app.verify(&browser, "create", &form, FORM_LIFETIME)?;
    app.limit(&app.signer.bucket("create", addr.ip()), app.creations)
        .await?;
    let expire = form.expire.as_deref().unwrap_or("10");
    let (minutes, label) = match expire {
        "1" => (1, "1 minute"),
        "10" => (10, "10 minutes"),
        "60" => (60, "1 hour"),
        "1440" => (1440, "1 day"),
        _ => return app.editor(&browser, "10", "Choose a listed expiration time.", "expire"),
    };
    let text = form.secret.replace("\r\n", "\n").replace('\r', "\n");
    if text.trim().is_empty() || text.contains('\0') {
        return app.editor(
            &browser,
            expire,
            "Enter a nonblank message without null characters.",
            "secret",
        );
    }
    if text.len() > MAX_BYTES {
        return Err(Status::PAYLOAD_TOO_LARGE);
    }
    app.limit("global-create", app.global_creations).await?;
    let revoke_token = random_token();
    let (key, deadline) = app
        .store
        .save(&text, minutes, &form.form_token, &revoke_token)
        .await
        .map_err(storage_failure)?;
    app.render(
        "result.html",
        context! {
            secret_url => format!("{}/secret/{key}", app.origin.base),
            local_only => app.origin.local_only,
            expire_label => label,
            form_token => app.signer.issue(&browser.0, &format!("revoke:{revoke_token}"), now()),
            revoke_token,
            ..deadline_context(Some(deadline))?,
        },
    )
}

async fn preview(
    State(app): State<Shared>,
    Extension(browser): Extension<Browser>,
    Path(key): Path<String>,
    method: Method,
) -> Reply {
    // HEAD requests need neither a deadline lookup nor a session cookie.
    let deadline = if method == Method::GET {
        app.store
            .pending_deadline(&key)
            .await
            .map_err(storage_failure)?
    } else {
        None
    };
    app.render(
        "reveal.html",
        context! {
            form_token => app.signer.issue(&browser.0, &format!("reveal:{key}"), now()),
            ..deadline_context(deadline)?,
        },
    )
}

async fn reveal(
    State(app): State<Shared>,
    Extension(browser): Extension<Browser>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Path(key): Path<String>,
    Form(form): Form<Submission>,
) -> Reply {
    if let Err(status) = app.verify(&browser, &format!("reveal:{key}"), &form, FORM_LIFETIME) {
        // Offer the same fresh preview for every link without consulting the store.
        let page = app.render("reveal.html", context! {refresh => true})?;
        return Ok((status, page).into_response());
    }
    app.limit(&app.signer.bucket("reveal", addr.ip()), 60)
        .await?;
    let secret = app
        .store
        .consume(&key)
        .await
        .map_err(storage_failure)?
        .ok_or(Status::NOT_FOUND)?;
    app.render("secret.html", context! {secret})
}

async fn revoke(
    State(app): State<Shared>,
    Extension(browser): Extension<Browser>,
    Form(form): Form<Submission>,
) -> Reply {
    app.verify(
        &browser,
        &format!("revoke:{}", form.revoke_token),
        &form,
        86400,
    )?;
    match app.store.revoke(&form.revoke_token).await {
        Ok(true) => app.render("revoked.html", context! {}),
        Ok(false) => Ok(app.error_page(
            Status::NOT_FOUND,
            "Link unavailable",
            "This link may have expired, been revoked or already been used.",
        )),
        Err(StoreError::Database(_)) => {
            // Reuse the verified form without extending its original lifetime.
            let page = app.render(
                "revoke-retry.html",
                context! {form_token => form.form_token, revoke_token => form.revoke_token},
            )?;
            Ok((Status::SERVICE_UNAVAILABLE, page).into_response())
        }
        Err(error) => Err(storage_failure(error)),
    }
}

async fn closed(State(app): State<Shared>) -> Reply {
    app.render("closed.html", context! {})
}

pub(crate) const HEALTH_HEADER: &str = "x-secret-share-health";

async fn health(State(app): State<Shared>) -> Result<impl IntoResponse, Status> {
    app.store.check_ready().await.map_err(storage_failure)?;
    Ok(([(HEALTH_HEADER, "ready")], "ok\n"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use clap::Parser;
    use fernet::{Fernet, MultiFernet};

    #[tokio::test]
    async fn expired_reveal_form_leaves_a_live_link_unused() {
        let dir = tempfile::tempdir().unwrap();
        let key = Fernet::generate_key();
        let cipher = MultiFernet::new(vec![Fernet::new(&key).unwrap()]);
        let store = Store::open(&dir.path().join("secrets.db"), cipher)
            .await
            .unwrap();
        let (link, _) = store
            .save("test message", 60, "intent", "revoke")
            .await
            .unwrap();
        let signer = Signer::new(&key);
        let (session, _) = signer.session(None);
        let form_token = signer.issue(
            &session,
            &format!("reveal:{link}"),
            now() - FORM_LIFETIME - 1,
        );
        let peer = SocketAddr::from(([127, 0, 0, 1], 5050));
        let app = Arc::new(App {
            templates: views::templates().unwrap(),
            store: store.clone(),
            origin: crate::Options::parse_from([
                "secret-share",
                "--origin",
                "https://share.example.org",
            ])
            .origin(peer)
            .unwrap(),
            signer,
            creations: 20,
            global_creations: 120,
        });

        let response = reveal(
            State(app),
            Extension(Browser(session)),
            ConnectInfo(peer),
            Path(link.clone()),
            Form(Submission {
                form_token,
                ..Default::default()
            }),
        )
        .await
        .unwrap();
        assert_eq!(response.status(), Status::FORBIDDEN);
        let body = axum::body::to_bytes(response.into_body(), 65536)
            .await
            .unwrap();
        let html = std::str::from_utf8(&body).unwrap();
        assert!(html.contains(r#"<form method="get">"#));
        assert!(!html.contains("form_token"));
        assert!(!html.contains(&link));
        assert!(!html.contains("test message"));
        assert_eq!(
            store.consume(&link).await.unwrap().as_deref(),
            Some("test message")
        );
        assert!(store.consume(&link).await.unwrap().is_none());
    }
}
