use crate::random_token;
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD as B64};
use hmac::{Hmac, KeyInit, Mac};
use sha2::Sha256;
use std::net::IpAddr;

type Signature = Hmac<Sha256>;

#[derive(Clone)]
pub(crate) struct Signer(Signature);

impl Signer {
    pub fn new(key: &str) -> Self {
        let mut root = Signature::new_from_slice(key.as_bytes()).expect("valid HMAC key");
        root.update(b"secret-share/forms/v2");
        Self(Signature::new_from_slice(&root.finalize().into_bytes()).expect("valid HMAC key"))
    }

    fn mac(&self, fields: &[&str]) -> Signature {
        let mut mac = self.0.clone();
        for field in fields {
            mac.update(&(field.len() as u64).to_be_bytes());
            mac.update(field.as_bytes());
        }
        mac
    }

    pub fn bucket(&self, action: &str, addr: IpAddr) -> String {
        B64.encode(
            self.mac(&["limit", action, &addr.to_string()])
                .finalize()
                .into_bytes(),
        )
    }

    pub fn session(&self, cookie: Option<&str>) -> (String, bool) {
        if let Some(value) = cookie
            && let Some((id, tag)) = value.split_once('.')
            && let Ok(tag) = B64.decode(tag)
            && self.mac(&["session", id]).verify_slice(&tag).is_ok()
        {
            return (value.to_owned(), false);
        }
        let id = random_token();
        let tag = B64.encode(self.mac(&["session", &id]).finalize().into_bytes());
        (format!("{id}.{tag}"), true)
    }

    pub fn issue(&self, session: &str, action: &str, now: i64) -> String {
        let payload = format!("{now}.{}", random_token());
        let tag = self
            .mac(&["form", session, action, &payload])
            .finalize()
            .into_bytes();
        format!("{payload}.{}", B64.encode(tag))
    }

    pub fn valid(&self, session: &str, action: &str, token: &str, now: i64, lifetime: i64) -> bool {
        let Some((payload, encoded)) = token.rsplit_once('.') else {
            return false;
        };
        let Ok(tag) = B64.decode(encoded) else {
            return false;
        };
        if self
            .mac(&["form", session, action, payload])
            .verify_slice(&tag)
            .is_err()
        {
            return false;
        }
        let Some((stamp, _)) = payload.split_once('.') else {
            return false;
        };
        stamp
            .parse::<i64>()
            .is_ok_and(|issued| (now - lifetime..=now).contains(&issued))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn v2_sessions_forms_and_rate_limit_buckets_survive_upgrades() {
        // Fixed HMAC-SHA256 vectors generated with Python hmac and a synthetic zero key.
        let signer = Signer::new("AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=");
        let session = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8.\
                       JBalpUr94gEkTTPpt5a31gK5Gf66IqY8FIMVLBN4Q6E";
        let token = "500.ICEiIyQlJicoKSorLC0uLzAxMjM0NTY3ODk6Ozw9Pj8.\
                     Ako3kzIEDUXaJp-PzX9XnhQSqsU4IQVoTmVCnIDoug4";

        assert_eq!(signer.session(Some(session)), (session.to_owned(), false));
        assert!(signer.valid(session, "create", token, 501, 1800));
        assert_eq!(
            signer.bucket("create", [192, 0, 2, 1].into()),
            "NAP2h6a9S6WJESD9EVInsnPsSxYSZH4j5cydBBSbpNg"
        );
    }

    #[test]
    fn signatures_bind_session_action_link_and_deadline() {
        let signer = Signer::new(&random_token());
        let (browser, _) = signer.session(None);
        assert_eq!(signer.session(Some(&browser)), (browser.clone(), false));
        let token = signer.issue(&browser, "read:a", 500);
        assert!(signer.valid(&browser, "read:a", &token, 2300, 1800));
        assert!(!signer.valid(&browser, "read:a", &token, 2301, 1800));
        assert!(!signer.valid(&browser, "read:a", &token, 499, 1800));
        assert!(!signer.valid(&browser, "read:b", &token, 500, 1800));
        assert!(!signer.valid(&browser, "create", &token, 500, 1800));
        assert!(!signer.valid(&signer.session(None).0, "read:a", &token, 500, 1800));
        assert!(signer.session(Some(&format!("{browser}x"))).1);
        assert!(!Signer::new(&random_token()).valid(&browser, "read:a", &token, 500, 1800));
    }
}
