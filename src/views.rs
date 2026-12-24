use axum::{
    extract::Path,
    http::{
        HeaderMap, StatusCode,
        header::{ACCEPT_LANGUAGE, CONTENT_TYPE},
    },
    response::{IntoResponse, Response},
};
use minijinja::{AutoEscape, Environment, Error, Value, context};
use qrcode::{Color, QrCode};
use std::{collections::HashMap, fmt::Write};

#[derive(Clone, Copy)]
pub(crate) enum Language {
    English,
    Portuguese,
    Spanish,
}

impl Language {
    pub(crate) fn requested(headers: &HeaderMap) -> Self {
        // Keep the first supported language on ties. Never echo header values.
        let mut selected = Self::English;
        let mut best = 0;
        for (language, quality) in headers
            .get_all(ACCEPT_LANGUAGE)
            .iter()
            .filter_map(|value| value.to_str().ok())
            .flat_map(|value| value.split(','))
            .filter_map(Self::preference)
        {
            if quality > best {
                selected = language;
                best = quality;
            }
        }
        selected
    }

    fn preference(item: &str) -> Option<(Self, u16)> {
        let mut fields = item.splitn(2, ';');
        let mut parts = fields.next()?.trim().split('-');
        let language = match parts.next()? {
            tag if tag.eq_ignore_ascii_case("pt") => Self::Portuguese,
            tag if tag.eq_ignore_ascii_case("es") => Self::Spanish,
            tag if tag.eq_ignore_ascii_case("en") => Self::English,
            _ => return None,
        };
        if !parts.all(|part| {
            (1..=8).contains(&part.len()) && part.bytes().all(|c| c.is_ascii_alphanumeric())
        }) {
            return None;
        }

        // HTTP quality values carry at most three decimal places.
        let Some(weight) = fields.next() else {
            return Some((language, 1000));
        };
        let (name, value) = weight.trim().split_once('=')?;
        let (whole, decimals) = value.split_once('.').unwrap_or((value, ""));
        if !name.eq_ignore_ascii_case("q")
            || decimals.len() > 3
            || !decimals.bytes().all(|c| c.is_ascii_digit())
        {
            return None;
        }
        let quality = match whole {
            "1" if decimals.bytes().all(|c| c == b'0') => 1000,
            "0" => decimals.parse::<u16>().unwrap_or(0) * 10u16.pow(3 - decimals.len() as u32),
            _ => return None,
        };
        Some((language, quality))
    }

    pub(crate) fn text(self, en: &'static str, pt: &'static str, es: &'static str) -> &'static str {
        match self {
            Self::English => en,
            Self::Portuguese => pt,
            Self::Spanish => es,
        }
    }

    pub(crate) fn tag(self) -> &'static str {
        self.text("en", "pt-BR", "es")
    }
}

// Only numeric geometry enters the SVG. Keep four clear modules on every edge.
fn link_qr(url: &str) -> Option<Value> {
    let code = QrCode::new(url).ok()?;
    let width = code.width();
    let mut path = String::new();
    for (i, color) in code.into_colors().into_iter().enumerate() {
        if color == Color::Dark {
            write!(path, "M{} {}h1v1h-1z", i % width, i / width).unwrap();
        }
    }
    Some(context! { size => width + 8, path })
}

