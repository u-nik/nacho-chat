//! The windows of the app and what happens between them (docs/specification.md 3.16):
//!
//! - the first-run screen (`start`, a page of the app) lists the installations and waits for a sign-in in the browser;
//! - the main window shows the installation the person chose last; closing it only hides it, so the page keeps its
//!   real-time connection, the number on the icon and the notifications;
//! - a viewer window shows a file the page opens in a new window.
//!
//! The lock on `Shell` is never held while the app calls into a window: a window may call back on the same thread.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Instant;

use serde::{Deserialize, Serialize};
use tauri::async_runtime::Sender;
use tauri::image::Image;
use tauri::ipc::CapabilityBuilder;
use tauri::utils::config::BackgroundThrottlingPolicy;
use tauri::webview::{Cookie, DownloadEvent, NewWindowResponse, PageLoadEvent, PermissionKind};
use tauri::{AppHandle, Manager, Webview, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_opener::OpenerExt;
use url::Url;

use crate::address::{self, same_origin};
use crate::check;
use crate::links::{self, DeepLink};
use crate::media;
use crate::menu;
use crate::policy::{Decision, NewWindow, Policy};
use crate::settings::{Installation, Settings};
use crate::signin::{self, Exchange, PendingSignIn};
use crate::texts;
use crate::update;

pub const START: &str = "start";
const MAIN_PREFIX: &str = "main-";
const VIEWER_PREFIX: &str = "viewer-";
/// The argument with which the operating system starts the app at login: it starts without a window.
pub const AUTOSTART_ARG: &str = "--autostart";
/// The address that a build for one installation opens without asking; empty in this repository's builds
/// (docs/specification.md 3.16).
const PRESET: Option<&str> = option_env!("NACHO_DESKTOP_ADDRESS");
const BRIDGE: &str = include_str!("bridge.js");

pub struct Shell {
    settings: Settings,
    settings_path: PathBuf,
    /// The label of the main window and the installation it shows, with what it may load.
    main: Option<Main>,
    pending: Option<PendingSignIn>,
    /// A sign-in the page of the main window still waits for: one it wanted while hidden, or one whose hour ran out.
    /// The app starts it when the person opens the app, and opens no browser by itself (register, return address).
    deferred: Option<(bool, String)>,
    /// An installation a `nacho://` link led to that the app does not know yet: the first-run screen offers it.
    offered: Option<Url>,
    windows: u32,
    /// What became of an update the run before started to install (src/update.rs).
    restarted: Option<update::Restarted>,
}

#[derive(Clone)]
struct Main {
    label: String,
    origin: Url,
    policy: Policy,
    /// The page's requests for microphone and camera that wait for the question on the screen (src/media.rs).
    asking: Vec<Sender<bool>>,
}

/// What becomes of a request of the page for microphone and camera (src/media.rs).
pub enum Media {
    /// The person has said yes before.
    Allowed,
    /// Nobody has said yes, and there is no window to ask over.
    Refused,
    /// The question is on the screen already.
    Asking,
    /// The person is asked now, for the window with this label and the installation on this host.
    Ask { label: String, host: String },
}

fn lock(app: &AppHandle) -> MutexGuard<'_, Shell> {
    app.state::<Mutex<Shell>>().inner().lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Whether the app is set up: a second start or a link may arrive before (src/main.rs).
fn ready(app: &AppHandle) -> bool {
    app.try_state::<Mutex<Shell>>().is_some()
}

impl Shell {
    /// The sign-in the app waits for. One whose hour has run out is dropped; its page still waits, so the next opening
    /// of the app starts it anew.
    fn pending(&mut self) -> Option<&mut PendingSignIn> {
        if let Some(expired) = self.pending.take_if(|pending| !pending.open(Instant::now())) {
            self.deferred = Some((expired.register, expired.return_to));
        }
        self.pending.as_mut()
    }

    /// The installation of the sign-in a redemption belongs to, while the app still waits for that sign-in.
    fn waiting_for(&mut self, exchange: &Exchange) -> Option<Url> {
        self.pending().filter(|pending| pending.is(exchange)).map(|pending| pending.origin.clone())
    }

    /// Ends the wait with the redemption; false if the wait for its sign-in has ended otherwise meanwhile: cancelled,
    /// the installation removed, another sign-in started.
    fn finish(&mut self, exchange: &Exchange) -> bool {
        if self.waiting_for(exchange).is_none() {
            return false;
        }
        self.pending = None;
        self.deferred = None;
        true
    }

    /// The installation goes: a sign-in there ends with it.
    fn end_sign_in_at(&mut self, origin: &Url) {
        if self.pending.as_ref().is_some_and(|pending| &pending.origin == origin) {
            self.pending = None;
        }
    }

    /// Whether a window may open what the web view asks for: only the main window, while it shows a page of its
    /// installation. Microphone and camera take the person's yes as well, the screen a system where the app offers it
    /// (`shares_screen`). Never a viewer, the first-run screen or an address from elsewhere, the file host's included.
    /// macOS does not ask the app about the screen (src/media.rs): there, the system's picker is what protects it.
    fn may_open(&self, kind: PermissionKind, label: &str, page: &Url, shares_screen: bool) -> bool {
        self.main.as_ref().filter(|main| main.label == label && same_origin(&main.origin, page)).is_some_and(|main| {
            match kind {
                PermissionKind::DisplayCapture => shares_screen,
                _ => self.settings.allows_media(&main.origin),
            }
        })
    }

    /// A request for microphone and camera of the page in the window `label`, which has to be the main window; `answered`
    /// gets the answer if the person is asked. Only over a window that is `shown`: a question about a closed one would
    /// come out of nowhere.
    fn request_media(&mut self, label: &str, shown: bool, answered: Sender<bool>) -> Media {
        let Some(main) = self.main.as_mut().filter(|main| main.label == label) else {
            return Media::Refused;
        };
        if self.settings.allows_media(&main.origin) {
            return Media::Allowed;
        }
        if !shown {
            return Media::Refused;
        }
        main.asking.push(answered);
        if main.asking.len() > 1 {
            return Media::Asking;
        }
        Media::Ask { label: main.label.clone(), host: Installation::new(&main.origin, None).host().to_owned() }
    }

    /// The person's answer to the question in the window `label`, and the requests that wait for it. One for a window
    /// that is gone counts for nothing: another installation may be on the screen by then.
    fn answer_media(&mut self, label: &str, yes: bool) -> Vec<Sender<bool>> {
        let Some(main) = self.main.as_mut().filter(|main| main.label == label) else {
            return Vec::new();
        };
        if yes {
            self.settings.allow_media(&main.origin);
        }
        std::mem::take(&mut main.asking)
    }

    fn save(&self) {
        if let Err(error) = self.settings.save(&self.settings_path) {
            eprintln!("nacho: settings not saved: {error}");
        }
    }

    fn next_label(&mut self, prefix: &str) -> String {
        self.windows += 1;
        format!("{prefix}{}", self.windows)
    }
}

/// Loads what the app remembers and opens the installation used last, or the first-run screen.
pub fn setup(app: &AppHandle) -> tauri::Result<()> {
    let settings_path = app.path().app_config_dir()?.join("settings.json");
    let mut settings = Settings::load(&settings_path);
    if settings.installations.is_empty()
        && let Some(preset) =
            PRESET.filter(|preset| !preset.is_empty()).and_then(|preset| address::origin_of(preset).ok())
    {
        settings.remember(Installation::new(&preset, None));
    }
    let current = settings.current().and_then(Installation::origin);
    // The run before started to install an update (src/update.rs, restart), and its note goes with this start. The
    // person asked for the restart in front of the window, so this start shows it, whether the app is the new version
    // or the installation failed, also where the system started the app hidden before (`--autostart`, which the
    // restart repeats).
    let into = settings.restarts_into.take();
    if into.is_some()
        && let Err(error) = settings.save(&settings_path)
    {
        eprintln!("nacho: settings not saved: {error}");
    }
    let restarted = update::restarted(&app.package_info().version, into.as_deref());
    let shown = restarted.is_some();
    app.manage(Mutex::new(Shell {
        settings,
        settings_path,
        main: None,
        pending: None,
        deferred: None,
        offered: None,
        windows: 0,
        restarted,
    }));
    let hidden = !shown && std::env::args().any(|arg| arg == AUTOSTART_ARG);
    match current {
        Some(origin) => open_main(app, &origin, None, !hidden),
        None => open_start(app),
    }
    Ok(())
}

/// Runs `work` outside the event handler that asks for it. Whatever may open a window goes through here from the
/// handlers of the menu, the tray, links and a second start: WebView2 deadlocks when a window is created in a
/// synchronous handler of the event loop.
pub fn soon(app: &AppHandle, work: impl FnOnce(&AppHandle) + Send + 'static) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move { work(&app) });
}

/// The main window, if there is one.
pub fn main_window(app: &AppHandle) -> Option<WebviewWindow> {
    let label = lock(app).main.as_ref()?.label.clone();
    app.get_webview_window(&label)
}

/// Whether the call comes from the page in the main window.
pub fn is_main(app: &AppHandle, label: &str) -> bool {
    lock(app).main.as_ref().is_some_and(|main| main.label == label)
}

/// Shows the installation in the main window, at `page` or where it was. Another installation gets a new window.
pub fn open_main(app: &AppHandle, origin: &Url, page: Option<Url>, show: bool) {
    let (installation, existing) = {
        let mut shell = lock(app);
        let installation = shell.settings.find(origin).cloned().unwrap_or_else(|| Installation::new(origin, None));
        shell.settings.remember(installation.clone());
        shell.save();
        // The person goes on with an installation: the offer of an unknown one from a link is over.
        if show {
            shell.offered = None;
        }
        let existing = shell.main.as_ref().filter(|main| &main.origin == origin).map(|main| main.label.clone());
        (installation, existing)
    };
    if let Some(window) = existing.and_then(|label| app.get_webview_window(&label)) {
        let (waiting, deferred) = {
            let mut shell = lock(app);
            let waiting = shell.pending().is_some();
            let deferred = if show && !waiting { shell.deferred.take() } else { None };
            (waiting, deferred)
        };
        // While the app waits for the sign-in, the page would only ask for another one: the waiting screen stays.
        if waiting && show {
            open_start(app);
            return;
        }
        // Without a page of its own, the window would show the page that waits for a sign-in: that starts now. A page
        // loads anew and asks for one itself if it needs it.
        if let (None, Some((register, return_to))) = (&page, deferred) {
            begin_sign_in(app, register, &return_to);
            return;
        }
        if let Some(page) = page {
            let _ = window.navigate(page);
        }
        if show {
            show_window(&window);
            if let Some(start) = app.get_webview_window(START) {
                let _ = start.hide();
            }
        }
        return;
    }
    // The number on the icon belonged to the installation before; it goes while its window is still there to take it
    // (src/shell.rs, set_badge).
    set_badge(app, 0);
    let (label, previous, zoom) = {
        let mut shell = lock(app);
        let label = shell.next_label(MAIN_PREFIX);
        let policy = Policy::new(origin.clone(), installation.file_origin());
        let previous =
            shell.main.replace(Main { label: label.clone(), origin: origin.clone(), policy, asking: Vec::new() });
        // A sign-in at the installation before ends with its window.
        if shell.pending.as_ref().is_some_and(|pending| &pending.origin != origin) {
            shell.pending = None;
        }
        shell.deferred = None;
        (label, previous, shell.settings.zoom)
    };
    if let Some(window) = previous.and_then(|previous| app.get_webview_window(&previous.label)) {
        let _ = window.destroy();
    }
    close_viewers(app);
    let capability = CapabilityBuilder::new(format!("installation-{label}"))
        .remote(format!("{}/*", origin.as_str().trim_end_matches('/')))
        .local(false)
        .window(&label)
        .permission("allow-desktop-badge")
        .permission("allow-desktop-notify")
        .permission("allow-desktop-media")
        // The notification plugin asks this on every page; the installation sends its notifications through the bridge.
        .permission("notification:allow-is-permission-granted");
    if let Err(error) = app.add_capability(capability) {
        eprintln!("nacho: bridge not granted: {error}");
    }
    let target = page.unwrap_or_else(|| origin.clone());
    let window = window_builder(app, &label, target)
        .inner_size(1200.0, 800.0)
        .min_inner_size(640.0, 480.0)
        .visible(show)
        // A hidden window keeps its page running: it holds the real-time connection that brings the number on the icon
        // and the notifications. WebKit would otherwise suspend it after a few minutes (macOS 14 and later); for the
        // other web views, the bridge holds a lock (src/bridge.js).
        .background_throttling(BackgroundThrottlingPolicy::Disabled)
        .initialization_script(bridge(origin, &media::named()))
        .build();
    match window {
        Ok(window) => {
            let _ = window.set_zoom(zoom);
            if show {
                show_window(&window);
            }
        }
        Err(error) => eprintln!("nacho: window not opened: {error}"),
    }
    if let Some(start) = app.get_webview_window(START)
        && show
    {
        let _ = start.hide();
    }
    refresh_file_origin(app, origin.clone());
}

/// The script of the bridge for the page of an installation, with what it may offer clips, calls and sharing with.
fn bridge(origin: &Url, media: &[&str]) -> String {
    BRIDGE
        .replace("__NACHO_ORIGIN__", &serde_json::json!(origin.as_str().trim_end_matches('/')).to_string())
        .replace("__NACHO_MEDIA__", &serde_json::json!(media).to_string())
}

/// The file host may have changed since the installation was added: the app asks again in the background.
fn refresh_file_origin(app: &AppHandle, origin: Url) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let Some(file_origin) = check::file_origin_of(&origin).await else {
            return;
        };
        let mut shell = lock(&app);
        if let Some(main) = shell.main.as_mut().filter(|main| main.origin == origin) {
            main.policy = Policy::new(origin.clone(), Some(file_origin.clone()));
        }
        if shell.settings.set_file_origin(&origin, &file_origin) {
            shell.save();
        }
    });
}

