//! Microphone, camera and screen for the page of an installation, which records clips, makes calls and shares the screen
//! with them (docs/specification.md 3.16, 5.12).
//!
//! The app asks once per installation and remembers a yes with it (src/settings.rs) until the installation is removed;
//! after a no it asks again the next time. The page asks for that through the bridge before it opens a device
//! (`requestMedia` in src/bridge.js), because the web view asks the app at a moment when the app has to answer at once.
//! It gets the answer from what the app remembers: a page that skips the question is refused. macOS then asks for
//! itself, with the reasons in Info.plist, and takes the access back in its settings.
//!
//! For the screen the app asks nothing: the system's own choice of screen or window comes every time and shows what the
//! others will see. macOS opens it without asking the app, WebKitGTK asks the app first, and WebView2 reports a capture
//! only through an event that Tauri does not pass on.

use tauri::AppHandle;
use tauri::async_runtime::channel;
use tauri::webview::{PermissionKind, PermissionResponse};

use crate::dialog;
use crate::shell::{self, Media};
use crate::texts::texts;

/// The devices the app lets the page of an installation use on this system, in the words of the bridge
/// (apps/web/src/lib/desktop-protocol.ts, DesktopMedia). The page offers clips and calls by them. Only a system where
/// both were tried with a real microphone and camera is named (../README.md): macOS so far (docs/specification.md
/// section 9).
const DEVICES: &[&str] = if cfg!(target_os = "macos") { &["microphone", "camera"] } else { &[] };

/// The WebKit of macOS 15, as its bundle counts: the system (20), then the release of WebKit (619). The one before has
/// two faults: up to macOS 14.5 it refuses the screen to every app that answers for microphone and camera itself, as
/// this one does (https://bugs.webkit.org/show_bug.cgi?id=274896), and it cannot be told a size for the picture
/// (apps/web/src/lib/screen-capture.ts).
const FIRST_WEBKIT: u32 = 20_619;

/// What the app lets the page of an installation use on this system: the devices, and the screen where the page may
/// share it.
pub fn named() -> Vec<&'static str> {
    let mut named = DEVICES.to_vec();
    if shares_screen() {
        named.push("screen");
    }
    named
}

/// Whether the page may share the screen on this system: on macOS so far, from macOS 15 on. What has run there, and on
/// which version, says docs/specification.md section 9.
pub fn shares_screen() -> bool {
    cfg!(target_os = "macos") && tauri::webview_version().is_ok_and(|version| lets_choose_screen(&version))
}

/// Whether WebKit of this version ("20619.1.26.31.6") has the person choose a screen for a page in the app.
fn lets_choose_screen(webkit: &str) -> bool {
    webkit.split('.').next().and_then(|first| first.parse::<u32>().ok()).is_some_and(|first| first >= FIRST_WEBKIT)
}

/// The answer to a web view that wants to open a device or the screen: these three as `allowed` says (src/shell.rs,
/// may_open), and everything else as the web view does it without the app.
pub fn answer(kind: PermissionKind, allowed: bool) -> PermissionResponse {
    match kind {
        PermissionKind::Microphone | PermissionKind::Camera | PermissionKind::DisplayCapture => {
            if allowed {
                PermissionResponse::Allow
            } else {
                PermissionResponse::Deny
            }
        }
        _ => PermissionResponse::Default,
    }
}

/// Whether the page in the window `label` may use microphone and camera, which only the main window's may: at once after
/// an earlier yes, or else once the person has answered. Several requests of the page share one question.
pub async fn request(app: &AppHandle, label: &str) -> bool {
    if DEVICES.is_empty() {
        return false;
    }
    let (answered, mut answer) = channel(1);
    match shell::request_media(app, label, answered) {
        Media::Allowed => return true,
        Media::Refused => return false,
        Media::Asking => {}
        Media::Ask { label, host } => ask(app, label, &host),
    }
    // Nobody answers any more once the window is gone.
    answer.recv().await.unwrap_or(false)
}

