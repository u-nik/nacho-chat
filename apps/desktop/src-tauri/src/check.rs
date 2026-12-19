//! What the app asks an installation over HTTPS itself, not through a web view: whether an address leads to an
//! installation of Nacho before the app remembers it (`GET /api/version` answers with the build, and the installation
//! knows the sign-in of the app), its file host, which its page names in its content security policy, and the session
//! for a code of the sign-in (src/signin.rs).

use std::time::Duration;

use reqwest::header::{ACCEPT, CONTENT_SECURITY_POLICY, CONTENT_TYPE};
use serde::Deserialize;
use url::Url;

use crate::policy::file_origin_from_csp;
use crate::signin::{APP_PATH, Exchange};

const TIMEOUT: Duration = Duration::from_secs(10);
/// The answer of `/api/version` is a few dozen bytes; a larger one is no installation's.
const MAX_VERSION_BYTES: usize = 16 << 10;
/// The answer of the exchange holds one cookie.
const MAX_SESSION_BYTES: usize = 16 << 10;

#[derive(Debug, PartialEq, Eq)]
pub enum CheckError {
    /// No answer: no such host, no connection, or a certificate the operating system does not trust.
    Unreachable,
    /// An answer, but not from Nacho.
    NotNacho,
    /// Nacho, but a release from before the desktop app, which cannot sign it in.
    Outdated,
}

impl CheckError {
    pub fn code(&self) -> &'static str {
        match self {
            Self::Unreachable => "unreachable",
            Self::NotNacho => "not-nacho",
            Self::Outdated => "outdated",
        }
    }
}

/// Checks the installation and returns its file host, as far as its page names one.
pub async fn check(origin: &Url) -> Result<Option<Url>, CheckError> {
    let client = client().ok_or(CheckError::Unreachable)?;
    let version_url = origin.join("/api/version").map_err(|_| CheckError::NotNacho)?;
    let mut version =
        client.get(version_url).header(ACCEPT, "application/json").send().await.map_err(|_| CheckError::Unreachable)?;
    // A server error says nothing about what runs there: an installation restarting answers so for a moment.
    if version.status().is_server_error() {
        return Err(CheckError::Unreachable);
    }
    if !version.status().is_success() {
        return Err(CheckError::NotNacho);
    }
    let body = read(&mut version, MAX_VERSION_BYTES).await?.ok_or(CheckError::NotNacho)?;
    if !is_version(&body) {
        return Err(CheckError::NotNacho);
    }
    if !knows_app_sign_in(&client, origin).await? {
        return Err(CheckError::Outdated);
    }
    Ok(file_origin(&client, origin).await)
}

/// Whether the installation knows the sign-in of the app: without a challenge, `/auth/app` sends the browser on to
/// the page of a failed sign-in (apps/server/internal/auth, TestAppSignInRejectsWhatNoAppSends). A release from before
/// the app does not know the path.
async fn knows_app_sign_in(client: &reqwest::Client, origin: &Url) -> Result<bool, CheckError> {
    let url = origin.join(APP_PATH).map_err(|_| CheckError::NotNacho)?;
    let response = client.get(url).send().await.map_err(|_| CheckError::Unreachable)?;
    // As for the version: a server error comes from a restart, not from the release.
    if response.status().is_server_error() {
        return Err(CheckError::Unreachable);
    }
    Ok(response.status().is_redirection())
}

/// The body of an answer, up to `max` bytes; None for a longer one.
async fn read(response: &mut reqwest::Response, max: usize) -> Result<Option<Vec<u8>>, CheckError> {
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| CheckError::Unreachable)? {
        if body.len() + chunk.len() > max {
            return Ok(None);
        }
        body.extend_from_slice(&chunk);
    }
    Ok(Some(body))
}

/// Redeems the code of a sign-in: the session cookie for the app's web view as the installation writes it
/// (`Set-Cookie` syntax), or None if it refused the code or did not answer.
pub async fn redeem(exchange: &Exchange) -> Option<String> {
    let mut response = client()?
        .post(exchange.url.clone())
        .header(CONTENT_TYPE, "application/x-www-form-urlencoded")
        .header(ACCEPT, "application/json")
        .body(exchange.form.clone())
        .send()
        .await
        .ok()?;
    if !response.status().is_success() {
        return None;
    }
    session_cookie(&read(&mut response, MAX_SESSION_BYTES).await.ok()??)
}

/// The cookie from the answer of the exchange (apps/server/internal/auth, AppSession).
fn session_cookie(body: &[u8]) -> Option<String> {
    #[derive(Deserialize)]
    struct AppSession {
        cookie: String,
    }
    serde_json::from_slice::<AppSession>(body).ok().map(|session| session.cookie).filter(|cookie| !cookie.is_empty())
}

/// The file host from the content security policy of the installation's page; None if it cannot be read now.
pub async fn file_origin_of(origin: &Url) -> Option<Url> {
    file_origin(&client()?, origin).await
}

fn client() -> Option<reqwest::Client> {
    reqwest::Client::builder()
        .timeout(TIMEOUT)
        // An installation answers itself; a redirect leads somewhere the person did not type.
        .redirect(reqwest::redirect::Policy::none())
        .user_agent(concat!("Nacho-Desktop/", env!("CARGO_PKG_VERSION")))
        .build()
        .ok()
}

async fn file_origin(client: &reqwest::Client, origin: &Url) -> Option<Url> {
    let page = client.get(origin.clone()).send().await.ok()?;
    let policy = page.headers().get(CONTENT_SECURITY_POLICY)?.to_str().ok()?;
    file_origin_from_csp(policy)
}

/// Whether the body is the answer of `/api/version`: an object with the build.
fn is_version(body: &[u8]) -> bool {
    serde_json::from_slice::<serde_json::Value>(body)
        .ok()
        .and_then(|value| value.get("build")?.as_str().map(|build| !build.trim().is_empty()))
        .unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_answer_of_an_installation() {
        assert!(is_version(br#"{"build":"v0.42.0"}"#));
        assert!(is_version(br#"{"build":"dev","other":1}"#));
    }

    #[test]
    fn the_exchange_answers_with_the_cookie() {
        assert_eq!(
            session_cookie(br#"{"cookie":"__Host-nacho-session=abc; Path=/; Secure"}"#).as_deref(),
            Some("__Host-nacho-session=abc; Path=/; Secure")
        );
        for body in [&b""[..], b"{}", br#"{"cookie":""}"#, br#"{"cookie":1}"#, b"<html></html>"] {
            assert_eq!(session_cookie(body), None, "{}", String::from_utf8_lossy(body));
        }
    }

    #[test]
    fn answers_of_anything_else() {
        for body in [
            &b""[..],
            b"<html></html>",
            b"{}",
            br#"{"build":""}"#,
            br#"{"build":42}"#,
            br#"{"version":"1.0"}"#,
            br#"["build"]"#,
        ] {
            assert!(!is_version(body), "{}", String::from_utf8_lossy(body));
        }
    }
}
