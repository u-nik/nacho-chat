//! What the window of an installation may load (docs/specification.md 5.12): the installation itself and its file host.
//! A sign-in goes to the system browser (5.3), a `nacho://` link to the app, everything else to the system browser.

use url::Url;

use crate::address::{self, same_origin};
use crate::links;
use crate::signin::{LOGIN_PATH, REGISTER_PATH};

#[derive(Debug, PartialEq, Eq)]
pub enum Decision {
    /// The window loads it.
    Load,
    /// The page wants to sign in: the app starts the sign-in in the system browser.
    SignIn { register: bool, return_to: String },
    /// The system browser opens it.
    Browser,
    /// A `nacho://` link: the app follows it like one from the operating system.
    DeepLink,
    /// Nothing happens.
    Ignore,
}

#[derive(Debug, PartialEq, Eq)]
pub enum NewWindow {
    /// A page of the installation: the main window shows it.
    Main,
    /// A file, or an address of the API that leads to one: a window of its own shows it.
    Viewer,
    /// Whatever `Policy::decide` says, outside a window of the app.
    Elsewhere(Decision),
}

#[derive(Debug, Clone)]
pub struct Policy {
    origin: Url,
    file_origin: Option<Url>,
}

impl Policy {
    pub fn new(origin: Url, file_origin: Option<Url>) -> Self {
        Self { origin, file_origin }
    }

    /// For a navigation in a window of the installation, of the page or one of its frames.
    pub fn decide(&self, url: &Url) -> Decision {
        match url.scheme() {
            "https" if same_origin(&self.origin, url) => match links::plain_path(url).as_str() {
                path @ (LOGIN_PATH | REGISTER_PATH) => Decision::SignIn {
                    register: path == REGISTER_PATH,
                    return_to: query(url, "returnTo").unwrap_or_else(|| "/".to_owned()),
                },
                _ => Decision::Load,
            },
            "https" if self.is_file(url) => Decision::Load,
            "http" | "https" | "mailto" | "tel" => Decision::Browser,
            // A file the page itself made (lib/download.ts), and the empty pages of new windows and frames.
            "blob" if same_origin(&self.origin, url) => Decision::Load,
            "about" => Decision::Load,
            links::SCHEME => Decision::DeepLink,
            _ => Decision::Ignore,
        }
    }

    /// For a link that wants a new window (`target="_blank"`, `window.open`).
    pub fn new_window(&self, url: &Url) -> NewWindow {
        match self.decide(url) {
            Decision::Load if url.scheme() == "https" && same_origin(&self.origin, url) && links::is_page(url) => {
                NewWindow::Main
            }
            Decision::Load if url.scheme() == "https" => NewWindow::Viewer,
            Decision::Load => NewWindow::Elsewhere(Decision::Ignore),
            other => NewWindow::Elsewhere(other),
        }
    }

    /// Whether a window of the installation may save what it loads as a download: a file of the installation or of its
    /// file host, or one the page made itself (lib/download.ts). Nothing from elsewhere lands in the downloads.
    pub fn may_download(&self, url: &Url) -> bool {
        match url.scheme() {
            "https" => same_origin(&self.origin, url) || self.is_file(url),
            "blob" => same_origin(&self.origin, url),
            _ => false,
        }
    }

    fn is_file(&self, url: &Url) -> bool {
        self.file_origin.as_ref().is_some_and(|origin| same_origin(origin, url))
    }
}

fn query(url: &Url, name: &str) -> Option<String> {
    url.query_pairs().find(|(key, _)| key == name).map(|(_, value)| value.into_owned())
}