fn ask(app: &AppHandle, label: String, host: &str) {
    let t = &texts().media;
    let answering = app.clone();
    dialog::choose(app, t.question.with(host), t.question_text.clone(), &t.allow, &t.do_not_allow, move |yes| {
        shell::answer_media(&answering, &label, yes)
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn microphone_camera_and_screen_follow_the_answer_and_nothing_else_does() {
        for kind in [PermissionKind::Microphone, PermissionKind::Camera, PermissionKind::DisplayCapture] {
            assert_eq!(answer(kind, true), PermissionResponse::Allow, "{kind:?}");
            assert_eq!(answer(kind, false), PermissionResponse::Deny, "{kind:?}");
        }
        for kind in [
            PermissionKind::Geolocation,
            PermissionKind::Notifications,
            PermissionKind::ClipboardRead,
            PermissionKind::Other,
        ] {
            for allowed in [true, false] {
                assert_eq!(answer(kind, allowed), PermissionResponse::Default, "{kind:?}");
            }
        }
    }

    #[test]
    fn the_app_names_devices_and_screen_only_where_they_were_tried() {
        let named = named();
        if cfg!(target_os = "macos") {
            assert_eq!(named[..2], ["microphone", "camera"]);
            assert_eq!(named[2..], if shares_screen() { vec!["screen"] } else { vec![] });
        } else {
            assert!(named.is_empty(), "{named:?}");
        }
    }

    #[test]
    fn the_screen_takes_the_webkit_of_macos_15() {
        // macOS 15.0, 15.4, 26.0 and 27.3.
        for version in ["20619.1.26.31.6", "20621.1.15.11.10", "21622.1.22.11.14", "22626.1.17.11.7"] {
            assert!(lets_choose_screen(version), "{version}");
        }
        // macOS 14.5 and 14.6, macOS 13, and what is no version of WebKit.
        for version in ["19618.2.12.11.6", "19618.3.11.11.5", "18618.3.11.11.5", "", "619", "WebKit", "20619-1"] {
            assert!(!lets_choose_screen(version), "{version}");
        }
    }

    /// The values of a property list with strings and booleans only, which the two files of the app are.
    fn values(plist: &str) -> Vec<(String, String)> {
        let dict = plist.split_once("<dict>").unwrap().1.split_once("</dict>").unwrap().0;
        dict.split("<key>")
            .skip(1)
            .map(|entry| {
                let (key, value) = entry.split_once("</key>").unwrap();
                let value = value.trim();
                let text = value.strip_prefix("<string>").and_then(|value| value.strip_suffix("</string>"));
                (key.to_owned(), text.unwrap_or(value).to_owned())
            })
            .collect()
    }

    fn config() -> serde_json::Value {
        serde_json::from_str(include_str!("../tauri.conf.json")).unwrap()
    }

    /// macOS ends an app that opens a device without a reason of its own. The bundler and a build from the sources take
    /// Info.plist by its name.
    #[test]
    fn macos_gets_a_reason_for_both_devices_in_both_languages() {
        const REASONS: [&str; 2] = ["NSMicrophoneUsageDescription", "NSCameraUsageDescription"];
        let plist = values(include_str!("../Info.plist"));
        let keys: Vec<&str> = plist.iter().map(|(key, _)| key.as_str()).collect();
        assert_eq!(keys, REASONS);

        let strings = |file: &str| -> Vec<(String, String)> {
            file.lines()
                .filter(|line| line.starts_with('"'))
                .map(|line| {
                    let parts: Vec<&str> = line.split('"').collect();
                    assert_eq!((parts.len(), parts[2], parts[4]), (5, " = ", ";"), "{line}");
                    (parts[1].to_owned(), parts[3].to_owned())
                })
                .collect()
        };
        let english = strings(include_str!("../macos/en.lproj/InfoPlist.strings"));
        let german = strings(include_str!("../macos/de.lproj/InfoPlist.strings"));
        assert_eq!(english, plist);
        assert_eq!(german.iter().map(|(key, _)| key.as_str()).collect::<Vec<_>>(), REASONS);
        assert!(plist.iter().chain(&german).all(|(_, reason)| reason.starts_with("Nacho ")));
        assert_eq!(
            config()["bundle"]["macOS"]["files"],
            serde_json::json!({
                "Resources/en.lproj/InfoPlist.strings": "macos/en.lproj/InfoPlist.strings",
                "Resources/de.lproj/InfoPlist.strings": "macos/de.lproj/InfoPlist.strings",
            })
        );
    }

    /// Without them the hardened runtime, which the bundler signs with, refuses the devices without a question.
    #[test]
    fn macos_gets_the_entitlements_of_both_devices_and_no_other() {
        assert_eq!(config()["bundle"]["macOS"]["entitlements"], "macos/Entitlements.plist");
        assert_eq!(
            values(include_str!("../macos/Entitlements.plist")),
            [
                ("com.apple.security.device.audio-input".to_owned(), "<true/>".to_owned()),
                ("com.apple.security.device.camera".to_owned(), "<true/>".to_owned()),
            ]
        );
    }
}
