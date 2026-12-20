//! The address of an installation as the person types it on the first-run screen, and its origin.

use url::Url;

/// Why an address is no installation's.
#[derive(Debug, PartialEq, Eq)]
pub enum AddressError {
    /// Nothing that reads as a web address.
    Invalid,
    /// Not HTTPS: the session cookie of an installation only travels over HTTPS (`__Host-`).
    NotHttps,
}

/// The origin of the installation behind what the person typed: `chat.example.com`, `https://chat.example.com/s/acme`
/// and `https://chat.example.com/` all lead to `https://chat.example.com`. Only HTTPS, without user or password.
pub fn origin_of(input: &str) -> Result<Url, AddressError> {
    let trimmed = input.trim();
    if trimmed.is_empty() || trimmed.chars().any(char::is_whitespace) {
        return Err(AddressError::Invalid);
    }
    let candidate = if trimmed.contains("://") { trimmed.to_owned() } else { format!("https://{trimmed}") };
    // A user in the address, even an empty one, is what phishing links use to hide the real host.
    let authority = candidate.split_once("://").map_or("", |(_, rest)| rest);
    if authority.split(['/', '?', '#']).next().is_some_and(|authority| authority.contains('@')) {
        return Err(AddressError::Invalid);
    }
    let url = Url::parse(&candidate).map_err(|_| AddressError::Invalid)?;
    if url.scheme() != "https" {
        return Err(if url.scheme() == "http" { AddressError::NotHttps } else { AddressError::Invalid });
    }
    if !url.username().is_empty() || url.password().is_some() || url.host_str().is_none_or(str::is_empty) {
        return Err(AddressError::Invalid);
    }
    origin(&url).ok_or(AddressError::Invalid)
}

/// The origin of an address as a URL without path (`https://host[:port]`), or None for an address without one.
pub fn origin(url: &Url) -> Option<Url> {
    match url.origin() {
        url::Origin::Tuple(scheme, host, port) => {
            let default = if scheme == "https" { 443 } else { 80 };
            let text = if port == default { format!("{scheme}://{host}") } else { format!("{scheme}://{host}:{port}") };
            Url::parse(&text).ok()
        }
        url::Origin::Opaque(_) => None,
    }
}

/// Whether an address belongs to the origin.
pub fn same_origin(origin: &Url, url: &Url) -> bool {
    origin.origin() == url.origin()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_host_alone_becomes_an_https_origin() {
        assert_eq!(origin_of("chat.example.com").unwrap().as_str(), "https://chat.example.com/");
        assert_eq!(origin_of("  chat.example.com  ").unwrap().as_str(), "https://chat.example.com/");
        assert_eq!(origin_of("app.nacho.localhost:8443").unwrap().as_str(), "https://app.nacho.localhost:8443/");
    }

    #[test]
    fn a_whole_address_leads_to_its_origin() {
        assert_eq!(
            origin_of("https://chat.example.com/s/acme/c/123?x=1#y").unwrap().as_str(),
            "https://chat.example.com/"
        );
        assert_eq!(origin_of("https://Chat.Example.com:443").unwrap().as_str(), "https://chat.example.com/");
    }

    #[test]
    fn only_https_counts() {
        assert_eq!(origin_of("http://chat.example.com"), Err(AddressError::NotHttps));
        assert_eq!(origin_of("ftp://chat.example.com"), Err(AddressError::Invalid));
        assert_eq!(origin_of("file:///etc/passwd"), Err(AddressError::Invalid));
        assert_eq!(origin_of("nacho://chat.example.com"), Err(AddressError::Invalid));
    }

    #[test]
    fn nothing_that_reads_as_an_address() {
        for input in ["", "   ", "chat example", "https://", "https://user:secret@chat.example.com", "https://@x"] {
            assert_eq!(origin_of(input), Err(AddressError::Invalid), "{input}");
        }
    }

    #[test]
    fn same_origin_compares_scheme_host_and_port() {
        let installation = origin_of("chat.example.com").unwrap();
        assert!(same_origin(&installation, &Url::parse("https://chat.example.com/s/acme").unwrap()));
        assert!(same_origin(&installation, &Url::parse("https://chat.example.com:443/").unwrap()));
        assert!(!same_origin(&installation, &Url::parse("https://chat.example.com:8443/").unwrap()));
        assert!(!same_origin(&installation, &Url::parse("http://chat.example.com/").unwrap()));
        assert!(!same_origin(&installation, &Url::parse("https://files.example.com/").unwrap()));
        assert!(!same_origin(&installation, &Url::parse("https://chat.example.com.evil.example/").unwrap()));
    }
}
