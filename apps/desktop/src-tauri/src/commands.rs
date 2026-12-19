//! What the pages may ask of the app. The first-run screen is a page of the app (capabilities/start.json); the page of
//! an installation may only call the bridge, and only in its main window (src/shell.rs, open_main).

use tauri::{AppHandle, Webview};

use crate::address::{self, AddressError};
use crate::check;
use crate::shell::{self, Notice, StartState};

#[tauri::command]
pub fn start_state(app: AppHandle) -> StartState {
    shell::start_state(&app)
}

/// Checks the address the person typed and opens the installation; the error is a code for src/start.js.
#[tauri::command]
pub async fn start_add(app: AppHandle, address: String) -> Result<(), String> {
    let origin = address::origin_of(&address).map_err(|error| match error {
        AddressError::Invalid => "invalid".to_owned(),
        AddressError::NotHttps => "not-https".to_owned(),
    })?;
    let file_origin = check::check(&origin).await.map_err(|error| error.code().to_owned())?;
    shell::add(&app, &origin, file_origin.as_ref());
    Ok(())
}

#[tauri::command]
pub async fn start_open(app: AppHandle, origin: String) {
    if let Ok(origin) = address::origin_of(&origin) {
        shell::open(&app, &origin);
    }
}

#[tauri::command]
pub async fn start_forget(app: AppHandle, origin: String) {
    if let Ok(origin) = address::origin_of(&origin) {
        shell::forget(&app, &origin);
    }
}

#[tauri::command]
pub async fn start_cancel(app: AppHandle) {
    shell::cancel_sign_in(&app);
}

#[tauri::command]
pub fn start_browser(app: AppHandle) {
    shell::retry_sign_in(&app);
}

#[tauri::command]
pub fn desktop_badge(app: AppHandle, webview: Webview, count: i64) {
    if shell::is_main(&app, webview.label()) {
        shell::set_badge(&app, count);
    }
}

#[tauri::command]
pub fn desktop_notify(app: AppHandle, webview: Webview, notice: Notice) -> bool {
    shell::is_main(&app, webview.label()) && shell::notify(&app, notice)
}