/// A window onto the installation: the main window or a viewer, with the same rules for what it loads.
fn window_builder<'a>(app: &'a AppHandle, label: &'a str, url: Url) -> WebviewWindowBuilder<'a, tauri::Wry, AppHandle> {
    let navigating = app.clone();
    let opening = app.clone();
    let downloading = app.clone();
    let asked = app.clone();
    WebviewWindowBuilder::new(app, label, WebviewUrl::External(url))
        .title("Nacho")
        .on_permission_request(move |webview, kind| media::answer(kind, may_open(&asked, &webview, kind)))
        .on_navigation(move |url| navigation(&navigating, url))
        .on_new_window(move |url, _| {
            new_window(&opening, url);
            NewWindowResponse::Deny
        })
        .on_download(move |_, event| may_download(&downloading, &event))
        .on_document_title_changed(|window, title| {
            let _ = window.set_title(if title.trim().is_empty() { "Nacho" } else { &title });
        })
        // The page takes what is dragged and dropped itself: conversations into groups, links to another place, files
        // onto the composer. Tauri's own handler, whose events the app does not use, would keep all of it from the page
        // on macOS and Windows.
        .disable_drag_drop_handler()
}

fn policy(app: &AppHandle) -> Option<Policy> {
    lock(app).main.as_ref().map(|main| main.policy.clone())
}

