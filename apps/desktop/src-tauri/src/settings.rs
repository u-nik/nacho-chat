//! What the app remembers between starts: the installations the person has added, the one used last first, the
//! zoom, whether it receives pre-release versions, and two notes about its own updates. A JSON file in the app's config
//! directory; a file that cannot be read counts as empty.

use std::fs;
use std::io;
use std::path::Path;

use serde::{Deserialize, Serialize};
use url::Url;

use crate::address;

/// The zoom levels of the View menu, as browsers offer them.
const ZOOM_LEVELS: [f64; 11] = [0.5, 0.67, 0.75, 0.8, 0.9, 1.0, 1.1, 1.25, 1.5, 1.75, 2.0];

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Installation {
    /// `https://host[:port]`, without a slash at the end.
    pub origin: String,
    /// The file host, as the installation's content security policy named it when it was added or last opened.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file_origin: Option<String>,
    /// The person lets the installation use the microphone and the camera (src/media.rs). Only a yes is remembered, and
    /// it goes with the installation.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub media: bool,
}

impl Installation {
    pub fn new(origin: &Url, file_origin: Option<&Url>) -> Self {
        Self { origin: text(origin), file_origin: file_origin.map(text), media: false }
    }

    pub fn origin(&self) -> Option<Url> {
        address::origin_of(&self.origin).ok()
    }

    pub fn file_origin(&self) -> Option<Url> {
        self.file_origin.as_deref().and_then(|origin| address::origin_of(origin).ok())
    }

    /// The host, as the first-run screen and the tray name the installation.
    pub fn host(&self) -> &str {
        self.origin.strip_prefix("https://").unwrap_or(&self.origin)
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Settings {
    /// The installation used last comes first.
    #[serde(default)]
    pub installations: Vec<Installation>,
    #[serde(default = "default_zoom")]
    pub zoom: f64,
    /// The version the app last named as available without installing it itself: it says so once per version
    /// (src/update.rs).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub told_of_update: Option<String>,
    /// The version an update is about to install (src/update.rs). The start that follows takes the note and knows
    /// from it whether the installation happened (src/shell.rs, setup).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub restarts_into: Option<String>,
    /// The person receives pre-release versions (src/update.rs). Left out while it is off.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub prereleases: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            installations: Vec::new(),
            zoom: default_zoom(),
            told_of_update: None,
            restarts_into: None,
            prereleases: false,
        }
    }
}

fn default_zoom() -> f64 {
    1.0
}

impl Settings {
    pub fn load(path: &Path) -> Self {
        let Ok(raw) = fs::read(path) else {
            return Self::default();
        };
        let mut settings: Self = serde_json::from_slice(&raw).unwrap_or_default();
        settings.installations.retain(|installation| installation.origin().is_some());
        let mut seen = Vec::new();
        settings.installations.retain(|installation| {
            let new = !seen.contains(&installation.origin);
            seen.push(installation.origin.clone());
            new
        });
        if !ZOOM_LEVELS.contains(&settings.zoom) {
            settings.zoom = default_zoom();
        }
        settings
    }

    /// Writes the file whole or not at all.
    pub fn save(&self, path: &Path) -> io::Result<()> {
        if let Some(dir) = path.parent() {
            fs::create_dir_all(dir)?;
        }
        let partial = path.with_extension("json.partial");
        fs::write(&partial, serde_json::to_vec_pretty(self)?)?;
        fs::rename(&partial, path)
    }

    /// The installation the app opens.
    pub fn current(&self) -> Option<&Installation> {
        self.installations.first()
    }

    pub fn find(&self, origin: &Url) -> Option<&Installation> {
        let origin = text(origin);
        self.installations.iter().find(|installation| installation.origin == origin)
    }

    /// Adds the installation, or moves it to the front with what is known now. One added a second time keeps the
    /// person's yes to microphone and camera.
    pub fn remember(&mut self, mut installation: Installation) {
        installation.media |= self.installations.iter().any(|known| known.origin == installation.origin && known.media);
        self.installations.retain(|known| known.origin != installation.origin);
        self.installations.insert(0, installation);
    }

