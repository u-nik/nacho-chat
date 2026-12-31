//! The menu of the app and its tray (docs/specification.md 3.16). The commands of the Go menu carry no keys of their
//! own: the page keeps its keyboard shortcuts, which a person can change (apps/web/src/constants/hotkeys.ts), and the
//! menu only opens the same views.

use std::sync::Mutex;
use tauri::menu::{AboutMetadata, CheckMenuItem, IsMenuItem, Menu, MenuEvent, MenuItem, PredefinedMenuItem, Submenu};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};

use tauri::{AppHandle, Manager, Wry};
use tauri_plugin_autostart::ManagerExt;

use crate::shell;
use crate::texts::texts;
use crate::update;

const TRAY: &str = "tray";
const SWITCH: &str = "switch";
const AUTOSTART: &str = "autostart";
const QUIT: &str = "quit";
const OPEN: &str = "open";
const RELOAD: &str = "reload";
const ZOOM_IN: &str = "zoom-in";
const ZOOM_OUT: &str = "zoom-out";
const ZOOM_RESET: &str = "zoom-reset";
const SWITCHER: &str = "switcher";
const SHORTCUTS: &str = "shortcuts";
const UPDATE: &str = "update";
const PRERELEASES: &str = "prereleases";

/// The entries about the app's own updates, in the menu and in the tray: their text follows what the app knows
/// (src/update.rs).
#[derive(Default)]
struct UpdateEntries(Mutex<Vec<MenuItem<Wry>>>);

/// The entry about updates, in a build that looks for them.
fn update_entry(app: &AppHandle) -> tauri::Result<Option<MenuItem<Wry>>> {
    if !update::enabled() {
        return Ok(None);
    }
    let entry = MenuItem::with_id(app, UPDATE, &texts().updates.check, true, None::<&str>)?;
    if app.try_state::<UpdateEntries>().is_none() {
        app.manage(UpdateEntries::default());
    }
    let entries = app.state::<UpdateEntries>();
    entries.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).push(entry.clone());
    Ok(Some(entry))
}

/// Shows what the app knows about its updates in the entries of the menu and the tray.
pub fn show_update(app: &AppHandle, entry: &update::Entry) {
    let Some(entries) = app.try_state::<UpdateEntries>() else {
        return;
    };
    let entries = entries.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).clone();
    for item in entries {
        let _ = item.set_text(&entry.text);
        let _ = item.set_enabled(entry.enabled);
    }
}