/// Whether the web view saves a download; the answer counts only for its request (src/policy.rs, may_download).
fn may_download(app: &AppHandle, event: &DownloadEvent<'_>) -> bool {
    match event {
        DownloadEvent::Requested { url, .. } => policy(app).is_some_and(|policy| policy.may_download(url)),
        _ => true,
    }
}

fn navigation(app: &AppHandle, url: &Url) -> bool {
    let decision = policy(app).map_or(Decision::Ignore, |policy| policy.decide(url));
    act(app, decision, url)
}

fn new_window(app: &AppHandle, url: Url) {
    let Some(policy) = policy(app) else {
        return;
    };
    match policy.new_window(&url) {
        NewWindow::Main => {
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                if let Some(window) = main_window(&app) {
                    let _ = window.navigate(url);
                    show_window(&window);
                }
            });
        }
        NewWindow::Viewer => {
            let app = app.clone();
            tauri::async_runtime::spawn(async move { open_viewer(&app, url) });
        }
        NewWindow::Elsewhere(decision) => {
            act(app, decision, &url);
        }
    }
}

/// Carries out a decision of the policy; true if the window loads the address.
fn act(app: &AppHandle, decision: Decision, url: &Url) -> bool {
    match decision {
        Decision::Load => true,
        Decision::SignIn { register, return_to } => {
            let app = app.clone();
            tauri::async_runtime::spawn(async move { start_sign_in(&app, register, &return_to) });
            false
        }
        Decision::Browser => {
            open_in_browser(app, url);
            false
        }
        Decision::DeepLink => {
            let app = app.clone();
            let link = url.to_string();
            tauri::async_runtime::spawn(async move { follow(&app, &link) });
            false
        }
        Decision::Ignore => false,
    }
}

pub fn open_in_browser(app: &AppHandle, url: &Url) {
    if let Err(error) = app.opener().open_url(url.as_str(), None::<&str>) {
        eprintln!("nacho: browser not opened: {error}");
    }
}

/// A file in a window of its own. A file the web view cannot show is saved to the downloads instead, and the empty
/// window closes again.
fn open_viewer(app: &AppHandle, url: Url) {
    let label = lock(app).next_label(VIEWER_PREFIX);
    let shown = Arc::new(AtomicBool::new(false));
    let loaded = Arc::clone(&shown);
    let zoom = lock(app).settings.zoom;
    let downloading = app.clone();
    let window = window_builder(app, &label, url)
        .inner_size(960.0, 720.0)
        .on_page_load(move |_, payload| {
            if payload.event() == PageLoadEvent::Finished {
                loaded.store(true, Ordering::Relaxed);
            }
        })
        // In place of the builder's: the same check, and a window that stood only for the download goes with it, done
        // or refused.
        .on_download(move |webview, event| {
            let allowed = may_download(&downloading, &event);
            let over = !allowed || matches!(event, DownloadEvent::Finished { .. });
            if over && !shown.load(Ordering::Relaxed) {
                let _ = webview.window().close();
            }
            allowed
        })
        .build();
    match window {
        Ok(window) => {
            let _ = window.set_zoom(zoom);
        }
        Err(error) => eprintln!("nacho: viewer not opened: {error}"),
    }
}

fn close_viewers(app: &AppHandle) {
    for (label, window) in app.webview_windows() {
        if label.starts_with(VIEWER_PREFIX) {
            let _ = window.destroy();
        }
    }
}