    /// Notes the file host of a known installation; true if it changed.
    pub fn set_file_origin(&mut self, origin: &Url, file_origin: &Url) -> bool {
        let origin = text(origin);
        let file_origin = Some(text(file_origin));
        match self.installations.iter_mut().find(|installation| installation.origin == origin) {
            Some(installation) if installation.file_origin != file_origin => {
                installation.file_origin = file_origin;
                true
            }
            _ => false,
        }
    }

    /// Whether the person lets the installation use the microphone and the camera (src/media.rs).
    pub fn allows_media(&self, origin: &Url) -> bool {
        self.find(origin).is_some_and(|installation| installation.media)
    }

    pub fn allow_media(&mut self, origin: &Url) {
        let origin = text(origin);
        if let Some(installation) = self.installations.iter_mut().find(|installation| installation.origin == origin) {
            installation.media = true;
        }
    }

    /// Another installation on the same host, under another port. The web views keep cookies by host, not by port: the
    /// two would overwrite each other's sign-in (src/signin.rs, session_cookie).
    pub fn other_on_host(&self, origin: &Url) -> Option<&Installation> {
        let text = text(origin);
        self.installations.iter().find(|installation| {
            installation.origin != text
                && installation.origin().is_some_and(|known| known.host_str() == origin.host_str())
        })
    }

    pub fn forget(&mut self, origin: &Url) {
        let origin = text(origin);
        self.installations.retain(|installation| installation.origin != origin);
    }

    /// The next zoom level in the direction (positive: larger), or 100 % for 0.
    pub fn step_zoom(&mut self, direction: i8) -> f64 {
        let index = ZOOM_LEVELS.iter().position(|level| *level == self.zoom).unwrap_or(5);
        self.zoom = match direction.signum() {
            1 => ZOOM_LEVELS[(index + 1).min(ZOOM_LEVELS.len() - 1)],
            -1 => ZOOM_LEVELS[index.saturating_sub(1)],
            _ => default_zoom(),
        };
        self.zoom
    }
}