pub fn build(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let t = &texts().menu;
    let autostart = app.autolaunch().is_enabled().unwrap_or(false);
    let start_at_login = CheckMenuItem::with_id(app, AUTOSTART, &t.start_at_login, true, autostart, None::<&str>)?;
    let switch = MenuItem::with_id(app, SWITCH, &t.switch_installation, true, None::<&str>)?;
    let quit = MenuItem::with_id(app, QUIT, &t.quit, true, Some("CmdOrCtrl+Q"))?;
    let update = update_entry(app)?;
    // Unmarked until the app has read its settings (src/update.rs, setup). Not in the tray, like "Start at login".
    let prereleases = if update::can_receive_prereleases() {
        Some(CheckMenuItem::with_id(app, PRERELEASES, &texts().prereleases.receive, true, false, None::<&str>)?)
    } else {
        None
    };
    let separator = || PredefinedMenuItem::separator(app);

    let edit = Submenu::with_items(
        app,
        &t.edit,
        true,
        &[
            &PredefinedMenuItem::undo(app, Some(&t.undo))?,
            &PredefinedMenuItem::redo(app, Some(&t.redo))?,
            &separator()?,
            &PredefinedMenuItem::cut(app, Some(&t.cut))?,
            &PredefinedMenuItem::copy(app, Some(&t.copy))?,
            &PredefinedMenuItem::paste(app, Some(&t.paste))?,
            &PredefinedMenuItem::select_all(app, Some(&t.select_all))?,
        ],
    )?;
    let reload = MenuItem::with_id(app, RELOAD, &t.reload, true, Some("CmdOrCtrl+R"))?;
    let actual_size = MenuItem::with_id(app, ZOOM_RESET, &t.actual_size, true, Some("CmdOrCtrl+0"))?;
    let zoom_in = MenuItem::with_id(app, ZOOM_IN, &t.zoom_in, true, Some("CmdOrCtrl+="))?;
    let zoom_out = MenuItem::with_id(app, ZOOM_OUT, &t.zoom_out, true, Some("CmdOrCtrl+-"))?;
    let fullscreen = PredefinedMenuItem::fullscreen(app, Some(&t.fullscreen))?;
    let separator_view = separator()?;
    let mut view_items: Vec<&dyn IsMenuItem<Wry>> = vec![&reload, &separator_view, &actual_size, &zoom_in, &zoom_out];
    let separator_fullscreen = separator()?;
    if cfg!(target_os = "macos") {
        view_items.extend([&separator_fullscreen as &dyn IsMenuItem<Wry>, &fullscreen]);
    }
    let view = Submenu::with_items(app, &t.view, true, &view_items)?;
    let go = Submenu::with_items(
        app,
        &t.go,
        true,
        &[
            &MenuItem::with_id(app, SWITCHER, &t.quick_switcher, true, None::<&str>)?,
            &MenuItem::with_id(app, SHORTCUTS, &t.shortcuts, true, None::<&str>)?,
        ],
    )?;

    if cfg!(target_os = "macos") {
        let about = AboutMetadata {
            name: Some("Nacho".into()),
            version: Some(app.package_info().version.to_string()),
            ..Default::default()
        };
        let about = PredefinedMenuItem::about(app, Some(&t.about), Some(about))?;
        let services = PredefinedMenuItem::services(app, Some(&t.services))?;
        let hide = PredefinedMenuItem::hide(app, Some(&t.hide))?;
        let hide_others = PredefinedMenuItem::hide_others(app, Some(&t.hide_others))?;
        let show_all = PredefinedMenuItem::show_all(app, Some(&t.show_all))?;
        let separators = [separator()?, separator()?, separator()?, separator()?];
        // Below "About", where macOS has it.
        let mut items: Vec<&dyn IsMenuItem<Wry>> = vec![&about];
        items.extend(update.iter().map(|update| update as &dyn IsMenuItem<Wry>));
        items.extend(prereleases.iter().map(|prereleases| prereleases as &dyn IsMenuItem<Wry>));
        items.extend([
            &separators[0] as &dyn IsMenuItem<Wry>,
            &start_at_login,
            &switch,
            &separators[1],
            &services,
            &separators[2],
            &hide,
            &hide_others,
            &show_all,
            &separators[3],
            &quit,
        ]);
        let application = Submenu::with_items(app, "Nacho", true, &items)?;
        let window = Submenu::with_items(
            app,
            &t.window,
            true,
            &[
                &PredefinedMenuItem::minimize(app, Some(&t.minimize))?,
                &PredefinedMenuItem::maximize(app, Some(&t.maximize))?,
                &separator()?,
                &PredefinedMenuItem::close_window(app, Some(&t.close_window))?,
            ],
        )?;
        Menu::with_items(app, &[&application, &edit, &view, &go, &window])
    } else {
        let close_window = PredefinedMenuItem::close_window(app, Some(&t.close_window))?;
        let separator_file = separator()?;
        let mut items: Vec<&dyn IsMenuItem<Wry>> = vec![&switch, &start_at_login];
        items.extend(update.iter().map(|update| update as &dyn IsMenuItem<Wry>));
        items.extend(prereleases.iter().map(|prereleases| prereleases as &dyn IsMenuItem<Wry>));
        items.extend([&separator_file as &dyn IsMenuItem<Wry>, &close_window, &quit]);
        let file = Submenu::with_items(app, &t.file, true, &items)?;
        Menu::with_items(app, &[&file, &edit, &view, &go])
    }
}

