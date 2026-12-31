//! The app's own questions and notices in the system's dialog: about updates (src/update.rs), and about microphone and
//! camera (src/media.rs).

use std::sync::{Arc, Mutex, PoisonError};

use tauri::AppHandle;

use crate::shell;

/// A notice with one button.
pub fn tell(app: &AppHandle, title: String, text: String) {
    dialog(app, title, text, rfd::MessageButtons::Ok, |_| ());
}

/// A question with two buttons; `then` gets true for the first.
pub fn choose(
    app: &AppHandle,
    title: String,
    text: String,
    yes: &str,
    no: &str,
    then: impl FnOnce(bool) + Send + 'static,
) {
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
        eprintln!("nacho: no dialog: {error}");
        if let Some(then) = then.lock().unwrap_or_else(PoisonError::into_inner).take() {
            then(false);
        }
    }
}
