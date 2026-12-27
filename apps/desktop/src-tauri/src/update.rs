//! The app's own updates (docs/specification.md 3.16, 5.12): it asks for the latest release, downloads its package in
//! the background, and installs it with a restart once the person agrees.
//!
//! - Only a build of a release looks for updates: its build names the address of `latest.json` in
//!   `NACHO_DESKTOP_UPDATES` (.github/workflows/desktop-build.yml). Every other build has no entry in the menu and asks
//!   nobody, or a build under test would replace itself with the latest release.
//! - Tauri's updater plugin checks, downloads and installs; it accepts only a package signed with the key in
//!   tauri.conf.json, for the version `latest.json` names. No page reaches it: it is used from here only.
//! - The macOS app, the NSIS installer and the AppImage install themselves. A package of the system (`.msi`, `.deb`,
//!   `.rpm`) needs administrator rights and often belongs to somebody else: there the app only says that a new version
//!   exists and opens the release page.
//! - The state follows what each check finds: a release that was taken back is offered no more from the next check
//!   on, and an installation that failed is told once, at the latest by the start that follows it.
//!
//! The lock on `Updates` is never held while the app calls into a window, the menu or the shell, as for `Shell`.

use std::str::FromStr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use tauri::utils::config::BundleType;
use tauri::utils::platform::bundle_type;
use tauri::{AppHandle, Manager};
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_updater::{Update, UpdaterExt};
use url::Url;

use crate::menu;
use crate::shell;
use crate::texts::{Texts, texts};

/// The address of `latest.json`, which a release's build sets; empty in every other build (docs/specification.md 3.16).
/// Installed apps keep asking there: the address, the format of the file and the key are contracts with them (5.12).
const ADDRESS: Option<&str> = option_env!("NACHO_DESKTOP_UPDATES");
/// For a rehearsal (apps/desktop/README.md): the tag of another release of the same repository, as a rule a
/// pre-release, whose `latest.json` the app asks instead of the latest release's. So the packages of a release update
/// an installed app of the release before on every system before the release reaches anybody. The key stays the one
/// in tauri.conf.json, and only a higher version counts, as ever.
const REHEARSAL: &str = "NACHO_DESKTOP_UPDATES_FROM";
/// The app looks a minute after its start, then every six hours: it runs for weeks in the tray.
const FIRST_CHECK: Duration = Duration::from_secs(60);
const INTERVAL: Duration = Duration::from_secs(6 * 60 * 60);
const CHECK_TIMEOUT: Duration = Duration::from_secs(30);
/// For the whole package; the AppImage has about 85 MB.
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(30 * 60);
/// What the notification about an update carries, to tell it from a message's (src/shell.rs, notification_clicked).
pub const NOTIFICATION: &str = "update";

/// What the app knows about a newer version.
#[derive(Debug, Clone, PartialEq, Eq)]
enum State {
    /// Nothing newer.
    Current,
    /// The package of this version is on its way.
    Downloading(String),
    /// The package of this version is here and verified: a restart installs it.
    Ready(String),
    /// This version exists, and this installation does not install it itself: the release page has it.
    Available(String),
}

struct Updates {
    address: Url,
    state: State,
    /// A check or a download is running.
    busy: bool,
    /// The person asked for the check that runs, at its start or while it ran, and waits for its answer.
    by_hand: bool,
    /// The downloaded package, with what installs it. It stays in memory: an app that quits downloads it again.
    package: Option<Package>,
    /// The version the person was asked to restart for; "Later" asks no more for it while the app runs.
    asked: Option<String>,
    /// A question is on the screen.
    asking: bool,
    /// A version whose installation failed: the app does not try it again while it runs.
    failed: Option<String>,
    /// A version whose installation failed and the person has not been told so yet.
    unsaid: Option<String>,
    /// The plugin has taken the app apart to hand over to the installer (Windows; `find`).
    apart: Arc<AtomicBool>,
}

struct Package {
    update: Update,
    bytes: Vec<u8>,
}

/// The entry of the menu and the tray; its text follows the state.
#[derive(Debug, PartialEq, Eq)]
pub struct Entry {
    pub text: String,
    pub enabled: bool,
}

/// What the app asks the person.
#[derive(Debug, PartialEq, Eq)]
enum Question {
    /// The package is ready: restart now?
    Restart(String),
    /// A version this installation does not install itself: open the release page?
    Page(String),
    /// The installation of this version failed: open the release page?
    NotInstalled(String),
}

/// What became of the update that the run before this one started to install.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Restarted {
    /// The app is the version it was installing.
    Installed,
    /// The app is still older than this version: the installation did not happen.
    NotInstalled(String),
}

/// Why the app considers asking.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Because {
    /// The person chose "Check for updates …": the answer comes either way.
    ByHand,
    /// The app found something by itself.
    Found,
    /// The window came to the front.
    InFront,
}

