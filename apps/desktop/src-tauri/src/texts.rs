//! The app's own texts in the language of the operating system: the menu, the tray, the app's questions and the first-run
//! screen (src/start.js). Each language is a file, src/messages/<language>.json, in the format of the web client's and the
//! server's with nothing but placeholders in it (docs/specification.md 3.16, 5.12). A further one takes only its file.

use std::sync::LazyLock;

use icu_locale::{LanguageIdentifier, Locale, LocaleCanonicalizer, LocaleExpander};
use serde::Deserialize;
use serde::de::IgnoredAny;
use serde_json::{Map, Value};

/// The files with the names of their languages, in the order of these; build.rs writes the list.
const FILES: &[(&str, &str)] = include!(concat!(env!("OUT_DIR"), "/messages.rs"));

/// The language whose text shows where another one lacks it, and where the app has none of the person's languages.
const SOURCE: &str = "en";

/// The languages of the system, as they were when the app first asked: the menu does not change while it runs.
static SYSTEM: LazyLock<Vec<String>> = LazyLock::new(|| sys_locale::get_locales().collect());

/// What the app says itself. The names are the keys of the English and the German file, which hold no others; a test reads
/// them.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Texts {
    pub menu: Menu,
    pub tray: Tray,
    pub updates: Updates,
    pub prereleases: Prereleases,
    pub media: Media,
    /// Those of the first-run screen, which src/start.js takes (`start_script`).
    #[serde(rename = "start")]
    _start: IgnoredAny,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Menu {
    pub about: String,
    pub services: String,
    pub hide: String,
    pub hide_others: String,
    pub show_all: String,
    pub quit: String,
    pub file: String,
    pub start_at_login: String,
    pub switch_installation: String,
    pub close_window: String,
    pub edit: String,
    pub undo: String,
    pub redo: String,
    pub cut: String,
    pub copy: String,
    pub paste: String,
    pub select_all: String,
    pub view: String,
    pub reload: String,
    pub actual_size: String,
    pub zoom_in: String,
    pub zoom_out: String,
    pub fullscreen: String,
    pub go: String,
    pub quick_switcher: String,
    pub shortcuts: String,
    pub window: String,
    pub minimize: String,
    pub maximize: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Tray {
    pub open: String,
    pub unread: WithCount,
}

/// The app's own updates (src/update.rs): the entry of the menu and the tray in its four states, then the dialogs.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Updates {
    pub check: String,
    pub downloading: WithVersion,
    pub restart: WithVersion,
    pub available: WithVersion,
    pub ready: WithVersion,
    pub ready_text: String,
    pub ready_notification: String,
    pub restart_now: String,
    pub later: String,
    pub exists: WithVersion,
    pub exists_text: String,
    pub open_release_page: String,
    pub up_to_date: String,
    pub up_to_date_text: WithVersion,
    pub check_failed: String,
    pub check_failed_text: String,
    pub download_failed: String,
    pub download_failed_text: String,
    pub install_failed: String,
    pub install_failed_text: WithVersion,
}

/// The switch for pre-release versions: its entry in the menu, then the question before it turns on.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Prereleases {
    pub receive: String,
    pub question: String,
    pub question_text: String,
    pub turn_on: String,
    pub cancel: String,
}

/// The question before the page of an installation uses microphone and camera (src/media.rs).
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Media {
    pub question: WithHost,
    pub question_text: String,
    pub allow: String,
    pub do_not_allow: String,
}

/// A text with the placeholder `{version}`.
#[derive(Deserialize)]
pub struct WithVersion(String);

impl WithVersion {
    pub fn with(&self, version: &str) -> String {
        self.0.replace("{version}", version)
    }
}

/// A text with the placeholder `{count}`. It has no plural forms, so its words have to fit every number.
#[derive(Deserialize)]
pub struct WithCount(String);

impl WithCount {
    pub fn with(&self, count: i64) -> String {
        self.0.replace("{count}", &count.to_string())
    }
}

/// A text with the placeholder `{host}`.
#[derive(Deserialize)]
pub struct WithHost(String);