/// The first-run screen, for the list of installations or the sign-in in the browser.
pub fn open_start(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(START) {
        let _ = window.eval("window.nachoStart?.refresh()");
        show_window(&window);
        return;
    }
    let browsing = app.clone();
    let window = WebviewWindowBuilder::new(app, START, WebviewUrl::App("index.html".into()))
        .title("Nacho")
        .inner_size(560.0, 680.0)
        .min_inner_size(420.0, 520.0)
        .center()
        .on_navigation(move |url| {
            let local = url.scheme() == "tauri" || url.host_str() == Some("tauri.localhost");
            if !local && matches!(url.scheme(), "http" | "https") {
                open_in_browser(&browsing, url);
            }
            local
        })
        .initialization_script(texts::start_script())
        .on_permission_request(|_, kind| media::answer(kind, false))
        .build();
    match window {
        Ok(window) => show_window(&window),
        Err(error) => eprintln!("nacho: first-run screen not opened: {error}"),
    }
}

/// The first-run screen is closing: a sign-in it waited for ends with it, also one whose hour has run out.
pub fn start_closed(app: &AppHandle) {
    let waiting = lock(app).pending.is_some();
    if waiting {
        cancel_sign_in(app);
    }
}

pub fn show_window(window: &WebviewWindow) {
    let _ = window.show();
    let _ = window.unminimize();
    let _ = window.set_focus();
}

/// Brings the app to the front: the sign-in it waits for or one the page wanted while hidden, the main window, or the
/// first-run screen.
pub fn show_main(app: &AppHandle) {
    if !ready(app) {
        return;
    }
    let (pending, deferred, current) = {
        let mut shell = lock(app);
        let pending = shell.pending().is_some();
        let deferred = shell.deferred.take();
        (pending, deferred, shell.settings.current().and_then(Installation::origin))
    };
    if pending {
        open_start(app);
    } else if let Some((register, return_to)) = deferred {
        begin_sign_in(app, register, &return_to);
    } else if let Some(window) = main_window(app) {
        show_window(&window);
    } else if let Some(origin) = current {
        open_main(app, &origin, None, true);
    } else {
        open_start(app);
    }
}

/// The page of the main window wants to sign in: the system browser does it, and the app waits for its link. While the
/// window is hidden (started at login, or closed), the app waits for the person to open it.
pub fn start_sign_in(app: &AppHandle, register: bool, return_to: &str) {
    let Some(window) = main_window(app) else {
        return;
    };
    if !window.is_visible().unwrap_or(false) {
        lock(app).deferred = Some((register, return_to.to_owned()));
        return;
    }
    begin_sign_in(app, register, return_to);
}

/// Starts the sign-in in the system browser and waits for its link, with the main window hidden.
fn begin_sign_in(app: &AppHandle, register: bool, return_to: &str) {
    let Some(origin) = lock(app).main.as_ref().map(|main| main.origin.clone()) else {
        return;
    };
    let pending = match PendingSignIn::new(origin, register, return_to) {
        Ok(pending) => pending,
        Err(error) => {
            eprintln!("nacho: no randomness for the sign-in: {error}");
            return;
        }
    };
    let url = pending.browser_url();
    {
        let mut shell = lock(app);
        shell.pending = Some(pending);
        shell.deferred = None;
    }
    open_in_browser(app, &url);
    if let Some(window) = main_window(app) {
        let _ = window.hide();
    }
    open_start(app);
}

/// Opens the browser for the sign-in the app waits for once more; one whose hour has run out starts anew.
pub fn retry_sign_in(app: &AppHandle) {
    let (url, deferred) = {
        let mut shell = lock(app);
        let url = shell.pending().map(|pending| {
            pending.failed = false;
            pending.browser_url()
        });
        let deferred = if url.is_none() { shell.deferred.take() } else { None };
        (url, deferred)
    };
    if let Some(url) = url {
        open_in_browser(app, &url);
    } else if let Some((register, return_to)) = deferred {
        begin_sign_in(app, register, &return_to);
    }
}

/// Stops waiting for the sign-in; the window of the installation goes with it.
pub fn cancel_sign_in(app: &AppHandle) {
    lock(app).pending = None;
    close_main(app);
}

/// Closes the main window, and its viewers. The number on the icon goes first, while the window is there to take it.
fn close_main(app: &AppHandle) {
    set_badge(app, 0);
    let window = {
        let mut shell = lock(app);
        shell.deferred = None;
        shell.main.take().and_then(|main| app.get_webview_window(&main.label))
    };
    if let Some(window) = window {
        let _ = window.destroy();
    }
    close_viewers(app);
}

/// Follows a `nacho://` link from the operating system or a page.
pub fn follow(app: &AppHandle, link: &str) {
    if !ready(app) {
        return;
    }
    match links::parse(link) {
        Some(DeepLink::SignIn { origin, code, state }) => {
            let exchange =
                lock(app).pending().and_then(|pending| pending.accept(&origin, &code, &state, Instant::now()));
            match exchange {
                Some(exchange) => {
                    let app = app.clone();
                    tauri::async_runtime::spawn(async move { redeem(&app, exchange).await });
                }
                // A link of an earlier sign-in, or of one the app did not start: the app only comes to the front.
                None => show_main(app),
            }
        }
        Some(DeepLink::Page { origin, page }) => {
            let known = lock(app).settings.find(&origin).is_some();
            if known {
                open_main(app, &origin, Some(page), true);
            } else {
                lock(app).offered = Some(origin);
                open_start(app);
            }
        }
        None => show_main(app),
    }
}

/// Redeems the code of the sign-in the app waits for and signs its web view in with the session; the main window then
/// shows where the page wanted to go. If the installation refuses the code, the app keeps waiting, and the person
/// confirms once more. Not on the main thread: the cookie store of WebView2 would block it.
async fn redeem(app: &AppHandle, exchange: Exchange) {
    let cookie = check::redeem(&exchange).await.and_then(|cookie| signin::session_cookie(&cookie, &exchange.url));
    // The person may have cancelled, or started another sign-in, in the meantime.
    let Some(origin) = lock(app).waiting_for(&exchange) else {
        return;
    };
    let shows_origin = lock(app).main.as_ref().is_some_and(|main| main.origin == origin);
    let window = main_window(app).filter(|_| shows_origin);
    let taken = match (&window, cookie) {
        (Some(window), Some(cookie)) => take_session(window, &origin, cookie),
        _ => None,
    };
    let (Some(window), Some((name, value))) = (window, taken) else {
        if let Some(pending) = lock(app).pending().filter(|pending| pending.is(&exchange)) {
            pending.failed = true;
        }
        if let Some(start) = app.get_webview_window(START) {
            let _ = start.eval("window.nachoStart?.refresh()");
        }
        return;
    };
    // Taking the session waits for the main thread: the person may have cancelled meanwhile, removed the installation
    // or started another sign-in. The session then leaves the web view again.
    if !lock(app).finish(&exchange) {
        drop_session(app, &origin, &name, &value);
        return;
    }
    let _ = window.navigate(exchange.page);
    show_window(&window);
    if let Some(start) = app.get_webview_window(START) {
        let _ = start.destroy();
    }
}

