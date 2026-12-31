// The desktop client (docs/specification.md 3.16): a window onto an installation of Nacho with what a browser tab cannot
// do, a number on the icon, notifications while the window is closed, `nacho://` links and the menu.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod address;
mod check;
mod commands;
mod dialog;
mod links;
mod media;
mod menu;
mod policy;
mod settings;
mod shell;
mod signin;
mod texts;
mod update;

use tauri::{Manager, WindowEvent};
use tauri_plugin_deep_link::DeepLinkExt;
use tauri_plugin_notification::NotificationExt;

fn main() {
    let app = tauri::Builder::default()
        // Single instance first: a second start hands its arguments, and with them a link, to the running app.
        // A link among the arguments goes to the deep-link plugin, which follows it; anything else brings the app up.
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            if !args.iter().any(|arg| arg.starts_with(&format!("{}:", links::SCHEME))) {
                shell::soon(app, shell::show_main);
            }
        }))
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(autostart().build())
        // Without its script: the page of an installation opens its links itself, and the app decides (src/policy.rs).
        .plugin(tauri_plugin_opener::Builder::new().open_js_links_on_click(false).build())
        // The app's own updates, from Rust only: no capability grants a page its commands (src/update.rs).
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![
            commands::start_state,
            commands::start_add,
            commands::start_open,
            commands::start_forget,
            commands::start_cancel,
            commands::start_browser,
            commands::desktop_badge,
            commands::desktop_notify,
            commands::desktop_media,
        ])
        .on_menu_event(|app, event| menu::handle(app, &event))
        .on_window_event(|window, event| match event {
            WindowEvent::CloseRequested { api, .. } => {
                if shell::is_main_label(window.label()) {
                    // The page keeps running: its real-time connection brings the number on the icon and the
                    // notifications. It hears of it, because it lets go of microphone and camera.
                    api.prevent_close();
                    let _ = window.hide();
                    shell::closed(window.app_handle());
                } else if window.label() == shell::START {
                    shell::start_closed(window.app_handle());
                }
            }
            // A question about an update that waited for the person (src/update.rs).
            WindowEvent::Focused(true) if shell::is_main_label(window.label()) || window.label() == shell::START => {
                shell::soon(window.app_handle(), update::in_front);
            }
            _ => {}
        })
        .setup(|app| {
            let handle = app.handle().clone();
            app.set_menu(menu::build(&handle)?)?;
            menu::tray(&handle)?;
            #[cfg(any(windows, target_os = "linux"))]
            {
                // Installed packages register the scheme themselves; this covers a build started from the folder.
                let _ = app.deep_link().register_all();
            }
            let clicks = handle.clone();
            app.notification().on_action(move |performed| {
                if performed.action_id() == "tap"
                    && let Some(notification) = performed.notification()
                {
                    let app = clicks.clone();
                    let extra = notification.extra().clone();
                    tauri::async_runtime::spawn(async move { shell::notification_clicked(&app, &extra) });
                }
            })?;
            shell::setup(&handle)?;
            update::setup(&handle);
            // Links only once the app is set up (src/shell.rs, ready).
            let links = handle.clone();
            app.deep_link().on_open_url(move |event| {
                let urls: Vec<String> = event.urls().iter().map(ToString::to_string).collect();
                shell::soon(&links, move |app| {
                    for url in urls {
                        shell::follow(app, &url);
                    }
                });
            });
            #[cfg(target_os = "linux")]
            spelling::enable(&handle);
            // A link that started the app. Not after an update: its restart repeats the arguments of the start before
            // it (Windows, Linux), and the link among them has been followed then.
            let updated = shell::restarted(&handle) == Some(update::Restarted::Installed);
            if !updated && let Ok(Some(urls)) = app.deep_link().get_current() {
                for url in urls {
                    shell::follow(&handle, url.as_str());
                }
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("the app could not start");

    // Only macOS needs the handle here.
    app.run(|#[cfg_attr(not(target_os = "macos"), allow(unused_variables))] app, event| match event {
        // The app keeps running with its last window closed, in the menu bar or the notification area, until the
        // person quits it from the menu or the tray (`app.exit`, with a code).
        tauri::RunEvent::ExitRequested { code: None, api, .. } => api.prevent_exit(),
        // macOS: a click on the icon in the Dock brings the window back.
        #[cfg(target_os = "macos")]
        tauri::RunEvent::Reopen { has_visible_windows: false, .. } => shell::soon(app, shell::show_main),
        _ => {}
    });
}

/// Started at login, the app gets an argument that keeps its window hidden (src/shell.rs). On macOS a launch agent
/// starts it, as for any app the person adds there.
fn autostart() -> tauri_plugin_autostart::Builder {
    let builder = tauri_plugin_autostart::Builder::new().args([shell::AUTOSTART_ARG]);
    #[cfg(target_os = "macos")]
    let builder = builder.macos_launcher(tauri_plugin_autostart::MacosLauncher::LaunchAgent);
    builder
}

/// The web view of Linux checks spelling only when asked, in the person's languages (docs/specification.md 3.16);
/// those of macOS and Windows do it on their own.
#[cfg(target_os = "linux")]
mod spelling {
    use tauri::{AppHandle, Manager};
    use webkit2gtk::{WebContextExt, WebViewExt};

    pub fn enable(app: &AppHandle) {
        let dictionaries = crate::texts::dictionaries(sys_locale::get_locales());
        for window in app.webview_windows().into_values() {
            let dictionaries = dictionaries.clone();
            let _ = window.with_webview(move |webview| {
                if let Some(context) = webview.inner().context() {
                    context.set_spell_checking_enabled(true);
                    let languages: Vec<&str> = dictionaries.iter().map(String::as_str).collect();
                    context.set_spell_checking_languages(&languages);
                }
            });
        }
    }
}