/// What a check found.
enum Found {
    Nothing,
    /// A package this installation installs itself.
    Package(Box<Update>),
    /// A higher version without such a package.
    Version(String),
}

/// Whether this build looks for updates; the menu and the tray then carry the entry.
pub fn enabled() -> bool {
    address(ADDRESS).is_some()
}

/// The address of `latest.json` a build names. Only `https`, which the updater insists on in a release's build; a debug
/// build takes `http` as well, for a rehearsal against a folder on the same machine.
fn address(raw: Option<&str>) -> Option<Url> {
    let url = Url::parse(raw?.trim()).ok()?;
    let allowed = url.scheme() == "https" || (cfg!(debug_assertions) && url.scheme() == "http");
    (allowed && url.host_str().is_some()).then_some(url)
}

/// Whether the app installs the package of an installation of this kind itself. macOS knows the app bundle only, from
/// the `.dmg` too. A binary started from its folder has no kind, except on macOS, where it counts as the app bundle:
/// there the installation fails and says so.
fn installs_itself(bundle: Option<BundleType>) -> bool {
    matches!(bundle, Some(BundleType::App | BundleType::Dmg | BundleType::Nsis | BundleType::AppImage))
}

/// The `latest.json` of the release with this tag, for an address of the latest release's on GitHub
/// (`…/releases/latest/download/<file>` becomes `…/releases/download/<tag>/<file>`); None for any other address and for
/// what is no tag of a version.
fn of_release(address: &Url, tag: &str) -> Option<Url> {
    let version = tag.strip_prefix('v')?;
    let plain = |part: &str| !part.is_empty() && part.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-');
    if !version.split('.').all(plain) {
        return None;
    }
    let segments: Vec<&str> = address.path_segments()?.collect();
    let [before @ .., "releases", "latest", "download", file] = segments.as_slice() else {
        return None;
    };
    let mut release = address.clone();
    release.set_path(&[before, &["releases", "download", tag, file]].concat().join("/"));
    Some(release)
}

/// What became of the update the run before started: `into` is the version it noted before it installed
/// (src/settings.rs, `restarts_into`), `own` the version of the app that starts now. A note about a lower version is
/// from before somebody installed a newer one by hand, and says nothing.
pub fn restarted<V: FromStr + PartialOrd>(own: &V, into: Option<&str>) -> Option<Restarted> {
    let version = into?.parse::<V>().ok()?;
    if version == *own {
        Some(Restarted::Installed)
    } else if version > *own {
        into.map(|into| Restarted::NotInstalled(into.to_owned()))
    } else {
        None
    }
}

/// The page of the release that `latest.json` belongs to. GitHub serves the file under
/// `…/releases/latest/download/<file>` or `…/releases/download/<tag>/<file>` and shows the release under
/// `…/releases/latest` or `…/releases/tag/<tag>`; anywhere else it is the folder of the file.
fn release_page(address: &Url) -> Url {
    let segments: Vec<&str> = address.path_segments().map(Iterator::collect).unwrap_or_default();
    let path = match segments.as_slice() {
        [before @ .., "releases", "latest", "download", _] => [before, &["releases", "latest"]].concat(),
        [before @ .., "releases", "download", tag, _] => [before, &["releases", "tag", tag]].concat(),
        [before @ .., _] => before.to_vec(),
        [] => Vec::new(),
    };
    let mut page = address.clone();
    page.set_query(None);
    page.set_fragment(None);
    page.set_path(&path.join("/"));
    page
}

fn entry(state: &State, busy: bool, t: &Texts) -> Entry {
    match state {
        State::Current => Entry { text: t.check_for_updates.to_owned(), enabled: !busy },
        State::Downloading(version) => Entry { text: (t.downloading_update)(version), enabled: false },
        State::Ready(version) => Entry { text: (t.restart_to_update)(version), enabled: true },
        State::Available(version) => Entry { text: (t.update_available)(version), enabled: true },
    }
}

/// The question that is due: once per version, and only while the person sits in front of the window. `asked` is the
/// version of the last question about a restart, `told` the version the app last named without installing it, which
/// the settings keep.
fn due(state: &State, asked: Option<&str>, told: Option<&str>, in_front: bool) -> Option<Question> {
    if !in_front {
        return None;
    }
    match state {
        State::Ready(version) if asked != Some(version) => Some(Question::Restart(version.clone())),
        State::Available(version) if told != Some(version) => Some(Question::Page(version.clone())),
        _ => None,
    }
}

fn updates(app: &AppHandle) -> Option<MutexGuard<'_, Updates>> {
    let state = app.try_state::<Mutex<Updates>>()?;
    Some(state.inner().lock().unwrap_or_else(PoisonError::into_inner))
}