/// The file host of an installation, from the content security policy of its pages: the origin that `img-src` allows
/// besides the installation (apps/server/internal/web).
pub fn file_origin_from_csp(policy: &str) -> Option<Url> {
    let sources = policy.split(';').map(str::trim).find_map(|directive| {
        let mut parts = directive.split_ascii_whitespace();
        parts.next().filter(|name| name.eq_ignore_ascii_case("img-src")).map(|_| parts)
    })?;
    sources
        .filter_map(|source| Url::parse(source).ok())
        .filter(|url| url.scheme() == "https" && url.host_str().is_some())
        .find_map(|url| address::origin(&url))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn url(text: &str) -> Url {
        Url::parse(text).unwrap()
    }

    fn policy() -> Policy {
        Policy::new(url("https://chat.example.com"), Some(url("https://files.example.com")))
    }

    #[test]
    fn the_installation_and_its_files_load() {
        let policy = policy();
        for address in [
            "https://chat.example.com/",
            "https://chat.example.com/s/acme/c/1",
            "https://chat.example.com/auth/app/session?code=x&verifier=y",
            "https://chat.example.com/api/v1/spaces/1/files/2/content",
            "https://files.example.com/nacho-files/abc?X-Amz-Signature=1",
            "blob:https://chat.example.com/0b7c2f3e-3a3e-4d3c-9d76-6b1f1d3b9c11",
            "about:blank",
            "about:srcdoc",
        ] {
            assert_eq!(policy.decide(&url(address)), Decision::Load, "{address}");
        }
    }

    #[test]
    fn only_files_of_the_installation_are_downloaded() {
        let policy = policy();
        for address in [
            "https://chat.example.com/api/v1/spaces/1/export",
            "https://files.example.com/nacho-files/abc?X-Amz-Signature=1",
            "blob:https://chat.example.com/0b7c2f3e-3a3e-4d3c-9d76-6b1f1d3b9c11",
        ] {
            assert!(policy.may_download(&url(address)), "{address}");
        }
        for address in [
            "https://evil.example/file.exe",
            "https://chat.example.com:8443/file",
            "http://chat.example.com/file",
            "blob:https://evil.example/0b7c2f3e-3a3e-4d3c-9d76-6b1f1d3b9c11",
            "data:application/octet-stream;base64,AAAA",
            "file:///etc/passwd",
        ] {
            assert!(!policy.may_download(&url(address)), "{address}");
        }
        let without_files = Policy::new(url("https://chat.example.com"), None);
        assert!(!without_files.may_download(&url("https://files.example.com/nacho-files/abc")));
    }

    #[test]
    fn a_sign_in_goes_to_the_system_browser() {
        let policy = policy();
        assert_eq!(
            policy.decide(&url("https://chat.example.com/auth/login?returnTo=%2Fs%2Facme")),
            Decision::SignIn { register: false, return_to: "/s/acme".into() }
        );
        assert_eq!(
            policy.decide(&url("https://chat.example.com/auth/register")),
            Decision::SignIn { register: true, return_to: "/".into() }
        );
        // The server reads the path decoded.
        assert_eq!(
            policy.decide(&url("https://chat.example.com/%61uth/login")),
            Decision::SignIn { register: false, return_to: "/".into() }
        );
    }

    #[test]
    fn everything_else_goes_to_the_system_browser() {
        let policy = policy();
        for address in [
            "https://example.org/article",
            "https://keycloak.example.com/realms/nacho/account",
            "http://chat.example.com/",
            "https://chat.example.com:8443/",
            "https://chat.example.com.evil.example/",
            "http://files.example.com/x",
            "mailto:someone@example.com",
            "tel:+491701234567",
        ] {
            assert_eq!(policy.decide(&url(address)), Decision::Browser, "{address}");
        }
    }

    #[test]
    fn links_of_the_app_and_the_rest() {
        let policy = policy();
        assert_eq!(policy.decide(&url("nacho://chat.example.com/s/acme")), Decision::DeepLink);
        for address in [
            "javascript:alert(1)",
            "file:///etc/passwd",
            "data:text/html,<p>x</p>",
            "blob:https://evil.example/0b7c2f3e-3a3e-4d3c-9d76-6b1f1d3b9c11",
            "ftp://example.org/file",
        ] {
            assert_eq!(policy.decide(&url(address)), Decision::Ignore, "{address}");
        }
    }

    #[test]
    fn without_a_known_file_host_files_open_in_the_browser() {
        let policy = Policy::new(url("https://chat.example.com"), None);
        assert_eq!(policy.decide(&url("https://files.example.com/x")), Decision::Browser);
    }

    #[test]
    fn new_windows() {
        let policy = policy();
        assert_eq!(policy.new_window(&url("https://chat.example.com/s/acme/c/1")), NewWindow::Main);
        assert_eq!(
            policy.new_window(&url("https://chat.example.com/api/v1/spaces/1/files/2/content")),
            NewWindow::Viewer
        );
        assert_eq!(policy.new_window(&url("https://files.example.com/a.pdf")), NewWindow::Viewer);
        assert_eq!(policy.new_window(&url("https://example.org/")), NewWindow::Elsewhere(Decision::Browser));
        assert_eq!(
            policy.new_window(&url("https://chat.example.com/auth/login")),
            NewWindow::Elsewhere(Decision::SignIn { register: false, return_to: "/".into() })
        );
        assert_eq!(policy.new_window(&url("about:blank")), NewWindow::Elsewhere(Decision::Ignore));
        assert_eq!(
            policy.new_window(&url("nacho://chat.example.com/s/acme")),
            NewWindow::Elsewhere(Decision::DeepLink)
        );
    }

    #[test]
    fn the_file_host_comes_from_the_content_security_policy() {
        let csp = "default-src 'self'; script-src 'self' 'nonce-abc'; img-src 'self' data: blob: https://files.example.com; \
                   connect-src 'self' wss://chat.example.com https://files.example.com";
        assert_eq!(file_origin_from_csp(csp), Some(url("https://files.example.com")));
        assert_eq!(
            file_origin_from_csp("IMG-SRC 'self' https://s3.example.com:9000/bucket"),
            Some(url("https://s3.example.com:9000"))
        );
        assert_eq!(file_origin_from_csp("img-src 'self' data: blob:"), None);
        assert_eq!(file_origin_from_csp("img-src 'self' http://files.example.com"), None);
        assert_eq!(file_origin_from_csp("default-src 'self'"), None);
        assert_eq!(file_origin_from_csp(""), None);
    }
}
