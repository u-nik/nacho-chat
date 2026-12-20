//! The sign-in through the system browser (docs/specification.md 5.3). The app sends the browser to the installation's
//! `/auth/app` with the SHA-256 of a secret (challenge) and a random state. The browser signs in, if it is not yet, and
//! asks the person whether the app may sign in as them; on their click it opens the app with a code
//! (`nacho://<host>/auth/app/session?code=…&state=…`). The app takes only the code of the sign-in it started, redeems it
//! together with the secret (verifier) itself and puts the session it gets into its web view: whoever catches the link
//! on its way into the app cannot use the code, and no browser is signed in by a link.

use std::time::{Duration, Instant};

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use sha2::{Digest, Sha256};
use tauri::webview::Cookie;
use url::Url;

use crate::links;

/// How long the app waits for the browser: as long as the server keeps a sign-in open (an hour, enough for a
/// registration with its e-mail in between).
pub const PENDING_LIFETIME: Duration = Duration::from_secs(60 * 60);

/// The paths of the installation that start a sign-in in a web view: the app takes them to the system browser.
pub const LOGIN_PATH: &str = "/auth/login";
pub const REGISTER_PATH: &str = "/auth/register";
/// Where the browser signs in for the app, and where the app redeems the code.
pub const APP_PATH: &str = "/auth/app";
pub const APP_SESSION_PATH: &str = "/auth/app/session";

/// The server's limit for a return address (apps/server/internal/auth, maxReturnToBytes).
const MAX_RETURN_TO: usize = 2000;

/// A sign-in the app has started and waits for.
#[derive(Debug, Clone)]
pub struct PendingSignIn {
    pub origin: Url,
    pub register: bool,
    pub return_to: String,
    /// The app could not redeem a code of this sign-in: it keeps waiting, for the person to confirm once more.
    pub failed: bool,
    state: String,
    verifier: String,
    started: Instant,
}

impl PendingSignIn {
    /// Starts a sign-in at the installation. `return_to` is where the page wanted to go: only a path of the
    /// installation is kept, and the server checks it once more.
    pub fn new(origin: Url, register: bool, return_to: &str) -> Result<Self, getrandom::Error> {
        Ok(Self::with(origin, register, return_to, random_text(24)?, random_text(32)?, Instant::now()))
    }

    fn with(origin: Url, register: bool, return_to: &str, state: String, verifier: String, started: Instant) -> Self {
        let return_to = if is_return_address(&origin, return_to) { return_to.to_owned() } else { "/".to_owned() };
        Self { origin, register, return_to, failed: false, state, verifier, started }
    }

    /// Where the system browser signs in for the app. The return address goes along: a registration from an
    /// invitation fills in its e-mail address from it (5.3).
    pub fn browser_url(&self) -> Url {
        let mut url = self.origin.join(APP_PATH).expect("a path joins any origin");
        {
            let mut query = url.query_pairs_mut();
            query.append_pair("challenge", &challenge(&self.verifier));
            query.append_pair("state", &self.state);
            if self.register {
                query.append_pair("register", "1");
            }
            if self.return_to != "/" {
                query.append_pair("returnTo", &self.return_to);
            }
        }
        url
    }

    /// Whether the sign-in still waits.
    pub fn open(&self, now: Instant) -> bool {
        now.saturating_duration_since(self.started) < PENDING_LIFETIME
    }

    /// The redemption of the code, if the link belongs to this sign-in: the same installation, the same state, in time.
    pub fn accept(&self, origin: &Url, code: &str, state: &str, now: Instant) -> Option<Exchange> {
        if !self.open(now) || origin.origin() != self.origin.origin() || !constant_time_eq(state, &self.state) {
            return None;
        }
        let form = url::form_urlencoded::Serializer::new(String::new())
            .append_pair("code", code)
            .append_pair("verifier", &self.verifier)
            .finish();
        Some(Exchange {
            url: self.origin.join(APP_SESSION_PATH).expect("a path joins any origin"),
            form,
            page: self
                .origin
                .join(&self.return_to)
                .ok()
                .filter(|page| page.origin() == self.origin.origin())
                .unwrap_or_else(|| self.origin.clone()),
            state: self.state.clone(),
        })
    }

    /// Whether the redemption belongs to this sign-in: the person may have started another one in the meantime.
    pub fn is(&self, exchange: &Exchange) -> bool {
        constant_time_eq(&self.state, &exchange.state)
    }

