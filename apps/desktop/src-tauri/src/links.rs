//! `nacho://` links (docs/specification.md 3.16). `nacho://<host[:port]>/<path>` stands for
//! `https://<host[:port]>/<path>` of every installation: the operating system hands it to the app, which shows the page
//! in the window of that installation. The browser hands over the code of a sign-in with such a link to the path
//! `/auth/app/session`.

use url::Url;

use crate::address;
use crate::signin::APP_SESSION_PATH;

pub const SCHEME: &str = "nacho";

/// The paths of an installation that are no page of the web client (apps/server/internal/urls, notPages): a link must
/// not lead the window there, where it would trigger a sign-out or show raw data.
const NOT_PAGES: [&str; 6] = ["/auth/", "/api/", "/ws/", "/hooks/", "/mcp/", "/.well-known/"];

#[derive(Debug, PartialEq, Eq)]
pub enum DeepLink {
    /// The browser hands over the code of a sign-in.
    SignIn { origin: Url, code: String, state: String },
    /// A page of an installation.
    Page { origin: Url, page: Url },
}

/// Reads a link the operating system handed to the app; None for anything else.
pub fn parse(link: &str) -> Option<DeepLink> {
    let url = Url::parse(link.trim()).ok()?;
    if url.scheme() != SCHEME || !url.username().is_empty() || url.password().is_some() {
        return None;
    }
    let host = url.host_str().filter(|host| !host.is_empty())?;
    let mut page = Url::parse(&match url.port() {
        Some(port) => format!("https://{host}:{port}"),
        None => format!("https://{host}"),
    })
    .ok()?;
    page.set_path(url.path());
    page.set_query(url.query());
    let origin = address::origin(&page)?;
    if page.path() == APP_SESSION_PATH {
        let pair = |name: &str| page.query_pairs().find(|(key, _)| key == name).map(|(_, value)| value.into_owned());
        // The length of the code is the server's business, which checks it when the app redeems it.
        let code = pair("code").filter(|code| is_token(code, 16, 256))?;
        let state = pair("state").filter(|state| is_token(state, 22, 128))?;
        return Some(DeepLink::SignIn { origin, code, state });
    }
    if !is_page(&page) {
        return None;
    }
    page.set_fragment(None);
    Some(DeepLink::Page { origin, page })
}

/// Whether an address of an installation is a page of the web client, not a route of the server.
pub fn is_page(url: &Url) -> bool {
    let path = format!("{}/", plain_path(url));
    !NOT_PAGES.iter().any(|prefix| path.starts_with(prefix))
}

/// The path of an address as the server reads it: escapes decoded and the path cleaned, so `/%61pi/` and `//api/` are
/// `/api/` there (apps/server/internal/urls, LocalPath; Go's ServeMux redirects to the cleaned path).
pub fn plain_path(url: &Url) -> String {
    let decoded = percent_encoding::percent_decode_str(url.path()).decode_utf8_lossy();
    let mut segments = Vec::new();
    for segment in decoded.split('/') {
        match segment {
            "" | "." => {}
            ".." => {
                segments.pop();
            }
            segment => segments.push(segment),
        }
    }
    format!("/{}", segments.join("/"))
}

/// URL-safe text of the given length, the form of the server's codes and of the app's states.
fn is_token(value: &str, min: usize, max: usize) -> bool {
    (min..=max).contains(&value.len()) && value.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

#[cfg(test)]
mod tests {
    use super::*;

    const CODE: &str = "Ab3_-defghijklmnopqrstuvwxyzABCDEFGHIJKLMNO";
    const STATE: &str = "c3RhdGUtb2YtdGhlLWFwcC0xMjM";

    fn url(text: &str) -> Url {
        Url::parse(text).unwrap()
    }

    #[test]
    fn a_link_leads_to_the_page_of_its_installation() {
        assert_eq!(
            parse("nacho://chat.example.com/s/acme/c/0193b7d2-1111-7000-8000-000000000001"),
            Some(DeepLink::Page {
                origin: url("https://chat.example.com"),
                page: url("https://chat.example.com/s/acme/c/0193b7d2-1111-7000-8000-000000000001"),
            })
        );
        assert_eq!(
            parse("nacho://app.nacho.localhost:8443/invitations/abc?x=1#top"),
            Some(DeepLink::Page {
                origin: url("https://app.nacho.localhost:8443"),
                page: url("https://app.nacho.localhost:8443/invitations/abc?x=1"),
            })
        );
        assert_eq!(
            parse("nacho://chat.example.com"),
            Some(DeepLink::Page { origin: url("https://chat.example.com"), page: url("https://chat.example.com/") })
        );
    }

    #[test]
    fn a_path_as_the_server_reads_it() {
        assert_eq!(plain_path(&url("https://chat.example.com//s/./acme/%61pi/")), "/s/acme/api");
        assert_eq!(plain_path(&url("https://chat.example.com")), "/");
        assert!(is_page(&url("https://chat.example.com/s/%61pi")));
    }

    #[test]
    fn the_browser_returns_from_the_sign_in() {
        assert_eq!(
            parse(&format!("nacho://chat.example.com/auth/app/session?code={CODE}&state={STATE}")),
            Some(DeepLink::SignIn { origin: url("https://chat.example.com"), code: CODE.into(), state: STATE.into() })
        );
        for broken in [
            format!("nacho://chat.example.com/auth/app/session?state={STATE}"),
            format!("nacho://chat.example.com/auth/app/session?code={CODE}"),
            format!("nacho://chat.example.com/auth/app/session?code={CODE}%2F&state={STATE}"),
            format!("nacho://chat.example.com/auth/app/session?code=short&state={STATE}"),
            format!("nacho://chat.example.com/auth/app/session?code={}&state={STATE}", "a".repeat(257)),
            format!("nacho://chat.example.com/auth/app/session?code={CODE}&state=short"),
            format!("nacho://chat.example.com/auth/app/session?code={}&state={STATE}", "a%20".repeat(15)),
        ] {
            assert_eq!(parse(&broken), None, "{broken}");
        }
    }

    #[test]
    fn no_link_leads_past_the_pages() {
        for link in [
            "nacho://chat.example.com/auth/logout",
            "nacho://chat.example.com/auth/app?challenge=x&state=y",
            "nacho://chat.example.com/api/v1/me",
            "nacho://chat.example.com/s/../api/v1/me",
            "nacho://chat.example.com/ws/",
            "nacho://chat.example.com/hooks/abc",
            "nacho://chat.example.com/mcp",
            "nacho://chat.example.com/.well-known/oauth-authorization-server",
            "nacho://chat.example.com/api",
            "nacho://chat.example.com/%61pi/v1/me",
            "nacho://chat.example.com/%61uth/logout",
            "nacho://chat.example.com//api/v1/me",
            "nacho://chat.example.com/./auth/logout",
            "nacho://chat.example.com/s/x%2F..%2F..%2Fapi/v1/me",
        ] {
            assert_eq!(parse(link), None, "{link}");
        }
    }

    #[test]
    fn only_nacho_links_count() {
        for link in [
            "https://chat.example.com/s/acme",
            "nacho:chat.example.com",
            "nacho:///s/acme",
            "nacho://user:secret@chat.example.com/",
            "nacho://user@chat.example.com/",
            "not a link",
        ] {
            assert_eq!(parse(link), None, "{link}");
        }
    }
}