/// Puts the session cookie into the web view's store; its name and value if the web view kept it. Tauri only hands it
/// over and reports nothing if the web view refuses it, so the app reads back what the web view would send to the
/// installation: the question runs after the change on the same thread.
fn take_session(window: &WebviewWindow, origin: &Url, cookie: Cookie<'static>) -> Option<(String, String)> {
    let (name, value) = (cookie.name().to_owned(), cookie.value().to_owned());
    if let Err(error) = window.set_cookie(cookie) {
        eprintln!("nacho: session not taken over: {error}");
        return None;
    }
    let taken = installation_cookies(window, origin)
        .is_ok_and(|cookies| cookies.iter().any(|cookie| cookie.name() == name && cookie.value() == value));
    if !taken {
        eprintln!("nacho: the web view did not keep the session");
        return None;
    }
    Some((name, value))
}

/// Takes a session out of the web view again whose sign-in ended while the web view took it over. By its value: the
/// session of a later sign-in stays.
fn drop_session(app: &AppHandle, origin: &Url, name: &str, value: &str) {
    let Some(window) = cookie_window(app) else {
        eprintln!("nacho: the session of an ended sign-in at {origin} stays in the web view");
        return;
    };
    match installation_cookies(&window, origin) {
        Ok(cookies) => {
            for cookie in cookies.into_iter().filter(|cookie| cookie.name() == name && cookie.value() == value) {
                let _ = window.delete_cookie(cookie);
            }
        }
        Err(error) => eprintln!("nacho: the session of an ended sign-in at {origin} stays in the web view: {error}"),
    }
}

/// A window to reach the web views' common cookie store through: the first-run screen, or the main window. Not one
/// being destroyed: it answers no question about cookies.
fn cookie_window(app: &AppHandle) -> Option<WebviewWindow> {
    app.get_webview_window(START).or_else(|| main_window(app))
}

/// The cookies the web view sends to an installation. wry on macOS compares the domain name of the address and finds
/// nothing at an installation under an IP address; there the app looks through all cookies for the host, as the store
/// names it (src/signin.rs, cookie_host). Not everywhere: on Linux that question needs WebKitGTK 2.42.
fn installation_cookies(window: &WebviewWindow, origin: &Url) -> tauri::Result<Vec<Cookie<'static>>> {
    #[cfg(target_os = "macos")]
    if origin.domain().is_none() {
        let host = signin::cookie_host(origin).unwrap_or_default();
        return Ok(window
            .cookies()?
            .into_iter()
            .filter(|cookie| cookie.domain().is_some_and(|domain| domain.eq_ignore_ascii_case(&host)))
            .collect());
    }
    window.cookies_for_url(origin.clone())
}

/// Hands a request to the page in the main window (apps/web/src/lib/desktop-protocol.ts, DesktopRequest).
pub fn deliver(app: &AppHandle, request: &serde_json::Value) {
    if let Some(window) = main_window(app) {
        let _ = window.eval(format!("window.__nachoDesktopDeliver?.({request})"));
    }
}

/// The person has closed the main window. Its page goes on unseen and must not hold on to microphone, camera and screen:
/// it leaves a call and ends a recording (apps/web/src/lib/desktop-protocol.ts).
pub fn closed(app: &AppHandle) {
    deliver(app, &serde_json::json!({ "type": "closed" }));
}

/// Whether the web view may open what it asks for now (src/media.rs, answer).
fn may_open(app: &AppHandle, webview: &Webview, kind: PermissionKind) -> bool {
    // Before the lock: the question goes through the main thread.
    let Ok(page) = webview.url() else {
        return false;
    };
    lock(app).may_open(kind, webview.label(), &page, media::shares_screen())
}

/// A request of the page in the window `label` for microphone and camera (src/media.rs, request).
pub fn request_media(app: &AppHandle, label: &str, answered: Sender<bool>) -> Media {
    // Before the lock: the question goes through the main thread.
    let shown = main_window(app).is_some_and(|window| window.is_visible().unwrap_or(false));
    lock(app).request_media(label, shown, answered)
}

/// The person's answer to the question about microphone and camera in the window `label` (src/media.rs).
pub fn answer_media(app: &AppHandle, label: &str, yes: bool) {
    let waiting = {
        let mut shell = lock(app);
        let waiting = shell.answer_media(label, yes);
        if yes {
            shell.save();
        }
        waiting
    };
    for answered in waiting {
        let _ = answered.try_send(yes);
    }
}

/// The number on the app's icon and in the tray; 0 removes it. macOS and Linux have one number for the whole app, which
/// any window sets; Windows puts it on the taskbar button of the main window, which takes it along when it closes.
pub fn set_badge(app: &AppHandle, count: i64) {
    let count = count.max(0);
    #[cfg(not(windows))]
    if let Some(window) = main_window(app).or_else(|| app.webview_windows().into_values().next()) {
        let _ = window.set_badge_count((count > 0).then_some(count));
    }
    // Windows has no number on the taskbar button, only a small picture over it.
    #[cfg(windows)]
    if let Some(window) = main_window(app) {
        let _ = window.set_overlay_icon((count > 0).then(overlay_dot));
    }
    menu::refresh_tray(app, count);
}

/// A dot in the accent color for the taskbar button of Windows.
#[cfg_attr(not(windows), allow(dead_code))]
fn overlay_dot() -> Image<'static> {
    const SIZE: u32 = 16;
    let mut rgba = Vec::with_capacity((SIZE * SIZE * 4) as usize);
    let center = (SIZE as f32 - 1.0) / 2.0;
    for y in 0..SIZE {
        for x in 0..SIZE {
            let distance = ((x as f32 - center).powi(2) + (y as f32 - center).powi(2)).sqrt();
            let alpha = (center + 0.5 - distance).clamp(0.0, 1.0);
            // The accent of DESIGN.md, oklch(0.8 0.155 78), in sRGB.
            rgba.extend_from_slice(&[0xf0, 0xb2, 0x3e, (alpha * 255.0) as u8]);
        }
    }
    Image::new_owned(rgba, SIZE, SIZE)
}