    /// A sign-in started at `started`, and the redemption of its link, for the tests of src/shell.rs.
    #[cfg(test)]
    pub fn started_at(origin: Url, register: bool, return_to: &str, started: Instant) -> (Self, Exchange) {
        let sign_in =
            Self::with(origin, register, return_to, random_text(24).unwrap(), random_text(32).unwrap(), started);
        let exchange = sign_in.accept(&sign_in.origin, "code", &sign_in.state, started).unwrap();
        (sign_in, exchange)
    }
}

/// Whether the page's return address leads to a page of this installation: a path, nothing that the URL parser turns
/// into another host (`//`, `\\`, or a tab or line break, which it drops: `/\t/evil.example` is `//evil.example`) and no
/// route of the server.
fn is_return_address(origin: &Url, return_to: &str) -> bool {
    if return_to.len() > MAX_RETURN_TO
        || !return_to.starts_with('/')
        || return_to.starts_with("//")
        || return_to.contains('\\')
        || return_to.chars().any(char::is_control)
    {
        return false;
    }
    origin.join(return_to).is_ok_and(|page| page.origin() == origin.origin() && links::is_page(&page))
}

/// What the app sends to redeem a code, and where the window goes with the session.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Exchange {
    /// `POST` with the form, from the app itself: the verifier goes into no web view and no browser.
    pub url: Url,
    pub form: String,
    pub page: Url,
    state: String,
}

/// The session cookie for the app's web view, from the answer of the exchange. The installation names it and its
/// attributes; the app gives it the installation's host, without which the web views do not store it, so that no answer
/// sets a cookie for another host.
pub fn session_cookie(set_cookie: &str, origin: &Url) -> Option<Cookie<'static>> {
    let mut cookie = Cookie::parse(set_cookie.to_owned()).ok()?;
    if cookie.name().is_empty() {
        return None;
    }
    cookie.set_domain(cookie_host(origin)?);
    if cookie.path().is_none() {
        cookie.set_path("/");
    }
    Some(cookie)
}

/// The host of an installation as the web view's cookie store names it: WebKit, on macOS and Linux, names an IPv6
/// address without its brackets; WebView2 with them.
pub fn cookie_host(origin: &Url) -> Option<String> {
    let host = origin.host()?;
    #[cfg(not(windows))]
    if let url::Host::Ipv6(address) = host {
        return Some(address.to_string());
    }
    Some(host.to_string())
}

/// The challenge of a verifier: its SHA-256 as unpadded base64url (RFC 7636, S256).
fn challenge(verifier: &str) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()))
}

fn random_text(bytes: usize) -> Result<String, getrandom::Error> {
    let mut raw = vec![0u8; bytes];
    getrandom::fill(&mut raw)?;
    Ok(URL_SAFE_NO_PAD.encode(raw))
}

fn constant_time_eq(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0u8, |diff, (x, y)| diff | (x ^ y)) == 0
}

#[cfg(test)]
mod tests {
    use super::*;

    fn origin() -> Url {
        Url::parse("https://chat.example.com").unwrap()
    }

    fn pending(started: Instant) -> PendingSignIn {
        PendingSignIn::with(
            origin(),
            false,
            "/s/acme",
            "c3RhdGUtb2YtdGhlLWFwcC0xMjM".into(),
            "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk".into(),
            started,
        )
    }

    #[test]
    fn the_challenge_is_the_s256_of_the_verifier() {
        // The example of RFC 7636, appendix B.
        assert_eq!(
            challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"),
            "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
        );
    }

    #[test]
    fn the_browser_signs_in_with_challenge_and_state() {
        let url = pending(Instant::now()).browser_url();
        assert_eq!(
            url.as_str(),
            "https://chat.example.com/auth/app?challenge=E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM&state=c3RhdGUtb2YtdGhlLWFwcC0xMjM&returnTo=%2Fs%2Facme"
        );
        let mut register = pending(Instant::now());
        register.register = true;
        register.return_to = "/".into();
        assert!(register.browser_url().as_str().ends_with("&register=1"));
    }

    #[test]
    fn the_verifier_goes_only_to_the_exchange() {
        let sign_in = pending(Instant::now());
        assert!(!sign_in.browser_url().as_str().contains("dBjftJeZ4CVP"));
        let exchange = sign_in.accept(&origin(), "the-code", "c3RhdGUtb2YtdGhlLWFwcC0xMjM", Instant::now()).unwrap();
        assert_eq!(exchange.url.as_str(), "https://chat.example.com/auth/app/session");
        assert_eq!(exchange.form, "code=the-code&verifier=dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk");
        assert_eq!(exchange.page.as_str(), "https://chat.example.com/s/acme");
        assert!(sign_in.is(&exchange));
        let other = PendingSignIn::new(origin(), false, "/").unwrap();
        assert!(!other.is(&exchange));
    }