fn static_file(name: &str) -> Option<(&'static str, &'static str)> {
    Some(match name {
        "dark.css" => (
            "text/css; charset=utf-8",
            include_str!("../app/static/dark.css"),
        ),
        "theme.js" => (
            "text/javascript; charset=utf-8",
            include_str!("../app/static/theme.js"),
        ),
        "app.js" => (
            "text/javascript; charset=utf-8",
            // Share the static catalog with the templates without another request.
            concat!(
                "\"use strict\";\nconst messages = ",
                include_str!("../app/static/messages.json"),
                ";\n",
                include_str!("../app/static/app.js"),
            ),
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

pub(crate) fn templates() -> Result<Environment<'static>, Error> {
    let mut env = Environment::new();
    env.set_auto_escape_callback(|_| AutoEscape::Html);
    let messages: HashMap<String, HashMap<String, String>> =
        serde_json::from_str(include_str!("../app/static/messages.json"))
            .expect("valid embedded translations");
    env.add_global("messages", messages);
    env.add_filter("link_qr", link_qr);
    env.add_filter("thousands", |bytes: usize, separator: &str| {
        let mut text = bytes.to_string();
        let mut position = text.len();
        while position > 3 {
            position -= 3;
            text.insert_str(position, separator);
        }
        text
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
    env.add_template(
        "revoke-retry.html",
        include_str!("../app/templates/revoke-retry.html"),
    )?;
    env.add_template("error.html", include_str!("../app/templates/error.html"))?;
    env.add_template("closed.html", include_str!("../app/templates/closed.html"))?;
    Ok(env)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_message_has_all_supported_translations() {
        let messages: HashMap<String, HashMap<String, String>> =
            serde_json::from_str(include_str!("../app/static/messages.json")).unwrap();
        for (key, translations) in messages {
            for language in [Language::English, Language::Portuguese, Language::Spanish] {
                let tag = language.tag();
                assert!(
                    translations
                        .get(tag)
                        .is_some_and(|text| !text.trim().is_empty()),
                    "missing {tag} translation for {key}"
                );
            }
        }
    }

    #[test]
    fn spanish_respects_weights_and_renders_without_scripts() {
        let mut headers = HeaderMap::new();
        for (accept, tag) in [
            ("fr, ES-419;q=0.8, en;q=0.7", "es"),
            ("es-MX, pt-BR", "es"),
            ("pt;q=0.8, es;q=0.7", "pt-BR"),
            ("es;q=0, es-!;q=1", "en"),
        ] {
            headers.insert(ACCEPT_LANGUAGE, accept.parse().unwrap());
            assert_eq!(Language::requested(&headers).tag(), tag);
        }
        let html = templates()
            .unwrap()
            .get_template("result.html")
            .unwrap()
            .render(context! {
                lang => "es", expire => "1440", local_only => true,
                expires_at => "2026-12-17T15:30:00Z", remaining_ms => 59990,
            })
            .unwrap();
        assert!(html.contains("<h1>Enlace listo</h1>"));
        assert!(html.contains("1 día desde la creación"));
        assert!(html.contains("17/12/2026 15:30:00 UTC"));
        assert!(html.contains("Selecciona el texto"));
        assert!(!html.contains("Link ready"));
    }

    #[test]
    fn editor_keeps_the_selected_duration_and_utf8_limit() {
        let env = templates().unwrap();
        let html = env
            .get_template("index.html")
            .unwrap()
            .render(context! {
                form_token => "intent", max_bytes => 16384, expire => "60",
                local_only => false,
                error => "Invalid <message>", error_field => "secret",
            })
            .unwrap();
        assert!(html.contains(r#"action="/" method="post""#));
        assert!(html.contains(r#"name="form_token" value="intent""#));
        assert!(html.contains(r#"data-max-bytes="16384""#));
        assert!(html.contains("16,384 bytes max"));
        assert!(html.contains(r#"<option value="60" selected>1 hour</option>"#));
        assert!(html.contains("Invalid &lt;message&gt;"));
        assert!(!html.contains("only on this device"));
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
                local_only => false,
                expires_at => "2026-12-17T15:30:00Z",
                remaining_ms => 59990, expire_label => "1 minute",
                form_token => "intent", revoke_token => "private-token",
            })
            .unwrap();
        assert_eq!(html.matches("share-token").count(), 1);
        assert!(!html.contains("only on this device"));
        assert!(html.contains("trusted channel"));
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
            ("revoke-retry.html", "Revocation not confirmed"),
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
            ("dark.css", "text/css; charset=utf-8"),
            ("theme.js", "text/javascript; charset=utf-8"),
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