fn text(origin: &Url) -> String {
    origin.as_str().trim_end_matches('/').to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn origin(text: &str) -> Url {
        address::origin_of(text).unwrap()
    }

    fn scratch(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("nacho-desktop-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        dir.join("settings.json")
    }

    #[test]
    fn one_installation_per_host() {
        let mut settings = Settings::default();
        settings.remember(Installation::new(&origin("chat.example.com"), None));
        assert_eq!(settings.other_on_host(&origin("chat.example.com")), None);
        assert_eq!(settings.other_on_host(&origin("other.example.com")), None);
        assert_eq!(
            settings.other_on_host(&origin("chat.example.com:8443")).map(Installation::host),
            Some("chat.example.com")
        );
    }

    #[test]
    fn the_last_used_installation_comes_first() {
        let mut settings = Settings::default();
        assert_eq!(settings.current(), None);
        settings.remember(Installation::new(&origin("a.example.com"), None));
        settings.remember(Installation::new(&origin("b.example.com:8443"), Some(&origin("files.example.com"))));
        assert_eq!(settings.current().unwrap().origin, "https://b.example.com:8443");
        assert_eq!(settings.current().unwrap().host(), "b.example.com:8443");
        assert_eq!(settings.current().unwrap().file_origin(), Some(origin("files.example.com")));
        settings.remember(Installation::new(&origin("a.example.com"), None));
        let order: Vec<_> = settings.installations.iter().map(Installation::host).collect();
        assert_eq!(order, ["a.example.com", "b.example.com:8443"]);
        assert!(settings.find(&origin("b.example.com:8443")).is_some());
        assert!(settings.set_file_origin(&origin("a.example.com"), &origin("files.example.com")));
        assert!(!settings.set_file_origin(&origin("a.example.com"), &origin("files.example.com")));
        assert!(!settings.set_file_origin(&origin("c.example.com"), &origin("files.example.com")));
        assert_eq!(settings.current().unwrap().file_origin(), Some(origin("files.example.com")));
        settings.forget(&origin("a.example.com"));
        assert_eq!(settings.current().unwrap().host(), "b.example.com:8443");
        assert!(settings.find(&origin("a.example.com")).is_none());
    }

    #[test]
    fn what_is_saved_comes_back() {
        let path = scratch("roundtrip");
        let mut settings = Settings::default();
        settings.remember(Installation::new(&origin("a.example.com"), Some(&origin("files.example.com"))));
        settings.step_zoom(1);
        settings.save(&path).unwrap();
        assert_eq!(Settings::load(&path), settings);
        let _ = fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn a_file_that_cannot_be_read_counts_as_empty() {
        let path = scratch("broken");
        assert_eq!(Settings::load(&path), Settings::default());
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, b"{not json").unwrap();
        assert_eq!(Settings::load(&path), Settings::default());
        fs::write(
            &path,
            br#"{"installations":[{"origin":"http://plain.example.com"},{"origin":"https://a.example.com"},
                {"origin":"https://a.example.com"},{"origin":"javascript:alert(1)"}],"zoom":7}"#,
        )
        .unwrap();
        let settings = Settings::load(&path);
        assert_eq!(settings.installations, [Installation::new(&origin("a.example.com"), None)]);
        assert_eq!(settings.zoom, 1.0);
        let _ = fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn the_notes_about_updates_are_kept_and_left_out_when_empty() {
        let path = scratch("update");
        let settings = Settings {
            restarts_into: Some("1.5.0".to_owned()),
            told_of_update: Some("1.4.0".to_owned()),
            ..Settings::default()
        };
        settings.save(&path).unwrap();
        assert_eq!(Settings::load(&path), settings);
        // Without the notes, the file is the one of an app from before the updates.
        Settings::default().save(&path).unwrap();
        let file = fs::read_to_string(&path).unwrap();
        assert!(!file.contains("restarts_into") && !file.contains("told_of_update"), "{file}");
        // Settings from before the app updated itself.
        fs::write(&path, br#"{"installations":[],"zoom":1.0}"#).unwrap();
        assert_eq!(Settings::load(&path), Settings::default());
        let _ = fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn the_choice_of_pre_releases_is_kept_and_left_out_while_it_is_off() {
        let path = scratch("prereleases");
        let settings = Settings { prereleases: true, ..Settings::default() };
        settings.save(&path).unwrap();
        assert_eq!(Settings::load(&path), settings);
        // Off, the file is the one of an app from before the switch, and such a file reads as off.
        Settings::default().save(&path).unwrap();
        let file = fs::read_to_string(&path).unwrap();
        assert!(!file.contains("prereleases"), "{file}");
        assert!(!Settings::load(&path).prereleases);
        let _ = fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn a_yes_to_microphone_and_camera_lasts_until_the_installation_is_removed() {
        let path = scratch("media");
        let (chat, other) = (origin("chat.example.com"), origin("other.example.com"));
        let mut settings = Settings::default();
        settings.remember(Installation::new(&chat, None));
        settings.remember(Installation::new(&other, None));
        assert!(!settings.allows_media(&chat));
        // Without a yes, the file is the one of an app from before the question, and such a file reads as no.
        settings.save(&path).unwrap();
        let file = fs::read_to_string(&path).unwrap();
        assert!(!file.contains("media"), "{file}");

        settings.allow_media(&chat);
        settings.save(&path).unwrap();
        let mut settings = Settings::load(&path);
        assert!(settings.allows_media(&chat));
        // For this installation only.
        assert!(!settings.allows_media(&other));
        assert!(!settings.allows_media(&origin("chat.example.com:8443")));
        // Added a second time, with the file host it names now.
        settings.remember(Installation::new(&chat, Some(&origin("files.example.com"))));
        assert!(settings.allows_media(&chat));
        assert_eq!(settings.current().unwrap().file_origin(), Some(origin("files.example.com")));

        settings.forget(&chat);
        settings.remember(Installation::new(&chat, None));
        assert!(!settings.allows_media(&chat));
        // One the app does not know gets nothing.
        settings.allow_media(&origin("unknown.example.com"));
        assert!(!settings.allows_media(&origin("unknown.example.com")));
        let _ = fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn zoom_moves_in_steps_and_stops_at_the_ends() {
        let mut settings = Settings::default();
        assert_eq!(settings.step_zoom(1), 1.1);
        assert_eq!(settings.step_zoom(1), 1.25);
        assert_eq!(settings.step_zoom(0), 1.0);
        for _ in 0..20 {
            settings.step_zoom(-1);
        }
        assert_eq!(settings.zoom, 0.5);
        for _ in 0..20 {
            settings.step_zoom(1);
        }
        assert_eq!(settings.zoom, 2.0);
    }
}