/// A notification the page asks for (apps/web/src/lib/desktop-protocol.ts, DesktopNotice).
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Notice {
    title: String,
    body: String,
    space_id: String,
    conversation_id: String,
    message_id: String,
}

const MAX_TITLE: usize = 200;
const MAX_BODY: usize = 1000;

/// Shows the notification unless the person sits in front of the main window; true if it was shown.
pub fn notify(app: &AppHandle, notice: Notice) -> bool {
    let ids = [&notice.space_id, &notice.conversation_id, &notice.message_id];
    if !ids.iter().all(|id| is_id(id)) {
        return false;
    }
    if main_window(app).is_none() || watching(app) {
        return false;
    }
    let Some(origin) = lock(app).main.as_ref().map(|main| main.origin.to_string()) else {
        return false;
    };
    app.notification()
        .builder()
        .title(shorten(&notice.title, MAX_TITLE))
        .body(shorten(&notice.body, MAX_BODY))
        .extra("origin", origin)
        .extra("spaceId", notice.space_id)
        .extra("conversationId", notice.conversation_id)
        .extra("messageId", notice.message_id)
        .show()
        .is_ok()
}

/// Whether the person sits in front of the main window.
pub fn watching(app: &AppHandle) -> bool {
    main_window(app).is_some_and(|window| {
        window.is_visible().unwrap_or(false)
            && window.is_focused().unwrap_or(false)
            && !window.is_minimized().unwrap_or(false)
    })
}

/// The window of the app that is on the screen, the main window or the first-run screen: the one with the focus, or
/// else the first that is shown. A dialog of the app goes over it (src/dialog.rs).
pub fn shown_window(app: &AppHandle) -> Option<WebviewWindow> {
    let shown: Vec<WebviewWindow> = [main_window(app), app.get_webview_window(START)]
        .into_iter()
        .flatten()
        .filter(|window| window.is_visible().unwrap_or(false) && !window.is_minimized().unwrap_or(false))
        .collect();
    let focused = shown.iter().position(|window| window.is_focused().unwrap_or(false)).unwrap_or(0);
    shown.into_iter().nth(focused)
}

/// Whether the person sits in front of the app: the main window or the first-run screen has the focus.
pub fn attended(app: &AppHandle) -> bool {
    shown_window(app).is_some_and(|window| window.is_focused().unwrap_or(false))
}

/// What became of an update the run before started to install (setup).
pub fn restarted(app: &AppHandle) -> Option<update::Restarted> {
    lock(app).restarted.clone()
}

/// A click on a notification opens its message in the main window. The one about an update that is ready only brings
/// the window, and with it the question: a banner is clicked by accident, and a restart ends a call.
pub fn notification_clicked(app: &AppHandle, extra: &std::collections::HashMap<String, serde_json::Value>) {
    let text = |key: &str| extra.get(key).and_then(serde_json::Value::as_str).map(str::to_owned);
    let origin = text("origin").and_then(|origin| Url::parse(&origin).ok());
    show_main(app);
    if extra.contains_key(update::NOTIFICATION) {
        // The window may have been in front already, and then no event says so.
        update::in_front(app);
        return;
    }
    let current = lock(app).main.as_ref().map(|main| main.origin.clone());
    if origin.is_none() || origin != current {
        return;
    }
    if let (Some(space_id), Some(conversation_id), Some(message_id)) =
        (text("spaceId"), text("conversationId"), text("messageId"))
    {
        deliver(
            app,
            &serde_json::json!({
                "type": "open",
                "spaceId": space_id,
                "conversationId": conversation_id,
                "messageId": message_id,
            }),
        );
    }
}

fn is_id(value: &str) -> bool {
    value.len() == 36 && value.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-')
}

fn shorten(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        text.to_owned()
    } else {
        let mut short: String = text.chars().take(max - 1).collect();
        short.push('…');
        short
    }
}

/// Zooms the windows of the installation; 0 goes back to 100 %.
pub fn zoom(app: &AppHandle, direction: i8) {
    let zoom = {
        let mut shell = lock(app);
        let zoom = shell.settings.step_zoom(direction);
        shell.save();
        zoom
    };
    for (label, window) in app.webview_windows() {
        if label.starts_with(MAIN_PREFIX) || label.starts_with(VIEWER_PREFIX) {
            let _ = window.set_zoom(zoom);
        }
    }
}

/// The version the app last named as available without installing it itself (src/update.rs).
pub fn told_of_update(app: &AppHandle) -> Option<String> {
    lock(app).settings.told_of_update.clone()
}

pub fn note_told_of_update(app: &AppHandle, version: &str) {
    let mut shell = lock(app);
    if shell.settings.told_of_update.as_deref() != Some(version) {
        shell.settings.told_of_update = Some(version.to_owned());
        shell.save();
    }
}

/// Whether the person receives pre-release versions (src/update.rs).
pub fn receives_prereleases(app: &AppHandle) -> bool {
    lock(app).settings.prereleases
}

pub fn note_receives_prereleases(app: &AppHandle, on: bool) {
    let mut shell = lock(app);
    shell.settings.prereleases = on;
    shell.save();
}

/// Notes the version an update is about to install, for the start that follows (setup); None takes the note back
/// after an installation that failed while the app stayed whole.
pub fn restarts_into(app: &AppHandle, version: Option<&str>) {
    let mut shell = lock(app);
    shell.settings.restarts_into = version.map(str::to_owned);
    shell.save();
}

/// What the first-run screen shows (src/start.js).
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StartState {
    installations: Vec<Entry>,
    waiting: Option<Waiting>,
    offered: Option<String>,
}

#[derive(Serialize)]
pub struct Entry {
    origin: String,
    host: String,
}

#[derive(Serialize)]
pub struct Waiting {
    host: String,
    register: bool,
    failed: bool,
}

