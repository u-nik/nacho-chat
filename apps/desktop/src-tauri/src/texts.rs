//! The texts of the menu, the tray and the app's questions in the language of the operating system: German or English,
//! like the web client (docs/specification.md 3.16). The first-run screen has its own (src/start.js).

pub struct Texts {
    pub about: &'static str,
    pub services: &'static str,
    pub hide: &'static str,
    pub hide_others: &'static str,
    pub show_all: &'static str,
    pub quit: &'static str,
    pub file: &'static str,
    pub start_at_login: &'static str,
    pub switch_installation: &'static str,
    pub close_window: &'static str,
    pub edit: &'static str,
    pub undo: &'static str,
    pub redo: &'static str,
    pub cut: &'static str,
    pub copy: &'static str,
    pub paste: &'static str,
    pub select_all: &'static str,
    pub view: &'static str,
    pub reload: &'static str,
    pub actual_size: &'static str,
    pub zoom_in: &'static str,
    pub zoom_out: &'static str,
    pub fullscreen: &'static str,
    pub go: &'static str,
    pub quick_switcher: &'static str,
    pub shortcuts: &'static str,
    pub window: &'static str,
    pub minimize: &'static str,
    pub maximize: &'static str,
    pub open: &'static str,
    pub unread: fn(i64) -> String,
    // The app's own updates (src/update.rs): the entry of the menu and the tray in its four states, then the dialogs.
    pub check_for_updates: &'static str,
    pub downloading_update: fn(&str) -> String,
    pub restart_to_update: fn(&str) -> String,
    pub update_available: fn(&str) -> String,
    pub update_ready: fn(&str) -> String,
    pub update_ready_text: &'static str,
    pub update_ready_notification: &'static str,
    pub restart_now: &'static str,
    pub later: &'static str,
    pub update_exists: fn(&str) -> String,
    pub update_exists_text: &'static str,
    pub open_release_page: &'static str,
    pub up_to_date: &'static str,
    pub up_to_date_text: fn(&str) -> String,
    pub check_failed: &'static str,
    pub check_failed_text: &'static str,
    pub download_failed: &'static str,
    pub download_failed_text: &'static str,
    pub install_failed: &'static str,
    pub install_failed_text: fn(&str) -> String,
    // The switch for pre-release versions: its entry in the menu, then the question before it turns on.
    pub receive_prereleases: &'static str,
    pub turn_on_prereleases: &'static str,
    pub turn_on_prereleases_text: &'static str,
    pub turn_on: &'static str,
    pub cancel: &'static str,
    // The question before the page of an installation uses microphone and camera (src/media.rs).
    pub allow_media: fn(&str) -> String,
    pub allow_media_text: &'static str,
    pub allow: &'static str,
    pub do_not_allow: &'static str,
}

static DE: Texts = Texts {
    about: "Über Nacho",
    services: "Dienste",
    hide: "Nacho ausblenden",
    hide_others: "Andere ausblenden",
    show_all: "Alle einblenden",
    quit: "Nacho beenden",
    file: "Datei",
    start_at_login: "Bei der Anmeldung starten",
    switch_installation: "Installation wechseln …",
    close_window: "Fenster schließen",
    edit: "Bearbeiten",
    undo: "Widerrufen",
    redo: "Wiederholen",
    cut: "Ausschneiden",
    copy: "Kopieren",
    paste: "Einsetzen",
    select_all: "Alles auswählen",
    view: "Darstellung",
    reload: "Neu laden",
    actual_size: "Originalgröße",
    zoom_in: "Vergrößern",
    zoom_out: "Verkleinern",
    fullscreen: "Vollbild",
    go: "Gehe zu",
    quick_switcher: "Schnellwechsel",
    shortcuts: "Tastenkürzel",
    window: "Fenster",
    minimize: "Im Dock ablegen",
    maximize: "Zoomen",
    open: "Nacho öffnen",
    unread: |count| format!("Nacho – {count} ungelesen"),
    check_for_updates: "Nach Updates suchen …",
    downloading_update: |version| format!("Nacho {version} wird geladen …"),
    restart_to_update: |version| format!("Neu starten und auf {version} aktualisieren"),
    update_available: |version| format!("Nacho {version} ist verfügbar …"),
    update_ready: |version| format!("Nacho {version} ist bereit"),
    update_ready_text: "Nacho jetzt neu starten, um zu aktualisieren? Du bleibst angemeldet.",
    update_ready_notification: "Starte Nacho neu, um zu aktualisieren.",
    restart_now: "Jetzt neu starten",
    later: "Später",
    update_exists: |version| format!("Nacho {version} ist verfügbar"),
    update_exists_text: "Diese App aktualisiert sich nicht selbst. Die neue Version steht auf der Seite des Releases.",
    open_release_page: "Seite des Releases öffnen",
    up_to_date: "Nacho ist aktuell",
    up_to_date_text: |version| format!("Du hast die neueste Version, {version}."),
    check_failed: "Die Suche nach Updates ist fehlgeschlagen",
    check_failed_text: "Nacho hat keine Antwort bekommen. Versuche es später noch einmal.",
    download_failed: "Das Update wurde nicht geladen",
    download_failed_text: "Nacho versucht es später von selbst noch einmal.",
    install_failed: "Nacho konnte das Update nicht installieren",
    install_failed_text: |version| {
        format!("Lade Nacho {version} von der Seite des Releases und installiere es über diese Version.")
    },
    receive_prereleases: "Vorabversionen erhalten",
    turn_on_prereleases: "Vorabversionen erhalten?",
    turn_on_prereleases_text: "Vorabversionen erscheinen vor einem Release und können Fehler enthalten. Nacho kehrt nicht zu einer älteren Version zurück.",
    turn_on: "Einschalten",
    cancel: "Abbrechen",
    allow_media: |host| format!("Darf {host} Mikrofon und Kamera verwenden?"),
    allow_media_text: "Clips und Anrufe brauchen sie. Nacho merkt sich die Erlaubnis, bis du die Installation entfernst.",
    allow: "Erlauben",
    do_not_allow: "Nicht erlauben",
};

