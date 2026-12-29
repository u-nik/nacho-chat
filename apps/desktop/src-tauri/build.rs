use std::path::{Path, PathBuf};

fn main() {
    // A build for one installation names its address here (docs/specification.md 3.16).
    println!("cargo:rerun-if-env-changed=NACHO_DESKTOP_ADDRESS");
    // A build of a release names where the app asks for updates (src/update.rs); every other build asks nobody.
    println!("cargo:rerun-if-env-changed=NACHO_DESKTOP_UPDATES");
    version();
    messages();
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

/// The app's version for its own code (`NACHO_DESKTOP_VERSION`): that of package.json, which the packages and the
/// About box carry too (tauri.conf.json), and which release-please and a release's build set
/// (.github/workflows/desktop-build.yml). Cargo's version stays 0.0.0.
fn version() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../package.json");
    println!("cargo:rerun-if-changed={}", path.display());
    let package: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(&path).expect("package.json cannot be read"))
            .expect("package.json is no JSON");
    let version = package["version"].as_str().expect("package.json names no version");
    println!("cargo:rustc-env=NACHO_DESKTOP_VERSION={version}");
}

/// The files of src/messages/ with the names of their languages, as src/texts.rs includes them: a further language is one
/// more file.
fn messages() {
    let folder = Path::new(env!("CARGO_MANIFEST_DIR")).join("../src/messages");
    println!("cargo:rerun-if-changed={}", folder.display());
    let mut files: Vec<PathBuf> = std::fs::read_dir(&folder)
        .expect("src/messages cannot be read")
        .map(|entry| entry.expect("src/messages cannot be read").path())
        .filter(|path| path.extension().is_some_and(|extension| extension == "json"))
        .collect();
    files.sort();
    let list: String = files
        .iter()
        .map(|path| {
            let language = path.file_stem().and_then(|name| name.to_str()).expect("a file in src/messages has no name");
            format!("({language:?}, include_str!({:?})),\n", path.to_str().expect("the path is no UTF-8"))
        })
        .collect();
    let target = PathBuf::from(std::env::var_os("OUT_DIR").expect("cargo names no OUT_DIR")).join("messages.rs");
    std::fs::write(target, format!("&[\n{list}]\n")).expect("the list of src/messages cannot be written");
}