pub fn start_state(app: &AppHandle) -> StartState {
    let mut shell = lock(app);
    let waiting = shell.pending().map(|pending| Waiting {
        host: Installation::new(&pending.origin, None).host().to_owned(),
        register: pending.register,
        failed: pending.failed,
    });
    StartState {
        installations: shell
            .settings
            .installations
            .iter()
            .map(|installation| Entry { origin: installation.origin.clone(), host: installation.host().to_owned() })
            .collect(),
        waiting,
        offered: shell.offered.as_ref().map(|origin| Installation::new(origin, None).host().to_owned()),
    }
}

/// Whether the app knows another installation on the host of `origin`, under another port: the web views keep cookies
/// by host, and the two would overwrite each other's sign-in (docs/specification.md 3.16).
pub fn shares_host(app: &AppHandle, origin: &Url) -> bool {
    lock(app).settings.other_on_host(origin).is_some()
}

/// Remembers a checked installation and opens it; false for one on the host of another (shares_host).
pub fn add(app: &AppHandle, origin: &Url, file_origin: Option<&Url>) -> bool {
    {
        let mut shell = lock(app);
        if shell.settings.other_on_host(origin).is_some() {
            return false;
        }
        shell.settings.remember(Installation::new(origin, file_origin));
        shell.offered = None;
        shell.save();
    }
    open_main(app, origin, None, true);
    true
}

/// Opens a known installation from the first-run screen.
pub fn open(app: &AppHandle, origin: &Url) {
    if lock(app).settings.find(origin).is_some() {
        open_main(app, origin, None, true);
    }
}

/// Forgets an installation and the app's sign-in there: its window closes, and its cookies leave the web view's store,
/// so that whoever adds it again signs in anew. If the cookies stay, so does the installation, and the first-run screen
/// says so (src/start.js). Not on the main thread (src/commands.rs): the cookie store of WebView2 would block it.
pub fn forget(app: &AppHandle, origin: &Url) -> bool {
    let shown = {
        let mut shell = lock(app);
        // A sign-in that would put a session back ends first.
        shell.end_sign_in_at(origin);
        shell.main.as_ref().is_some_and(|main| &main.origin == origin)
    };
    // The window goes first, so that its page renews no session meanwhile.
    if shown {
        close_main(app);
    }
    if !clear_cookies(app, origin) {
        return false;
    }
    let mut shell = lock(app);
    shell.settings.forget(origin);
    shell.save();
    true
}

/// Deletes the cookies of an installation through the first-run screen, which stays; true if none are left.
fn clear_cookies(app: &AppHandle, origin: &Url) -> bool {
    let Some(window) = app.get_webview_window(START) else {
        return false;
    };
    let cookies = match installation_cookies(&window, origin) {
        Ok(cookies) => cookies,
        Err(error) => {
            eprintln!("nacho: the sign-in at {origin} stays: {error}");
            return false;
        }
    };
    for cookie in cookies {
        if let Err(error) = window.delete_cookie(cookie) {
            eprintln!("nacho: a cookie of {origin} stays: {error}");
        }
    }
    // Tauri only hands the deletions over, as in `take_session`; the question runs after them.
    match installation_cookies(&window, origin) {
        Ok(left) if left.is_empty() => true,
        Ok(_) => {
            eprintln!("nacho: cookies of {origin} stay in the web view");
            false
        }
        Err(error) => {
            eprintln!("nacho: the sign-in at {origin} stays: {error}");
            false
        }
    }
}