/// Starts looking for updates, in a build that names where (above).
pub fn setup(app: &AppHandle) {
    let Some(address) = address(ADDRESS) else {
        return;
    };
    let address = match std::env::var(REHEARSAL).map(|tag| of_release(&address, tag.trim())) {
        Ok(Some(release)) => {
            eprintln!("nacho: looking for updates at {release} ({REHEARSAL})");
            release
        }
        // Said, or a rehearsal that finds the app up to date looks like one that worked.
        Ok(None) => {
            eprintln!("nacho: {REHEARSAL} names no tag of a version (v1.5.0-rc.1): looking for updates at {address}");
            address
        }
        Err(_) => address,
    };
    // The run before started to install a version, and the app that starts is still the old one: the installer did
    // not start, failed or was cancelled. The person hears of it with the window (`ask`), and the app does not try
    // that version again by itself.
    let not_installed = match shell::restarted(app) {
        Some(Restarted::NotInstalled(version)) => Some(version),
        _ => None,
    };
    if let Some(version) = &not_installed {
        shell::note_told_of_update(app, version);
    }
    app.manage(Mutex::new(Updates {
        address,
        state: not_installed.clone().map_or(State::Current, State::Available),
        busy: false,
        by_hand: false,
        package: None,
        asked: None,
        asking: false,
        failed: not_installed.clone(),
        unsaid: not_installed,
        apart: Arc::default(),
    }));
    refresh(app);
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(FIRST_CHECK);
        loop {
            tauri::async_runtime::block_on(look(&app, false));
            std::thread::sleep(INTERVAL);
        }
    });
}

/// The entry of the menu or the tray was chosen: what it does follows the state, like its text.
pub fn chosen(app: &AppHandle) {
    let Some(state) = updates(app).map(|updates| updates.state.clone()) else {
        return;
    };
    let app = app.clone();
    match state {
        State::Current => {
            tauri::async_runtime::spawn(async move { look(&app, true).await });
        }
        // Not on the main thread: installing waits for it (macOS, where the app is not the person's to replace).
        State::Ready(_) => {
            std::thread::spawn(move || restart(&app));
        }
        State::Available(_) => open_release_page(&app),
        State::Downloading(_) => {}
    }
}

/// A window of the app came to the front: a question that waited for the person comes now.
pub fn in_front(app: &AppHandle) {
    ask(app, Because::InFront);
}

/// Looks for a newer version and downloads its package. A check the app makes by itself says nothing when it finds
/// nothing or fails, and tries again with the next one; "Check for updates …" answers either way, and so does a
/// check that runs already when the person asks (`finish`).
async fn look(app: &AppHandle, by_hand: bool) {
    let Some((address, before, failed)) = updates(app).and_then(|mut updates| {
        begin(&mut updates, by_hand).then(|| (updates.address.clone(), updates.state.clone(), updates.failed.clone()))
    }) else {
        return;
    };
    refresh(app);
    let rehearsal = std::env::var_os(REHEARSAL).is_some();
    let found = find(app, address.clone()).await;
    let t = texts();
    let update = match found {
        Ok(Found::Package(update)) if failed.as_deref() != Some(update.version.as_str()) => *update,
        Ok(found) => {
            let version = match found {
                Found::Package(update) => Some(update.version),
                Found::Version(version) => Some(version),
                Found::Nothing => None,
            };
            let (known, by_hand) = finish(app, |updates| after_no_package(updates, version));
            if known {
                announce(app, by_hand);
            } else if by_hand {
                let version = app.package_info().version.to_string();
                tell(app, t.up_to_date.to_owned(), answer((t.up_to_date_text)(&version), rehearsal, &address));
            }
            return;
        }
        Err(error) => {
            eprintln!("nacho: no check for updates: {error}");
            let (_, by_hand) = finish(app, |_| ());
            if by_hand {
                tell(app, t.check_failed.to_owned(), answer(t.check_failed_text.to_owned(), rehearsal, &address));
            }
            return;
        }
    };
    let version = update.version.clone();
    // The package of this version is here already: found again by a later check, or by the one that follows a
    // second "Restart now" while the first installs (`restart`). There is nothing new to say.
    if before == State::Ready(version.clone()) {
        finish(app, |_| ());
        return;
    }
    if let Some(mut updates) = updates(app) {
        // The releases name another version than the one that was ready: its package goes, as in `after_no_package`.
        updates.package = None;
        updates.state = State::Downloading(version.clone());
    }
    refresh(app);
    match fetch(update).await {
        Ok(package) => {
            let (_, by_hand) = finish(app, |updates| {
                updates.package = Some(package);
                updates.state = State::Ready(version);
            });
            announce(app, by_hand);
        }
        // A wrong signature ends here as well: the package is dropped. Nothing is ready then, and the next check
        // tries again.
        Err(error) => {
            eprintln!("nacho: update {version} not downloaded: {error}");
            let (_, by_hand) = finish(app, |updates| updates.state = State::Current);
            if by_hand {
                tell(app, t.download_failed.to_owned(), t.download_failed_text.to_owned());
            }
        }
    }
}