    #[test]
    fn the_session_cookie_belongs_to_the_installation() {
        let cookie = session_cookie(
            "__Host-nacho-session=abc; Path=/; Max-Age=2592000; HttpOnly; Secure; SameSite=Lax",
            &Url::parse("https://chat.example.com:8443/s/acme").unwrap(),
        )
        .unwrap();
        assert_eq!(cookie.name(), "__Host-nacho-session");
        assert_eq!(cookie.value(), "abc");
        assert_eq!(cookie.domain(), Some("chat.example.com"));
        assert_eq!(cookie.path(), Some("/"));
        assert_eq!(cookie.http_only(), Some(true));
        assert_eq!(cookie.secure(), Some(true));
        assert!(cookie.max_age().is_some());
        // Whatever host the answer names, the cookie stays with the installation.
        let other = session_cookie("s=1; Domain=evil.example", &origin()).unwrap();
        assert_eq!(other.domain(), Some("chat.example.com"));
        assert_eq!(other.path(), Some("/"));
        assert!(session_cookie("", &origin()).is_none());
        assert!(session_cookie("=value", &origin()).is_none());
    }

    #[test]
    fn the_cookie_store_names_the_host() {
        let host = |text: &str| cookie_host(&Url::parse(text).unwrap()).unwrap();
        assert_eq!(host("https://chat.example.com:8443"), "chat.example.com");
        assert_eq!(host("https://192.168.1.5"), "192.168.1.5");
        assert_eq!(host("https://[::1]:8443"), if cfg!(windows) { "[::1]" } else { "::1" });
    }

    #[test]
    fn only_the_link_of_this_sign_in_counts() {
        let now = Instant::now();
        let sign_in = pending(now);
        let state = "c3RhdGUtb2YtdGhlLWFwcC0xMjM";
        assert!(sign_in.accept(&origin(), "code", "c3RhdGUtb2YtdGhlLWFwcC0xMjQ", now).is_none());
        assert!(sign_in.accept(&origin(), "code", "", now).is_none());
        let other = Url::parse("https://other.example.com").unwrap();
        assert!(sign_in.accept(&other, "code", state, now).is_none());
        let port = Url::parse("https://chat.example.com:8443").unwrap();
        assert!(sign_in.accept(&port, "code", state, now).is_none());
        assert!(sign_in.accept(&origin(), "code", state, now + PENDING_LIFETIME).is_none());
        assert!(sign_in.accept(&origin(), "code", state, now + PENDING_LIFETIME - Duration::from_secs(1)).is_some());
    }

    #[test]
    fn only_a_path_of_the_installation_is_kept_as_return_address() {
        let made = |return_to: &str| {
            PendingSignIn::with(origin(), false, return_to, "s".into(), "v".into(), Instant::now()).return_to
        };
        assert_eq!(made("/s/acme/c/1?x=2"), "/s/acme/c/1?x=2");
        assert_eq!(made("https://evil.example/"), "/");
        assert_eq!(made("//evil.example/"), "/");
        assert_eq!(made("/\\evil.example/"), "/");
        // The URL parser drops tabs and line breaks: these would be //evil.example.
        assert_eq!(made("/\t/evil.example/"), "/");
        assert_eq!(made("/\n/evil.example/"), "/");
        assert_eq!(made("/\r/evil.example/"), "/");
        assert_eq!(made("/s/acme\u{7f}"), "/");
        // A route of the server is no page for the window.
        assert_eq!(made("/api/v1/account"), "/");
        assert_eq!(made("/%61uth/logout"), "/");
        assert_eq!(made(""), "/");
        assert_eq!(made(&format!("/{}", "a".repeat(MAX_RETURN_TO))), "/");
    }

    #[test]
    fn every_sign_in_has_its_own_secrets() {
        let first = PendingSignIn::new(origin(), false, "/").unwrap();
        let second = PendingSignIn::new(origin(), false, "/").unwrap();
        assert_ne!(first.state, second.state);
        assert_ne!(first.verifier, second.verifier);
        // RFC 7636: a verifier has 43 to 128 characters; the server wants at least 22 for the state.
        assert_eq!(first.verifier.len(), 43);
        assert_eq!(first.state.len(), 32);
    }
}