/// Whether a window label belongs to the main window of an installation (closing it only hides it).
pub fn is_main_label(label: &str) -> bool {
    label.starts_with(MAIN_PREFIX)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn notifications_stay_short() {
        assert_eq!(shorten("Hallo", 10), "Hallo");
        assert_eq!(shorten("Hallöchen Welt", 6), "Hallö…");
        assert_eq!(shorten(&"x".repeat(MAX_BODY + 5), MAX_BODY).chars().count(), MAX_BODY);
    }

    #[test]
    fn ids_of_notifications() {
        assert!(is_id("0193b7d2-1111-7000-8000-000000000001"));
        assert!(!is_id("0193b7d2-1111-7000-8000-00000000000"));
        assert!(!is_id("0193b7d2-1111-7000-8000-00000000000g"));
        assert!(!is_id(""));
    }

    #[test]
    fn the_bridge_names_the_installation_and_what_its_page_may_use() {
        let script = bridge(&origin(), &["microphone", "camera", "screen"]);
        assert!(script.contains(r#"const origin = "https://chat.example.com";"#));
        assert!(script.contains(r#"const media = ["microphone","camera","screen"];"#));
        assert!(bridge(&origin(), &[]).contains("const media = [];"));
        assert!(!script.contains("__NACHO_ORIGIN__;") && !script.contains("__NACHO_MEDIA__;"));
    }

    fn shell() -> Shell {
        Shell {
            settings: Settings::default(),
            settings_path: PathBuf::new(),
            main: None,
            pending: None,
            deferred: None,
            offered: None,
            windows: 0,
            restarted: None,
        }
    }

    fn origin() -> Url {
        Url::parse("https://chat.example.com").unwrap()
    }

    #[test]
    fn a_sign_in_whose_hour_ran_out_waits_for_the_next_opening() {
        let mut shell = shell();
        // A clock that started less than an hour ago has no such past.
        let Some(past) = Instant::now().checked_sub(signin::PENDING_LIFETIME) else {
            return;
        };
        shell.pending = Some(PendingSignIn::started_at(origin(), true, "/s/acme", past).0);
        assert!(shell.pending().is_none());
        assert_eq!(shell.deferred, Some((true, "/s/acme".to_owned())));

        shell.deferred = None;
        shell.pending = Some(PendingSignIn::started_at(origin(), false, "/", Instant::now()).0);
        assert!(shell.pending().is_some());
        assert_eq!(shell.deferred, None);
    }

    #[test]
    fn a_redemption_counts_only_while_its_sign_in_waits() {
        let (sign_in, exchange) = PendingSignIn::started_at(origin(), false, "/", Instant::now());
        let mut shell = shell();
        shell.pending = Some(sign_in.clone());
        shell.deferred = Some((false, "/".to_owned()));
        assert_eq!(shell.waiting_for(&exchange), Some(origin()));
        assert!(shell.finish(&exchange));
        assert!(shell.pending.is_none());
        assert_eq!(shell.deferred, None);
        // Once only.
        assert!(!shell.finish(&exchange));

        // Cancelled.
        shell.pending = None;
        assert!(!shell.finish(&exchange));
        // The installation removed: a sign-in at another stays.
        shell.pending = Some(sign_in.clone());
        shell.end_sign_in_at(&Url::parse("https://other.example.com").unwrap());
        assert!(shell.pending.is_some());
        shell.end_sign_in_at(&origin());
        assert!(!shell.finish(&exchange));
        // Another sign-in started meanwhile.
        shell.pending = Some(PendingSignIn::started_at(origin(), false, "/", Instant::now()).0);
        assert_eq!(shell.waiting_for(&exchange), None);
        assert!(!shell.finish(&exchange));
        assert!(shell.pending.is_some());
    }

    /// A shell whose main window `main-1` shows the installation.
    fn shell_with_main() -> Shell {
        let mut shell = shell();
        shell.settings.remember(Installation::new(&origin(), None));
        let policy = Policy::new(origin(), Url::parse("https://files.example.com").ok());
        shell.main = Some(Main { label: "main-1".to_owned(), origin: origin(), policy, asking: Vec::new() });
        shell
    }

    #[test]
    fn only_the_page_of_the_installation_in_the_main_window_opens_devices_and_screen() {
        let page = Url::parse("https://chat.example.com/s/acme/c/1").unwrap();
        let mut shell = shell_with_main();
        // What a window may open of microphone, camera and screen, where the app offers the screen.
        let opens = |shell: &Shell, label: &str, page: &Url| {
            [PermissionKind::Microphone, PermissionKind::Camera, PermissionKind::DisplayCapture]
                .map(|kind| shell.may_open(kind, label, page, true))
        };
        const NOTHING: [bool; 3] = [false; 3];
        // A page that skips the question gets no device. For the screen there is none: the system's choice asks.
        assert_eq!(opens(&shell, "main-1", &page), [false, false, true]);
        shell.settings.allow_media(&origin());
        assert_eq!(opens(&shell, "main-1", &page), [true; 3]);
        // The person's yes is for the devices alone: without a system that offers the screen, it stays closed.
        assert!(!shell.may_open(PermissionKind::DisplayCapture, "main-1", &page, false));
        for label in ["viewer-2", START, "main-2", ""] {
            assert_eq!(opens(&shell, label, &page), NOTHING, "{label}");
        }
        for address in [
            "https://files.example.com/nacho-files/abc",
            "https://chat.example.com:8443/",
            "http://chat.example.com/",
            "https://chat.example.com.evil.example/",
            "about:blank",
        ] {
            assert_eq!(opens(&shell, "main-1", &Url::parse(address).unwrap()), NOTHING, "{address}");
        }
        // The installation removed, then the window closed for good.
        shell.settings.forget(&origin());
        assert_eq!(opens(&shell, "main-1", &page), [false, false, true]);
        shell.main = None;
        assert_eq!(opens(&shell, "main-1", &page), NOTHING);
    }

    fn requested(shell: &mut Shell) -> (Media, tauri::async_runtime::Receiver<bool>) {
        let (answered, answer) = tauri::async_runtime::channel(1);
        let label = shell.main.as_ref().map(|main| main.label.clone()).unwrap_or_default();
        (shell.request_media(&label, true, answered), answer)
    }

    fn answered(shell: &mut Shell, label: &str, yes: bool) -> usize {
        let waiting = shell.answer_media(label, yes);
        waiting.iter().for_each(|answered| answered.try_send(yes).unwrap());
        waiting.len()
    }

    #[test]
    fn microphone_and_camera_are_asked_for_once() {
        let mut shell = shell_with_main();
        let (first, mut answer) = requested(&mut shell);
        assert!(matches!(first, Media::Ask { label, host } if label == "main-1" && host == "chat.example.com"));
        // A second request waits for the question on the screen.
        let (second, mut also) = requested(&mut shell);
        assert!(matches!(second, Media::Asking));

        // A no is not remembered: the next request asks again.
        assert_eq!(answered(&mut shell, "main-1", false), 2);
        assert_eq!((answer.try_recv(), also.try_recv()), (Ok(false), Ok(false)));
        assert!(!shell.settings.allows_media(&origin()));
        let (again, mut answer) = requested(&mut shell);
        assert!(matches!(again, Media::Ask { .. }));

        // A yes is.
        assert_eq!(answered(&mut shell, "main-1", true), 1);
        assert_eq!(answer.try_recv(), Ok(true));
        assert!(matches!(requested(&mut shell).0, Media::Allowed));
    }

    #[test]
    fn a_closed_window_asks_nothing() {
        let mut shell = shell_with_main();
        let (answered, mut answer) = tauri::async_runtime::channel(1);
        assert!(matches!(shell.request_media("main-1", false, answered), Media::Refused));
        assert!(answer.try_recv().is_err());
        // The next request, over the window, brings the question.
        assert!(matches!(requested(&mut shell).0, Media::Ask { .. }));
        // An earlier yes holds in a window that is not on the screen, too: a minimized one stays in its call.
        shell.settings.allow_media(&origin());
        let (answered, _answer) = tauri::async_runtime::channel(1);
        assert!(matches!(shell.request_media("main-1", false, answered), Media::Allowed));
    }

    #[test]
    fn an_answer_for_a_window_that_is_gone_counts_for_nothing() {
        let mut shell = shell_with_main();
        let (_, mut answer) = requested(&mut shell);
        let other = Url::parse("https://other.example.com").unwrap();
        shell.settings.remember(Installation::new(&other, None));
        let policy = Policy::new(other.clone(), None);
        shell.main = Some(Main { label: "main-2".to_owned(), origin: other.clone(), policy, asking: Vec::new() });
        // The page before gets no answer any more, and nobody the yes that was meant for it.
        assert!(answer.is_closed() && answer.try_recv().is_err());
        let (now, _) = requested(&mut shell);
        assert!(matches!(now, Media::Ask { label, .. } if label == "main-2"));
        assert_eq!(answered(&mut shell, "main-1", true), 0);
        assert!(!shell.settings.allows_media(&origin()) && !shell.settings.allows_media(&other));

        // A request that comes from the page before is not taken for one of this page.
        let (late, _answer) = tauri::async_runtime::channel(1);
        assert!(matches!(shell.request_media("main-1", true, late), Media::Refused));

        // Without a window, there is nothing to ask about.
        shell.main = None;
        assert!(matches!(requested(&mut shell).0, Media::Refused));
    }
}