/// What a check by hand says when it found nothing or failed, with the address it asked while a rehearsal is on
/// (`REHEARSAL`). An app that did not take the tag asks the latest release, finds itself up to date and would look
/// like a rehearsal that worked, and the app of a release has no standard error output on Windows to say so.
fn answer(text: String, rehearsal: bool, address: &Url) -> String {
    if rehearsal { format!("{text}\n\n{address}") } else { text }
}

/// A check that answered and found no package to download, only a higher `version` or nothing: the state follows what
/// the releases say now, and a package that was ready goes. So a release that was taken back, by making the one before
/// it the latest again (README, "Release"), leaves an app with its next check; until then an app that has it ready
/// still installs it. True if a version is left to tell about.
fn after_no_package(updates: &mut Updates, version: Option<String>) -> bool {
    updates.package = None;
    updates.state = version.map_or(State::Current, State::Available);
    updates.state != State::Current
}

/// A check wants to start: false while one runs already, which then answers the person if they asked for this one.
fn begin(updates: &mut Updates, by_hand: bool) -> bool {
    if updates.busy {
        updates.by_hand |= by_hand;
        return false;
    }
    updates.busy = true;
    updates.by_hand = by_hand;
    true
}

/// A check ends. True if the person waits for its answer: they asked for this check or, while it ran, for another
/// one.
fn end(updates: &mut Updates) -> bool {
    updates.busy = false;
    std::mem::take(&mut updates.by_hand)
}

/// Ends a check: `change` notes what it came to, and the menu follows. With it, whether the person waits for the
/// answer (`end`), in the same hold of the lock, or a question in between would be lost.
fn finish<T>(app: &AppHandle, change: impl FnOnce(&mut Updates) -> T) -> (T, bool)
where
    T: Default,
{
    let result = updates(app)
        .map(|mut updates| {
            let by_hand = end(&mut updates);
            (change(&mut updates), by_hand)
        })
        .unwrap_or_default();
    refresh(app);
    result
}

/// Asks `latest.json` for a higher version. The plugin reads the entry of this kind of installation
/// (`darwin-aarch64-app`, `windows-x86_64-nsis`, `linux-x86_64-appimage`), which `latest.json` has only for packages
/// that install themselves; for any other it reports an error without the version, so the comparison notes it.
async fn find(app: &AppHandle, address: Url) -> tauri_plugin_updater::Result<Found> {
    let higher = Arc::new(Mutex::new(None::<String>));
    let seen = Arc::clone(&higher);
    let apart = updates(app).map(|updates| Arc::clone(&updates.apart)).unwrap_or_default();
    let whole = app.clone();
    let updater = app
        .updater_builder()
        .endpoints(vec![address])?
        .timeout(CHECK_TIMEOUT)
        // On Windows the plugin runs this before it starts the installer and ends the process. It is the plugin's own
        // hook, which takes the tray, the windows and the lock of the single start away, with a note that it ran: if
        // the installer does not start after it, the app is no longer whole (`restart`).
        .on_before_exit(move || {
            apart.store(true, Ordering::SeqCst);
            whole.cleanup_before_exit();
        })
        // Only a higher version counts, as without a comparison of the app's own: there is no downgrade.
        .version_comparator(move |current, release| {
            let newer = release.version > current;
            if newer {
                *seen.lock().unwrap_or_else(PoisonError::into_inner) = Some(release.version.to_string());
            }
            newer
        })
        .build()?;
    match updater.check().await {
        Ok(Some(update)) if installs_itself(bundle_type()) => Ok(Found::Package(Box::new(update))),
        Ok(Some(update)) => Ok(Found::Version(update.version)),
        Ok(None) => Ok(Found::Nothing),
        Err(error) => {
            let version = higher.lock().unwrap_or_else(PoisonError::into_inner).take();
            match (error, version) {
                (
                    tauri_plugin_updater::Error::TargetNotFound(_) | tauri_plugin_updater::Error::TargetsNotFound(_),
                    Some(version),
                ) => Ok(Found::Version(version)),
                (error, _) => Err(error),
            }
        }
    }
}

/// Downloads the package; the plugin returns it only with a signature of the key in tauri.conf.json.
async fn fetch(mut update: Update) -> tauri_plugin_updater::Result<Package> {
    update.timeout = Some(DOWNLOAD_TIMEOUT);
    let bytes = update.download(|_, _| {}, || {}).await?;
    Ok(Package { update, bytes })
}

