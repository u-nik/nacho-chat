fn main() {
    // A build for one installation names its address here (docs/specification.md 3.16).
    println!("cargo:rerun-if-env-changed=NACHO_DESKTOP_ADDRESS");
    let commands = tauri_build::AppManifest::new().commands(&[
        "start_state",
        "start_add",
        "start_open",
        "start_forget",
        "start_cancel",
        "start_browser",
        "desktop_badge",
        "desktop_notify",
    ]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(commands)).expect("tauri-build failed");
}
