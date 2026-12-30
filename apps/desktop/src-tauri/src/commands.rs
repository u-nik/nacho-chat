//! What the pages may ask of the app. The first-run screen is a page of the app (capabilities/start.json); the page of
//! an installation may only call the bridge, and only in its main window (src/shell.rs, open_main).

use tauri::{AppHandle, Webview};

use crate::address::{self, AddressError};
use crate::check;
use crate::media;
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
    // Before the check, and once more with the answer: the person may have added another one meanwhile.
    if shell::shares_host(&app, &origin) {
        return Err(SAME_HOST.to_owned());
    }
    let file_origin = check::check(&origin).await.map_err(|error| error.code().to_owned())?;
    if !shell::add(&app, &origin, file_origin.as_ref()) {
        return Err(SAME_HOST.to_owned());
    }
    Ok(())
}

/// The app knows an installation on the same host under another port (src/shell.rs, shares_host).
const SAME_HOST: &str = "same-host";

#[tauri::command]
pub async fn start_open(app: AppHandle, origin: String) {
    if let Ok(origin) = address::origin_of(&origin) {
        shell::open(&app, &origin);
    }
}

/// Removes an installation; the error "forget-failed" if its sign-in stays in the web view, and with it the installation.
#[tauri::command]
pub async fn start_forget(app: AppHandle, origin: String) -> Result<(), String> {
    match address::origin_of(&origin) {
        Ok(origin) if !shell::forget(&app, &origin) => Err("forget-failed".to_owned()),
        _ => Ok(()),
    }
}

#[tauri::command]
pub async fn start_cancel(app: AppHandle) {
    shell::cancel_sign_in(&app);
}

#[tauri::command]
pub async fn start_browser(app: AppHandle) {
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

/// Whether the page may open microphone and camera; asks the person if nobody has said yes yet (src/media.rs).
#[tauri::command]
pub async fn desktop_media(app: AppHandle, webview: Webview) -> bool {
    shell::is_main(&app, webview.label()) && media::request(&app).await
}