/// Says what a check found: with a question if the person asked or sits in front of the window, otherwise, for a
/// package that is ready, with a notification; its click brings the window, and with it the question.
fn announce(app: &AppHandle, by_hand: bool) {
    if ask(app, if by_hand { Because::ByHand } else { Because::Found }) {
        return;
    }
    let ready = updates(app).and_then(|updates| match &updates.state {
        State::Ready(version) if updates.asked.as_ref() != Some(version) => Some(version.clone()),
        _ => None,
    });
    if let Some(version) = ready {
        let t = texts();
        let shown = app
            .notification()
            .builder()
            .title((t.update_ready)(&version))
            .body(t.update_ready_notification)
            .extra(NOTIFICATION, version)
            .show();
        if let Err(error) = shown {
            eprintln!("nacho: no notification about the update: {error}");
        }
    }
}

/// Asks the question that is due; true if one is on the screen now.
fn ask(app: &AppHandle, because: Because) -> bool {
    if app.try_state::<Mutex<Updates>>().is_none() {
        return false;
    }
    let told = shell::told_of_update(app);
    let in_front = match because {
        Because::ByHand | Because::InFront => true,
        Because::Found => shell::attended(app),
    };
    let Some(question) = updates(app).and_then(|mut updates| {
        if updates.asking || !in_front {
            return None;
        }
        // An installation that failed comes first: the person waits for a new version that is not there.
        let question = match (updates.unsaid.take(), because) {
            (Some(version), _) => Question::NotInstalled(version),
            (None, Because::ByHand) => due(&updates.state, None, None, true)?,
            (None, _) => due(&updates.state, updates.asked.as_deref(), told.as_deref(), true)?,
        };
        updates.asking = true;
        if let Question::Restart(version) = &question {
            updates.asked = Some(version.clone());
        }
        Some(question)
    }) else {
        return false;
    };
    let t = texts();
    let answered = app.clone();
    match question {
        Question::Restart(version) => choose(
            app,
            (t.update_ready)(&version),
            t.update_ready_text.to_owned(),
            t.restart_now,
            t.later,
            move |restart_now| {
                asked(&answered);
                if restart_now {
                    restart(&answered);
                }
            },
        ),
        Question::Page(version) => {
            shell::note_told_of_update(app, &version);
            choose(
                app,
                (t.update_exists)(&version),
                t.update_exists_text.to_owned(),
                t.open_release_page,
                t.later,
                move |open| {
                    asked(&answered);
                    if open {
                        open_release_page(&answered);
                    }
                },
            );
        }
        Question::NotInstalled(version) => choose(
            app,
            t.install_failed.to_owned(),
            (t.install_failed_text)(&version),
            t.open_release_page,
            t.later,
            move |open| {
                asked(&answered);
                if open {
                    open_release_page(&answered);
                }
            },
        ),
    }
    true
}

/// The question is answered.
fn asked(app: &AppHandle) {
    if let Some(mut updates) = updates(app) {
        updates.asking = false;
    }
}

/// Installs the package and starts the app again. The settings note the version first: the start that follows shows
/// the window if it is that version, and says that the installation failed if it is not (src/shell.rs, setup). On
/// Windows the plugin starts the installer and ends the process, and the installer starts the app; elsewhere the app
/// is replaced where it lies and restarts itself. Never on the main thread: installing waits for it where macOS asks
/// for an administrator.
fn restart(app: &AppHandle) {
    let Some((package, apart)) =
        updates(app).and_then(|mut updates| Some((updates.package.take()?, Arc::clone(&updates.apart))))
    else {
        // The package went while the question waited for its answer (`after_no_package`), or a restart is under way
        // already. The person chose something and gets an answer: a check says what the releases name now, the
        // one that runs already if there is one, and it says nothing where the version is the one being installed.
        let app = app.clone();
        tauri::async_runtime::spawn(async move { look(&app, true).await });
        return;
    };
    let version = package.update.version.clone();
    shell::restarts_into(app, Some(&version));
    // Verifies the signature once more before anything is replaced.
    let Err(error) = package.update.install(&package.bytes) else {
        app.restart();
    };
    // The app on a read-only volume or in a folder the person may not write to, an administrator's question that was
    // cancelled, an installer that did not start: the release page has the package.
    eprintln!("nacho: update {version} not installed: {error}");
    // On Windows the app is taken apart by now (`find`), and Tauri allows nothing after that but to end: only a new
    // start makes it whole again. It finds the note above and says what happened.
    if apart.load(Ordering::SeqCst) {
        app.restart();
    }
    shell::restarts_into(app, None);
    shell::note_told_of_update(app, &version);
    if let Some(mut updates) = updates(app) {
        updates.failed = Some(version.clone());
        updates.unsaid = Some(version.clone());
        updates.state = State::Available(version);
    }
    refresh(app);
    // The person asked for the restart a moment ago: the answer comes at once, wherever the window is.
    ask(app, Because::ByHand);
}