pub fn handle(app: &AppHandle, event: &MenuEvent) {
    match event.id().as_ref() {
        OPEN => shell::soon(app, shell::show_main),
        SWITCH => shell::soon(app, shell::open_start),
        QUIT => app.exit(0),
        AUTOSTART => toggle_autostart(app),
        UPDATE => update::chosen(app),
        PRERELEASES => shell::soon(app, update::switch_chosen),
        RELOAD => {
            if let Some(window) = shell::main_window(app) {
                let _ = window.reload();
            }
        }
        ZOOM_IN => shell::zoom(app, 1),
        ZOOM_OUT => shell::zoom(app, -1),
        ZOOM_RESET => shell::zoom(app, 0),
        command @ (SWITCHER | SHORTCUTS) => {
            let request = serde_json::json!({ "type": "command", "command": command });
            shell::soon(app, move |app| {
                shell::show_main(app);
                shell::deliver(app, &request);
            });
        }
        _ => {}
    }
}

fn toggle_autostart(app: &AppHandle) {
    let autolaunch = app.autolaunch();
    let enabled = autolaunch.is_enabled().unwrap_or(false);
    let result = if enabled { autolaunch.disable() } else { autolaunch.enable() };
    if let Err(error) = result {
        eprintln!("nacho: start at login not changed: {error}");
    }
    let enabled = autolaunch.is_enabled().unwrap_or(enabled);
    set_mark(app, AUTOSTART, enabled);
}

/// Shows in the menu whether the person receives pre-release versions.
pub fn show_prereleases(app: &AppHandle, on: bool) {
    set_mark(app, PRERELEASES, on);
}

/// Sets the mark of a check entry. The system changes it by itself with the click, before the app knows what comes of
/// it.
fn set_mark(app: &AppHandle, id: &str, on: bool) {
    if let Some(item) = app.menu().and_then(|menu| find_check(&menu.items().unwrap_or_default(), id)) {
        let _ = item.set_checked(on);
    }
}

fn find_check(items: &[tauri::menu::MenuItemKind<Wry>], id: &str) -> Option<CheckMenuItem<Wry>> {
    items.iter().find_map(|item| match item {
        tauri::menu::MenuItemKind::Check(check) if check.id().as_ref() == id => Some(check.clone()),
        tauri::menu::MenuItemKind::Submenu(submenu) => find_check(&submenu.items().unwrap_or_default(), id),
        _ => None,
    })
}

pub fn tray(app: &AppHandle) -> tauri::Result<()> {
    let t = &texts().menu;
    let open = MenuItem::with_id(app, OPEN, &texts().tray.open, true, None::<&str>)?;
    let switch = MenuItem::with_id(app, SWITCH, &t.switch_installation, true, None::<&str>)?;
    let update = update_entry(app)?;
    let separator = PredefinedMenuItem::separator(app)?;
    let quit = MenuItem::with_id(app, QUIT, &t.quit, true, None::<&str>)?;
    let mut items: Vec<&dyn IsMenuItem<Wry>> = vec![&open, &switch];
    items.extend(update.iter().map(|update| update as &dyn IsMenuItem<Wry>));
    items.extend([&separator as &dyn IsMenuItem<Wry>, &quit]);
    let menu = Menu::with_items(app, &items)?;
    let mut tray = TrayIconBuilder::with_id(TRAY)
        .tooltip("Nacho")
        .menu(&menu)
        // macOS opens the menu with a click; elsewhere a click brings the window.
        .show_menu_on_left_click(cfg!(target_os = "macos"))
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                shell::soon(tray.app_handle(), shell::show_main);
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}

/// The tooltip of the tray names the unread conversations.
pub fn refresh_tray(app: &AppHandle, unread: i64) {
    if let Some(tray) = app.tray_by_id(TRAY) {
        let text = if unread > 0 { texts().tray.unread.with(unread) } else { "Nacho".to_owned() };
        let _ = tray.set_tooltip(Some(text));
    }
}
