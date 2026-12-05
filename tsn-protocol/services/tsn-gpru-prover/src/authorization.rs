use axum::http::{HeaderMap, Method, Uri};
use hmac::{Hmac, Mac};
use sha2::{Digest, Sha256};
use std::time::{SystemTime, UNIX_EPOCH};

pub const MAX_AUTH_WINDOW_SECONDS: u64 = 300;

pub fn unix_seconds() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("system clock precedes the Unix epoch")
        .as_secs()
}

pub fn valid_id(id: &str) -> bool {
    (1..=96).contains(&id.len())
        && id.as_bytes()[0].is_ascii_alphanumeric()
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

pub fn canonical_digest(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

pub struct Authorizer {
    requester: String,
    key: [u8; 32],
}

impl Authorizer {
    pub fn new(requester: String, key_hex: &str) -> Result<Self, &'static str> {
        if !valid_id(&requester) || !canonical_digest(key_hex) {
            return Err("invalid prover requester or authentication key");
        }
        let mut key = [0; 32];
        hex::decode_to_slice(key_hex, &mut key).map_err(|_| "invalid prover authentication key")?;
        Ok(Self { requester, key })
    }

    pub fn authenticate(
        &self,
        method: &Method,
        uri: &Uri,
        headers: &HeaderMap,
        body: &[u8],
        now: u64,
    ) -> Option<&str> {
        let header = |name| headers.get(name)?.to_str().ok();
        let requester = header("x-gpru-requester")?;
        let expires = header("x-gpru-auth-expires")?;
        let signature = header("x-gpru-signature")?;
        let deadline = expires.parse::<u64>().ok()?;
        if requester != self.requester
            || uri.query().is_some()
            || !canonical_digest(signature)
            || expires != deadline.to_string()
            || !(now..=now.checked_add(MAX_AUTH_WINDOW_SECONDS)?).contains(&deadline)
        {
            return None;
        }
        self.mac(method, uri.path(), expires, body)
            .verify_slice(&hex::decode(signature).ok()?)
            .ok()?;
        Some(&self.requester)
    }

    fn mac(&self, method: &Method, path: &str, expires: &str, body: &[u8]) -> Hmac<Sha256> {
        let mut mac = Hmac::<Sha256>::new_from_slice(&self.key).expect("fixed-length HMAC key");
        for part in [
            b"TSN_GPRU_JOB_AUTH_V1".as_slice(),
            method.as_str().as_bytes(),
            path.as_bytes(),
            self.requester.as_bytes(),
            expires.as_bytes(),
        ] {
            mac.update(part);
            mac.update(b"\n");
        }
        mac.update(&Sha256::digest(body));
        mac
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn authenticates_only_the_exact_job_request() {
        let auth = Authorizer::new("tsn-node".into(), &"17".repeat(32)).unwrap();
        let uri = "/v1/jobs".parse().unwrap();
        let body = br#"{"jobId":"credit-a"}"#;
        let mut headers = HeaderMap::new();
        headers.insert("x-gpru-requester", "tsn-node".parse().unwrap());
        headers.insert("x-gpru-auth-expires", "130".parse().unwrap());
        let signature = hex::encode(
            auth.mac(&Method::POST, "/v1/jobs", "130", body)
                .finalize()
                .into_bytes(),
        );
        headers.insert("x-gpru-signature", signature.parse().unwrap());
        assert_eq!(
            auth.authenticate(&Method::POST, &uri, &headers, body, 100),
            Some("tsn-node")
        );
        assert!(
            auth.authenticate(&Method::POST, &uri, &headers, b"{}", 100)
                .is_none()
        );
        assert!(
            auth.authenticate(&Method::GET, &uri, &headers, body, 100)
                .is_none()
        );
        assert!(
            auth.authenticate(&Method::POST, &uri, &headers, body, 131)
                .is_none()
        );
    }
}