fn open_release_page(app: &AppHandle) {
    if let Some(page) = updates(app).map(|updates| release_page(&updates.address)) {
        shell::open_in_browser(app, &page);
    }
}

fn refresh(app: &AppHandle) {
    if let Some(entry) = updates(app).map(|updates| entry(&updates.state, updates.busy, texts())) {
        menu::show_update(app, &entry);
    }
}

/// A notice with one button.
fn tell(app: &AppHandle, title: String, text: String) {
    dialog(app, title, text, rfd::MessageButtons::Ok, |_| ());
}

/// A question with two buttons; `then` gets true for the first.
fn choose(app: &AppHandle, title: String, text: String, yes: &str, no: &str, then: impl FnOnce(bool) + Send + 'static) {
    dialog(app, title, text, rfd::MessageButtons::OkCancelCustom(yes.to_owned(), no.to_owned()), then);
}

/// The system's dialog, over the window of the app that is on the screen. It does not block: it starts on the main thread,
/// and a thread of its own waits for the answer, as Tauri's dialog plugin does with the same library. If it cannot
/// start, the answer is no.
fn dialog(
    app: &AppHandle,
    title: String,
    text: String,
    buttons: rfd::MessageButtons,
    then: impl FnOnce(bool) + Send + 'static,
) {
    let parent = shell::shown_window(app);
    let first = match &buttons {
        rfd::MessageButtons::OkCustom(first) | rfd::MessageButtons::OkCancelCustom(first, _) => Some(first.clone()),
        _ => None,
    };
    let then = Arc::new(Mutex::new(Some(then)));
    let answer = Arc::clone(&then);
    let started = app.run_on_main_thread(move || {
        let mut dialog = rfd::AsyncMessageDialog::new()
            .set_level(rfd::MessageLevel::Info)
            .set_title(title)
            .set_description(text)
            .set_buttons(buttons);
        if let Some(parent) = &parent {
            dialog = dialog.set_parent(parent);
        }
        let shown = dialog.show();
        std::thread::spawn(move || {
            // GTK answers a button of the app's own wording with "Ok" or "Cancel", the others with its text.
            let yes = match tauri::async_runtime::block_on(shown) {
                rfd::MessageDialogResult::Ok | rfd::MessageDialogResult::Yes => true,
                rfd::MessageDialogResult::Custom(text) => Some(text) == first,
                _ => false,
            };
            if let Some(then) = answer.lock().unwrap_or_else(PoisonError::into_inner).take() {
                then(yes);
            }
        });
    });
    if let Err(error) = started {
        eprintln!("nacho: no dialog about the update: {error}");
        if let Some(then) = then.lock().unwrap_or_else(PoisonError::into_inner).take() {
            then(false);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::texts::english;

    fn url(text: &str) -> Url {
        Url::parse(text).unwrap()
    }

    /// Installed apps trust this key alone (docs/specification.md 5.12). Without it the plugin does not start, and
    /// with it a build signs only when asked to (tauri.updates.conf.json): a local build needs no private key.
    #[test]
    fn the_configuration_names_the_key_of_the_updates() {
        use base64::Engine;

        let config: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let updater = &config["plugins"]["updater"];
        let key = updater["pubkey"].as_str().unwrap_or_default();
        let key = base64::engine::general_purpose::STANDARD.decode(key).unwrap_or_default();
        let key = String::from_utf8(key).unwrap_or_default();
        let mut lines = key.lines();
        assert!(
            lines.next().is_some_and(|comment| comment.starts_with("untrusted comment:")),
            "plugins.updater.pubkey is no public key of `tauri signer generate`"
        );
        // An Ed25519 key of minisign: two bytes for the algorithm, eight for the key's ID, 32 for the key.
        let line = lines.next().unwrap_or_default();
        let blob = base64::engine::general_purpose::STANDARD.decode(line).unwrap_or_default();
        assert_eq!((blob.len(), blob.get(..2)), (42, Some(&b"Ed"[..])));
        // This key and no other. Installed apps take nothing that another key signed: a new key takes a release in
        // between that this one signed and that knows the new one already (docs/specification.md 5.12).
        assert_eq!(line, "RWS5JCDXJJqn8nXelPtNZGBIm/JqenX+qK7/BUTFVGCMFgImuAEWRYIk", "the key of the updates changed");
        // The signature names the version it was made for: `latest.json` cannot pass an old package off as a new one.
        assert_eq!(updater["requireSignedVersion"], true);
        assert!(updater.get("endpoints").is_none(), "the build names the address (NACHO_DESKTOP_UPDATES)");
        assert!(config["bundle"].get("createUpdaterArtifacts").is_none());
        let updates: serde_json::Value = serde_json::from_str(include_str!("../tauri.updates.conf.json")).unwrap();
        assert_eq!(updates, serde_json::json!({ "bundle": { "createUpdaterArtifacts": true } }));
    }

    #[test]
    fn only_a_build_that_names_an_address_looks_for_updates() {
        assert_eq!(address(None), None);
        assert_eq!(address(Some("")), None);
        assert_eq!(address(Some("  ")), None);
        assert_eq!(address(Some("latest.json")), None);
        assert_eq!(address(Some("file:///tmp/latest.json")), None);
        assert_eq!(
            address(Some("https://github.com/u-nik/nacho-chat/releases/latest/download/latest.json")),
            Some(url("https://github.com/u-nik/nacho-chat/releases/latest/download/latest.json"))
        );
        // A rehearsal against a folder on the same machine, in a debug build only.
        assert_eq!(address(Some("http://127.0.0.1:8000/latest.json")).is_some(), cfg!(debug_assertions));
    }

    #[test]
    fn packages_of_the_system_do_not_install_themselves() {
        for bundle in [BundleType::App, BundleType::Dmg, BundleType::Nsis, BundleType::AppImage] {
            assert!(installs_itself(Some(bundle.clone())), "{bundle:?}");
        }
        for bundle in [BundleType::Msi, BundleType::Deb, BundleType::Rpm, BundleType::Pacman] {
            assert!(!installs_itself(Some(bundle.clone())), "{bundle:?}");
        }
        // A binary started from its folder.
        assert!(!installs_itself(None));
    }

    #[test]
    fn the_release_page_of_latest_json() {
        assert_eq!(
            release_page(&url("https://github.com/u-nik/nacho-chat/releases/latest/download/latest.json")),
            url("https://github.com/u-nik/nacho-chat/releases/latest")
        );
        assert_eq!(
            release_page(&url("https://github.com/u-nik/nacho-chat/releases/download/v1.5.0-rc.1/latest.json?x=1#y")),
            url("https://github.com/u-nik/nacho-chat/releases/tag/v1.5.0-rc.1")
        );
        assert_eq!(
            release_page(&url("https://updates.example.com/nacho/latest.json")),
            url("https://updates.example.com/nacho")
        );
        assert_eq!(release_page(&url("https://updates.example.com/latest.json")), url("https://updates.example.com/"));
        assert_eq!(release_page(&url("https://updates.example.com")), url("https://updates.example.com/"));
    }

    #[test]
    fn the_entry_follows_the_state() {
        let t = english();
        let version = || "1.5.0".to_owned();
        assert_eq!(entry(&State::Current, false, t), Entry { text: "Check for Updates…".into(), enabled: true });
        // While a check runs, a second one cannot start.
        assert_eq!(entry(&State::Current, true, t), Entry { text: "Check for Updates…".into(), enabled: false });
        assert_eq!(
            entry(&State::Downloading(version()), true, t),
            Entry { text: "Downloading Nacho 1.5.0…".into(), enabled: false }
        );
        // A restart stays possible while the app looks for a still newer version.
        for busy in [false, true] {
            assert_eq!(
                entry(&State::Ready(version()), busy, t),
                Entry { text: "Restart to Update to 1.5.0".into(), enabled: true }
            );
            assert_eq!(
                entry(&State::Available(version()), busy, t),
                Entry { text: "Nacho 1.5.0 Is Available…".into(), enabled: true }
            );
        }
    }

    /// A version as Tauri reads the app's own.
    fn version(text: &str) -> tauri::PackageInfo {
        tauri::PackageInfo {
            name: String::new(),
            version: text.parse().unwrap(),
            authors: "",
            description: "",
            crate_name: "",
        }
    }

    #[test]
    fn the_start_after_an_update_knows_what_became_of_it() {
        let own = version("1.5.0").version;
        assert_eq!(restarted(&own, None), None);
        assert_eq!(restarted(&own, Some("1.5.0")), Some(Restarted::Installed));
        // The installer did not start, failed or was cancelled: the app is still the old one.
        assert_eq!(restarted(&own, Some("1.6.0")), Some(Restarted::NotInstalled("1.6.0".into())));
        assert_eq!(restarted(&own, Some("1.5.1-rc.1")), Some(Restarted::NotInstalled("1.5.1-rc.1".into())));
        // Somebody installed a newer version by hand in between, or the note is no version.
        assert_eq!(restarted(&own, Some("1.4.0")), None);
        assert_eq!(restarted(&own, Some("1.5.0-rc.1")), None);
        assert_eq!(restarted(&own, Some("")), None);
        assert_eq!(restarted(&own, Some("latest")), None);
    }

    #[test]
    fn a_rehearsal_asks_another_release_of_the_same_repository() {
        let latest = url("https://github.com/u-nik/nacho-chat/releases/latest/download/latest.json");
        assert_eq!(
            of_release(&latest, "v1.5.0-rc.1"),
            Some(url("https://github.com/u-nik/nacho-chat/releases/download/v1.5.0-rc.1/latest.json"))
        );
        assert_eq!(
            of_release(&latest, "v1.5.0"),
            Some(url("https://github.com/u-nik/nacho-chat/releases/download/v1.5.0/latest.json"))
        );
        // Only the tag of a version: nothing that leads to another path, host or file.
        for tag in ["", "v", "1.5.0", "latest", "v1.5.0/../../x", "v1.5.0?x", "v1..5", "v1.5.0 ", "v1.5.0#x", "v1%2F5"]
        {
            assert_eq!(of_release(&latest, tag), None, "{tag:?}");
        }
        // Only for the address of the latest release: a build that asks elsewhere keeps asking there.
        assert_eq!(of_release(&url("https://updates.example.com/nacho/latest.json"), "v1.5.0"), None);
        assert_eq!(
            of_release(&url("https://github.com/u-nik/nacho-chat/releases/download/v1.4.0/latest.json"), "v1.5.0"),
            None
        );
    }

    #[test]
    fn a_rehearsal_says_where_it_asked() {
        let address = url("https://github.com/u-nik/nacho-chat/releases/download/v1.5.0-rc.1/latest.json");
        assert_eq!(
            answer("Nacho 1.4.0 is the latest version.".into(), false, &address),
            "Nacho 1.4.0 is the latest version."
        );
        assert_eq!(
            answer("Nacho 1.4.0 is the latest version.".into(), true, &address),
            "Nacho 1.4.0 is the latest version.\n\nhttps://github.com/u-nik/nacho-chat/releases/download/v1.5.0-rc.1/latest.json"
        );
    }

    fn updates_in(state: State) -> Updates {
        Updates {
            address: url("https://updates.example.com/latest.json"),
            state,
            busy: false,
            by_hand: false,
            package: None,
            asked: None,
            asking: false,
            failed: None,
            unsaid: None,
            apart: Arc::default(),
        }
    }

    #[test]
    fn a_check_that_runs_answers_the_person_who_asks_meanwhile() {
        let mut updates = updates_in(State::Current);
        // The app's own check: nobody waits for its answer.
        assert!(begin(&mut updates, false));
        assert!(updates.busy);
        assert!(!end(&mut updates));
        assert!(!updates.busy);
        // The person asks while it runs: no second check starts, and the one that runs answers.
        assert!(begin(&mut updates, false));
        assert!(!begin(&mut updates, true));
        assert!(!begin(&mut updates, false));
        assert!(end(&mut updates));
        // The check after it is the app's own again.
        assert!(begin(&mut updates, false));
        assert!(!end(&mut updates));
        // A check by hand stays one while the app's own check wants to start.
        assert!(begin(&mut updates, true));
        assert!(!begin(&mut updates, false));
        assert!(end(&mut updates));
        assert!(!updates.busy);
    }

    #[test]
    fn a_release_that_was_taken_back_is_offered_no_more() {
        let mut updates = updates_in(State::Ready("1.5.0".into()));
        updates.busy = true;
        updates.asked = Some("1.5.0".into());
        // The releases name nothing newer any more.
        assert!(!after_no_package(&mut updates, None));
        assert_eq!(updates.state, State::Current);
        // A higher version without a package for this installation: the one that was ready is not the latest.
        updates.state = State::Ready("1.5.0".into());
        assert!(after_no_package(&mut updates, Some("1.6.0".into())));
        assert_eq!(updates.state, State::Available("1.6.0".into()));
    }

    #[test]
    fn the_question_comes_once_per_version_and_only_in_front_of_the_window() {
        let ready = State::Ready("1.5.0".into());
        let restart = Some(Question::Restart("1.5.0".into()));
        assert_eq!(due(&ready, None, None, true), restart);
        // Behind the window, the question waits.
        assert_eq!(due(&ready, None, None, false), None);
        // "Later" asks no more for this version, and again for the next one.
        assert_eq!(due(&ready, Some("1.5.0"), None, true), None);
        assert_eq!(due(&ready, Some("1.4.0"), None, true), restart);
        // What the settings keep is about versions the app does not install: it does not silence a restart.
        assert_eq!(due(&ready, None, Some("1.5.0"), true), restart);

        let available = State::Available("1.5.0".into());
        let page = Some(Question::Page("1.5.0".into()));
        assert_eq!(due(&available, None, None, true), page);
        assert_eq!(due(&available, None, None, false), None);
        assert_eq!(due(&available, None, Some("1.5.0"), true), None);
        assert_eq!(due(&available, None, Some("1.4.0"), true), page);
        assert_eq!(due(&available, Some("1.5.0"), None, true), page);

        assert_eq!(due(&State::Current, None, None, true), None);
        assert_eq!(due(&State::Downloading("1.5.0".into()), None, None, true), None);
    }
}