static EN: Texts = Texts {
    about: "About Nacho",
    services: "Services",
    hide: "Hide Nacho",
    hide_others: "Hide Others",
    show_all: "Show All",
    quit: "Quit Nacho",
    file: "File",
    start_at_login: "Start at Login",
    switch_installation: "Switch Installation…",
    close_window: "Close Window",
    edit: "Edit",
    undo: "Undo",
    redo: "Redo",
    cut: "Cut",
    copy: "Copy",
    paste: "Paste",
    select_all: "Select All",
    view: "View",
    reload: "Reload",
    actual_size: "Actual Size",
    zoom_in: "Zoom In",
    zoom_out: "Zoom Out",
    fullscreen: "Full Screen",
    go: "Go",
    quick_switcher: "Quick Switcher",
    shortcuts: "Keyboard Shortcuts",
    window: "Window",
    minimize: "Minimize",
    maximize: "Zoom",
    open: "Open Nacho",
    unread: |count| format!("Nacho – {count} unread"),
    check_for_updates: "Check for Updates…",
    downloading_update: |version| format!("Downloading Nacho {version}…"),
    restart_to_update: |version| format!("Restart to Update to {version}"),
    update_available: |version| format!("Nacho {version} Is Available…"),
    update_ready: |version| format!("Nacho {version} is ready"),
    update_ready_text: "Restart Nacho now to update? You stay signed in.",
    update_ready_notification: "Restart Nacho to update.",
    restart_now: "Restart Now",
    later: "Later",
    update_exists: |version| format!("Nacho {version} is available"),
    update_exists_text: "This app does not update itself. The new version is on the release page.",
    open_release_page: "Open Release Page",
    up_to_date: "Nacho is up to date",
    up_to_date_text: |version| format!("You have the latest version, {version}."),
    check_failed: "Could not check for updates",
    check_failed_text: "Nacho got no answer. Try again later.",
    download_failed: "The update was not downloaded",
    download_failed_text: "Nacho will try again later by itself.",
    install_failed: "Nacho could not install the update",
    install_failed_text: |version| {
        format!("Download Nacho {version} from the release page and install it over this version.")
    },
    receive_prereleases: "Receive Pre-release Versions",
    turn_on_prereleases: "Receive pre-release versions?",
    turn_on_prereleases_text: "Pre-release versions come before a release and may have errors. Nacho does not go back to an older version.",
    turn_on: "Turn On",
    cancel: "Cancel",
    allow_media: |host| format!("Allow {host} to use microphone and camera?"),
    allow_media_text: "Clips and calls need them. Nacho remembers this until you remove the installation.",
    allow: "Allow",
    do_not_allow: "Don’t Allow",
};

pub fn texts() -> &'static Texts {
    if german(sys_locale::get_locales()) { &DE } else { &EN }
}

/// The English texts, whatever the language of the machine that runs the tests.
#[cfg(test)]
pub fn english() -> &'static Texts {
    &EN
}

/// Whether German comes before English among the person's languages; neither counts as English.
fn german(locales: impl IntoIterator<Item = String>) -> bool {
    locales
        .into_iter()
        .map(|locale| locale.to_ascii_lowercase())
        .find(|locale| locale.starts_with("de") || locale.starts_with("en"))
        .is_some_and(|locale| locale.starts_with("de"))
}

/// The dictionaries for the spell check of Linux's web view (`de_DE`, `en_US`), from the person's languages in BCP 47.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub fn dictionaries(locales: impl IntoIterator<Item = String>) -> Vec<String> {
    let mut dictionaries = Vec::new();
    for locale in locales {
        let dictionary = locale.replace('-', "_");
        let valid = dictionary.split('_').next().is_some_and(|language| {
            (2..=3).contains(&language.len()) && language.bytes().all(|b| b.is_ascii_lowercase())
        });
        if valid && !dictionaries.contains(&dictionary) {
            dictionaries.push(dictionary);
        }
    }
    dictionaries
}

#[cfg(test)]
mod tests {
    use super::*;

    fn locales(list: &[&str]) -> Vec<String> {
        list.iter().map(|locale| (*locale).to_owned()).collect()
    }

    #[test]
    fn german_when_it_comes_first() {
        assert!(german(locales(&["de-DE"])));
        assert!(german(locales(&["fr-FR", "de-AT", "en-US"])));
        assert!(!german(locales(&["en-GB", "de-DE"])));
        assert!(!german(locales(&["fr-FR"])));
        assert!(!german(locales(&[])));
    }

    #[test]
    fn dictionaries_follow_the_languages() {
        assert_eq!(dictionaries(locales(&["de-DE", "en-US", "de-DE"])), ["de_DE", "en_US"]);
        assert_eq!(dictionaries(locales(&["C", "POSIX", "fr"])), ["fr"]);
        assert!(dictionaries(locales(&[])).is_empty());
    }
}