impl WithHost {
    pub fn with(&self, host: &str) -> String {
        self.0.replace("{host}", host)
    }
}

/// The texts in the language of the system.
pub fn texts() -> &'static Texts {
    static TEXTS: LazyLock<Texts> = LazyLock::new(|| texts_in(language_for(&SYSTEM)));
    &TEXTS
}

/// The English texts, whatever the language of the machine that runs the tests.
#[cfg(test)]
pub fn english() -> &'static Texts {
    static ENGLISH: LazyLock<Texts> = LazyLock::new(|| texts_in(SOURCE));
    &ENGLISH
}

/// What the first-run screen speaks with, as a script that runs before those of the page: its texts in every language and
/// the languages of the system, between which it picks one itself (src/language.js). Its web view would name only the
/// first of them on macOS and Windows.
pub fn start_script() -> String {
    start_script_for(&SYSTEM)
}

fn start_script_for(system: &[String]) -> String {
    let texts: Map<String, Value> =
        FILES.iter().map(|(language, _)| ((*language).to_owned(), tree_of(language)["start"].take())).collect();
    format!("window.nachoTexts = {}; window.nachoLanguages = {};", Value::Object(texts), Value::from(system))
}

fn texts_in(language: &str) -> Texts {
    // Cannot fail: the texts are part of the app, and the tests read every file.
    serde_json::from_value(tree_of(language)).expect("src/messages/en.json does not hold the texts of the app")
}

/// Everything a language says, in English where it lacks a text.
fn tree_of(language: &str) -> Value {
    let read = |wanted: &str| {
        let (_, file) = FILES.iter().find(|(name, _)| *name == wanted).expect("no such file in src/messages");
        serde_json::from_str::<Value>(file).expect("a file in src/messages is no JSON")
    };
    let mut tree = read(SOURCE);
    translate(&mut tree, read(language));
    tree
}

/// Puts the texts of a translation in the place of the English ones. One that is missing or empty leaves the English one.
fn translate(source: &mut Value, translation: Value) {
    match (source, translation) {
        (Value::Object(source), Value::Object(mut translation)) => {
            for (key, text) in source {
                if let Some(translated) = translation.remove(key) {
                    translate(text, translated);
                }
            }
        }
        (Value::String(source), Value::String(text)) if !text.is_empty() => *source = text,
        _ => {}
    }
}

fn language_for(wanted: &[String]) -> &'static str {
    let offered: Vec<_> = FILES.iter().map(|(language, _)| *language).collect();
    matched(&offered, wanted).unwrap_or(SOURCE)
}

/// The first wish for a language that is offered, by its BCP 47 name: one that is written the same way (zh-TW reads
/// zh-Hant, not zh-Hans), and among several that of the same region first. The first-run screen (src/language.js), the web
/// client and the server do the same, against the same examples (apps/server/internal/locale/testdata/languages.json).
fn matched<'a>(offered: &[&'a str], wanted: &[String]) -> Option<&'a str> {
    let offered: Vec<_> = offered.iter().filter_map(|name| Some((*name, reading(name)?))).collect();
    wanted.iter().filter_map(|wish| reading(wish)).find_map(|wish| {
        let readable = || offered.iter().filter(|(_, one)| one.language == wish.language && one.script == wish.script);
        readable().find(|(_, one)| one.region == wish.region).or_else(|| readable().next()).map(|(name, _)| *name)
    })
}

