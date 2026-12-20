//! The texts of the menu and the tray in the language of the operating system: German or English,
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
};

pub fn texts() -> &'static Texts {
    if german(sys_locale::get_locales()) { &DE } else { &EN }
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
