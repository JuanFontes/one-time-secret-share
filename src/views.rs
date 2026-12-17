use axum::{
    extract::Path,
    http::{StatusCode, header::CONTENT_TYPE},
    response::{IntoResponse, Response},
};
use minijinja::{
    AutoEscape, Environment, Error, ErrorKind,
    value::{Kwargs, Value, from_args},
};

fn static_file(name: &str) -> Option<(&'static str, &'static str)> {
    Some(match name {
        "app.js" => (
            "text/javascript; charset=utf-8",
            include_str!("../app/static/app.js"),
        ),
        "styles.css" => (
            "text/css; charset=utf-8",
            include_str!("../app/static/styles.css"),
        ),
        "icons.svg" => ("image/svg+xml", include_str!("../app/static/icons.svg")),
        "mark.svg" => ("image/svg+xml", include_str!("../app/static/mark.svg")),
        "lucide-license.txt" => (
            "text/plain; charset=utf-8",
            include_str!("../app/static/lucide-license.txt"),
        ),
        _ => return None,
    })
}

pub(crate) async fn asset(Path(name): Path<String>) -> Response {
    match static_file(&name) {
        Some((mime, body)) => ([(CONTENT_TYPE, mime)], body).into_response(),
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

fn url_for(endpoint: &str, kwargs: Kwargs) -> Result<Value, Error> {
    let path = match endpoint {
        "index" => "/".to_owned(),
        "revoke" => "/revoke".to_owned(),
        "closed" => "/closed".to_owned(),
        "static" => {
            let file: String = kwargs.get("filename")?;
            if static_file(&file).is_none() {
                return Err(Error::new(
                    ErrorKind::InvalidOperation,
                    "unknown static file",
                ));
            }
            format!("/static/{file}")
        }
        _ => return Err(Error::new(ErrorKind::InvalidOperation, "unknown endpoint")),
    };
    kwargs.assert_all_used()?;
    // Only the literal paths and allowlisted filenames above are trusted.
    Ok(Value::from_safe_string(path))
}

pub(crate) fn templates() -> Result<Environment<'static>, Error> {
    let mut env = Environment::new();
    env.set_auto_escape_callback(|_| AutoEscape::Html);
    env.add_function("url_for", url_for);
    // The shared editor uses Python's "{:,}".format(max_bytes).
    env.set_unknown_method_callback(|_, object, method, args| {
        if method != "format" || object.as_str() != Some("{:,}") {
            return Err(Error::from(ErrorKind::UnknownMethod));
        }
        let (bytes,): (usize,) = from_args(args)?;
        let mut text = bytes.to_string();
        let mut position = text.len();
        while position > 3 {
            position -= 3;
            text.insert(position, ',');
        }
        Ok(Value::from(text))
    });
    env.add_template("base.html", include_str!("../app/templates/base.html"))?;
    env.add_template("index.html", include_str!("../app/templates/index.html"))?;
    env.add_template("result.html", include_str!("../app/templates/result.html"))?;
    env.add_template("reveal.html", include_str!("../app/templates/reveal.html"))?;
    env.add_template("secret.html", include_str!("../app/templates/secret.html"))?;
    env.add_template(
        "revoked.html",
        include_str!("../app/templates/revoked.html"),
    )?;
    env.add_template("error.html", include_str!("../app/templates/error.html"))?;
    env.add_template("closed.html", include_str!("../app/templates/closed.html"))?;
    Ok(env)
}

#[cfg(test)]
mod tests {
    use super::*;
    use minijinja::context;

    #[test]
    fn editor_keeps_the_selected_duration_and_utf8_limit() {
        let env = templates().unwrap();
        let html = env
            .get_template("index.html")
            .unwrap()
            .render(context! {
                form_token => "intent", max_bytes => 16384, expire => "60",
                error => "Invalid <message>", error_field => "secret",
            })
            .unwrap();
        assert!(html.contains(r#"action="/" method="post""#));
        assert!(html.contains(r#"name="form_token" value="intent""#));
        assert!(html.contains(r#"data-max-bytes="16384""#));
        assert!(html.contains("16,384 bytes max"));
        assert!(html.contains(r#"<option value="60" selected>1 hour</option>"#));
        assert!(html.contains("Invalid &lt;message&gt;"));
        assert!(html.contains(r#"href="/static/icons.svg#clock""#));
    }

    #[test]
    fn secret_preserves_leading_newlines_and_cannot_escape_the_textarea() {
        let env = templates().unwrap();
        let template = env.get_template("secret.html").unwrap();
        for prefix in ["", "\n", "\n\n"] {
            let secret = format!("{prefix}  ação 🔑 & </textarea><script>alert(1)</script>  \n");
            let html = template.render(context! { secret }).unwrap();
            // Browsers discard exactly one initial LF inside a textarea.
            assert!(html.contains(&format!(">\n{prefix}  ação 🔑 &amp; &lt;")));
            assert!(html.contains("  \n</textarea>"));
            assert_eq!(html.matches("</textarea>").count(), 1);
            assert!(!html.contains("<script>alert"));
            assert!(html.contains(r#"data-copy="secretText""#));
            assert!(html.contains(r#"data-closed-url="/closed""#));
        }
    }

    #[test]
    fn result_keeps_the_share_link_and_revocation_separate() {
        let env = templates().unwrap();
        let html = env
            .get_template("result.html")
            .unwrap()
            .render(context! {
                secret_url => "https://example.org/secret/share-token",
                expires_at => "2026-12-17T15:30:00Z",
                remaining_ms => 59990, expire_label => "1 minute",
                form_token => "intent", revoke_token => "private-token",
            })
            .unwrap();
        assert_eq!(html.matches("share-token").count(), 1);
        assert!(html.contains("share-token</textarea>"));
        assert!(html.contains(r#"data-copy="secret-url""#));
        assert!(html.contains(r#"data-remaining-ms="59990">2026-12-17 15:30:00 UTC"#));
        assert!(html.contains(r#"action="/revoke" method="post""#));
        assert!(html.contains(r#"name="revoke_token" value="private-token""#));
        assert!(html.contains(r#"data-closed-url="/closed""#));
    }

    #[test]
    fn confirmation_and_status_pages_inherit_the_shared_layout() {
        let env = templates().unwrap();
        for (name, title) in [
            ("reveal.html", "One-time access"),
            ("revoked.html", "Link revoked"),
            ("error.html", "Link unavailable"),
            ("closed.html", "Closed"),
        ] {
            let html = env
                .get_template(name)
                .unwrap()
                .render(context! {
                    title, code => 404, message => "Ask the sender.", form_token => "intent",
                })
                .unwrap();
            assert!(html.contains(&format!("<h1>{title}</h1>")));
            assert!(html.contains(r#"href="/static/styles.css""#));
            assert!(html.contains(r#"src="/static/app.js""#));
        }
    }

    #[tokio::test]
    async fn only_embedded_assets_are_served_with_their_mime_types() {
        for (name, mime) in [
            ("app.js", "text/javascript; charset=utf-8"),
            ("styles.css", "text/css; charset=utf-8"),
            ("icons.svg", "image/svg+xml"),
            ("mark.svg", "image/svg+xml"),
            ("lucide-license.txt", "text/plain; charset=utf-8"),
        ] {
            let response = asset(Path(name.to_owned())).await;
            assert_eq!(response.status(), StatusCode::OK);
            assert_eq!(response.headers()[CONTENT_TYPE], mime);
            let bytes = axum::body::to_bytes(response.into_body(), 65536)
                .await
                .unwrap();
            assert!(!bytes.is_empty());
        }
        for name in ["missing.css", "../templates/secret.html", ".env"] {
            let response = asset(Path(name.to_owned())).await;
            assert_eq!(response.status(), StatusCode::NOT_FOUND);
        }
    }
}