/// A language by its present name (`he` for `iw`), with the script and the region that it leaves open; none for what names
/// no language.
fn reading(name: &str) -> Option<LanguageIdentifier> {
    let mut locale = name.parse::<Locale>().ok()?;
    LocaleCanonicalizer::new_extended().canonicalize(&mut locale);
    let mut language = locale.id;
    if language.language.is_unknown() {
        return None;
    }
    LocaleExpander::new_extended().maximize(&mut language);
    Some(language)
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
    use std::collections::{BTreeMap, BTreeSet};

    /// Written along with the source. Every other language may lack a text.
    const COMPLETE: &[&str] = &["de"];

    fn locales(list: &[&str]) -> Vec<String> {
        list.iter().map(|locale| (*locale).to_owned()).collect()
    }

    #[test]
    fn a_language_is_matched_like_in_the_web_client_and_on_the_server() {
        #[derive(Deserialize)]
        struct Example {
            name: String,
            offered: Vec<String>,
            wanted: Vec<String>,
            gets: String,
        }
        let examples: Vec<Example> =
            serde_json::from_str(include_str!("../../../server/internal/locale/testdata/languages.json")).unwrap();
        assert!(examples.len() >= 10, "only {} examples", examples.len());
        for Example { name, offered, wanted, gets } in examples {
            let offered: Vec<_> = offered.iter().map(String::as_str).collect();
            assert_eq!(matched(&offered, &wanted).unwrap_or(SOURCE), gets, "{name}");
        }
    }

    #[test]
    fn the_language_of_the_system_picks_the_file() {
        // Files that may be there one day, so that the next one does not change what this says.
        let file = |system: &[&str]| matched(&["de", "en", "pt", "pt-BR", "zh-Hans", "zh-Hant"], &locales(system));
        assert_eq!(file(&["de-AT"]), Some("de"));
        assert_eq!(file(&["zh-TW"]), Some("zh-Hant"));
        assert_eq!(file(&["tlh", "de-CH", "en-US"]), Some("de"));
        assert_eq!(file(&["en-GB", "de-DE"]), Some("en"));
        assert_eq!(file(&["pt-AO"]), Some("pt"));
        // Without a file, without a language, and what Linux names where nobody set one.
        for system in [&["tlh"] as &[&str], &[], &["C", "POSIX"]] {
            assert_eq!(file(system), None);
            assert_eq!(language_for(&locales(system)), "en");
        }
        assert_eq!(language_for(&locales(&["de"])), "de");
        assert_eq!(language_for(&locales(&["fr-CA", "en-CA"])), "fr");
        assert_eq!(texts_in("de").menu.quit, "Nacho beenden");
        assert_eq!(texts_in("en").menu.quit, "Quit Nacho");
        assert_eq!(texts_in("fr").menu.quit, "Quitter Nacho");
    }

    #[test]
    fn a_missing_text_is_english() {
        let mut texts = serde_json::json!({ "a": "Save", "b": "Close", "c": { "d": "Done", "e": "Open", "f": "Go" } });
        translate(&mut texts, serde_json::json!({ "b": "", "c": { "d": "Gotowe", "e": ["?"], "old": "Stare" } }));
        assert_eq!(
            texts,
            serde_json::json!({ "a": "Save", "b": "Close", "c": { "d": "Gotowe", "e": "Open", "f": "Go" } })
        );
    }

    #[test]
    fn every_language_fills_its_placeholders() {
        let own = |tree: Value| {
            let texts = texts_of(&tree, &mut Vec::new());
            texts.into_iter().filter(|(key, text)| !key.starts_with("start.") && text.contains('{')).count()
        };
        for (language, _) in FILES {
            let Texts { tray, updates, media, .. } = texts_in(language);
            let version = [
                &updates.downloading,
                &updates.restart,
                &updates.available,
                &updates.ready,
                &updates.exists,
                &updates.up_to_date_text,
                &updates.install_failed_text,
            ];
            for text in version {
                let said = text.with("1.5.0-rc.1");
                assert!(said.contains("1.5.0-rc.1") && !said.contains(['{', '}']), "{language}: {said}");
            }
            let said = tray.unread.with(1204);
            assert!(said.contains("1204") && !said.contains(['{', '}']), "{language}: {said}");
            let said = media.question.with("chat.example.com");
            assert!(said.contains("chat.example.com") && !said.contains(['{', '}']), "{language}: {said}");
            // Any other text with a placeholder would be shown as it is written.
            assert_eq!(own(tree_of(language)), version.len() + 2, "{language}: another text has a placeholder");
        }
    }

    #[test]
    fn the_first_run_screen_gets_every_language() {
        let script = start_script_for(&locales(&["fr-FR", "de-DE", "\"; alert(1)"]));
        let (texts, languages) = script
            .strip_prefix("window.nachoTexts = ")
            .and_then(|rest| rest.strip_suffix(';')?.split_once("; window.nachoLanguages = "))
            .unwrap();
        let languages: Vec<String> = serde_json::from_str(languages).unwrap();
        assert_eq!(languages, ["fr-FR", "de-DE", "\"; alert(1)"]);
        let texts: BTreeMap<String, Value> = serde_json::from_str(texts).unwrap();
        // In the order in which the menu goes through them.
        assert!(texts.keys().map(String::as_str).eq(FILES.iter().map(|(language, _)| *language)));
        assert_eq!(texts["de"]["connect"], "Verbinden");
        assert_eq!(texts["en"]["connect"], "Connect");
    }

    /// The files as they are. A pull request with a translation carries nothing but its file, and this is what looks at it.
    #[test]
    fn the_files_are_valid() {
        assert_eq!(problems(FILES), Vec::<String>::new());
    }

    /// The words are those of the web client's generator (apps/web/scripts/messages.ts) where it refuses the same.
    #[test]
    fn a_broken_file_is_refused() {
        const ENGLISH: &str = r#"{ "a": "Open {host}", "b": { "c": "Close" } }"#;
        let cases: &[(&str, &str, &[&str])] = &[
            ("pl", r#"{ "a": "Otwórz {host}", "b": { "c": "" } }"#, &[]),
            ("fr", r#"{ "a": "Ouvrir l'adresse {host}" }"#, &[]),
            ("pl", r#"{ "a": "Otwórz {host}, "#, &["pl.json: is no JSON"]),
            ("pl", r#"{ "a": 1 }"#, &["pl.json: a is neither a text nor a group of texts"]),
            ("pl", r#"{ "b": { "c.d": "x" } }"#, &["pl.json: b.c.d has a key with something else than letters"]),
            ("pl", r#"{ "a": "Otwórz" }"#, &["pl.json: a lacks the placeholder {host}"]),
            ("pl", r#"{ "b": { "c": "{host}" } }"#, &["pl.json: b.c has the placeholder {host}, which the English"]),
            ("pl", r#"{ "a": "{host, select, other {x}}" }"#, &["pl.json: a has more than placeholders"]),
            ("pl", r#"{ "a": "Otwórz {host" }"#, &["pl.json: a has more than placeholders"]),
            ("pl", r#"{ "a": "Otwórz host}" }"#, &["pl.json: a has more than placeholders"]),
            ("fr", r#"{ "a": "l'{host}" }"#, &["fr.json: a has a straight apostrophe"]),
            ("fr", r#"{ "a": "l''adresse {host}" }"#, &["fr.json: a has a straight apostrophe"]),
            ("polish", "{}", &["polish.json: is not named after a language"]),
            ("zh-hant", "{}", &["zh-hant.json: is not named after a language"]),
            ("xx", "{}", &["xx.json: is not named after a language"]),
            ("de", r#"{ "a": "{host} öffnen", "x": "Alt" }"#, &["de.json: b.c is missing", "de.json: x is not in en"]),
        ];
        for (language, file, expected) in cases {
            let found = problems(&[("en", ENGLISH), (language, file)]);
            let same =
                found.len() == expected.len() && found.iter().zip(*expected).all(|(one, of)| one.starts_with(of));
            assert!(same, "{language}: {file} gives {found:?}");
        }
        assert_eq!(problems(&[("en", r#"{ "a": "" }"#)]), ["en.json: a is empty"]);
    }

    /// What is wrong with the files of the languages.
    fn problems(files: &[(&str, &str)]) -> Vec<String> {
        let mut problems = Vec::new();
        let mut trees = BTreeMap::new();
        for (language, file) in files {
            match serde_json::from_str::<Value>(file) {
                Ok(tree) => _ = trees.insert(*language, tree),
                Err(error) => problems.push(format!("{language}.json: is no JSON: {error}")),
            }
        }
        let mut texts = BTreeMap::new();
        for (language, tree) in &trees {
            let mut found = Vec::new();
            texts.insert(*language, texts_of(tree, &mut found));
            problems.extend(found.into_iter().map(|problem| format!("{language}.json: {problem}")));
        }
        let source = &texts[SOURCE];
        for (language, texts) in &texts {
            // As BCP 47 writes it, and one of which somebody knows how it is written.
            if reading(language).is_none_or(|read| read.script.is_none())
                || language.parse::<Locale>().is_ok_and(|read| read.to_string() != *language)
            {
                problems.push(format!("{language}.json: is not named after a language, such as \"pl\" or \"zh-Hant\""));
                continue;
            }
            for (key, english) in source {
                let text = texts.get(key).copied().unwrap_or_default();
                let problem = if text.is_empty() {
                    match *language {
                        SOURCE => Some("is empty".to_owned()),
                        _ => COMPLETE.contains(language).then(|| "is missing".to_owned()),
                    }
                } else {
                    // What is wrong with the English text is said once, and not for each translation as well.
                    match (placeholders(english), placeholders(text)) {
                        (Ok(expected), Ok(own)) => differs(&expected, &own),
                        (Err(problem), _) if *language == SOURCE => Some(problem.to_owned()),
                        (Err(_), _) => None,
                        (_, Err(problem)) => Some(problem.to_owned()),
                    }
                };
                problems.extend(problem.map(|problem| format!("{language}.json: {key} {problem}")));
            }
            for key in texts.keys().filter(|key| COMPLETE.contains(language) && !source.contains_key(*key)) {
                problems.push(format!("{language}.json: {key} is not in {SOURCE}.json"));
            }
        }
        problems
    }

    /// The texts of a file by their path, `start.errors.empty`.
    fn texts_of<'a>(tree: &'a Value, problems: &mut Vec<String>) -> BTreeMap<String, &'a str> {
        let mut texts = BTreeMap::new();
        let mut left = vec![(String::new(), tree)];
        while let Some((path, value)) = left.pop() {
            match value {
                Value::String(text) if !path.is_empty() => _ = texts.insert(path, text.as_str()),
                Value::Object(group) => {
                    for (key, value) in group {
                        let path = if path.is_empty() { key.clone() } else { format!("{path}.{key}") };
                        if is_name(key) {
                            left.push((path, value));
                        } else {
                            // A translation tool takes a dot as a level.
                            problems.push(format!(
                                "{path} has a key with something else than letters, digits and underscores"
                            ));
                        }
                    }
                }
                _ => problems.push(format!("{path} is neither a text nor a group of texts")),
            }
        }
        texts
    }

    fn is_name(text: &str) -> bool {
        text.starts_with(|first: char| first.is_ascii_alphabetic())
            && text.chars().all(|one| one.is_ascii_alphanumeric() || one == '_')
    }

    /// The placeholders of a text. The app knows nothing else of an ICU message, and a translation tool knows all of it.
    fn placeholders(text: &str) -> Result<BTreeSet<&str>, &'static str> {
        if ["'{", "'}", "''"].iter().any(|quoted| text.contains(quoted)) {
            return Err("has a straight apostrophe that begins a quotation in an ICU message: write ’ instead");
        }
        let mut found = BTreeSet::new();
        let mut rest = text;
        while let Some(at) = rest.find(['{', '}']) {
            let name = rest[at..].strip_prefix('{').and_then(|rest| rest.split_once('}')).map(|(name, _)| name);
            let name = name.filter(|name| is_name(name)).ok_or("has more than placeholders such as {host}")?;
            found.insert(name);
            rest = &rest[at + name.len() + 2..];
        }
        Ok(found)
    }

    fn differs(source: &BTreeSet<&str>, own: &BTreeSet<&str>) -> Option<String> {
        if let Some(name) = own.difference(source).next() {
            return Some(format!("has the placeholder {{{name}}}, which the English text does not have"));
        }
        let missing = source.difference(own).next()?;
        Some(format!("lacks the placeholder {{{missing}}}"))
    }

    #[test]
    fn dictionaries_follow_the_languages() {
        assert_eq!(dictionaries(locales(&["de-DE", "en-US", "de-DE"])), ["de_DE", "en_US"]);
        assert_eq!(dictionaries(locales(&["C", "POSIX", "fr"])), ["fr"]);
        assert!(dictionaries(locales(&[])).is_empty());
    }
}
