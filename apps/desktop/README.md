# Desktop client

Nacho in the Dock or the taskbar: a window onto an installation's own web client, with what a browser tab cannot do, a
number on the icon, notifications while the window is closed, `nacho://` links, start at login and a menu
(`docs/specification.md` 3.16). Built with Tauri 2; the reasons are in section 6 of the specification.

The app holds no client of its own. It loads the address of the installation the person chose, so the web client stays
one build, served by `api` and updated with the server. The only page of the app itself is the first-run screen in
`src/`.

## Building

Needs Rust (see `rust-version` in `src-tauri/Cargo.toml`), Node and, on Linux, the libraries of the web view
([Tauri's prerequisites](https://tauri.app/start/prerequisites/)).

```sh
task desktop:check   # formatting, Biome, Clippy, unit tests
task desktop:dev     # start from the sources
task desktop:build   # an unsigned package for this system, under src-tauri/target/release/bundle
task desktop:build -- --bundles dmg   # options of `tauri build` after --
```

A build for one installation names its address in `NACHO_DESKTOP_ADDRESS` at build time; the app then opens it without
asking. The builds of this repository leave it empty: the first-run screen asks. The hosted service's build follows with
#149.

Only a build that names the address of `latest.json` in `NACHO_DESKTOP_UPDATES` looks for updates ("Updates" below).
A release's build does; every other one asks nobody and has neither "Check for updates …" nor "Receive pre-release
versions" in its menu.

The app's identifier is `io.github.u-nik.nacho` (`src-tauri/tauri.conf.json`). It names the folder of its settings and
its web view's data and is how the systems know the app; the signed packages of #148 keep it.

On macOS, `nacho://` links reach only an app in a bundle that Launch Services knows. `task desktop:dev` runs the bare
binary; for links, build the bundle (`npx tauri build --debug --bundles app`) and start it once. The same goes for
microphone and camera: only the bundle carries the entitlements for them.

### In CI and in a release

CI runs the checks and builds the packages on macOS, Windows and Linux (`.github/workflows/desktop.yml`) for pull
requests that touch the app, the web client's end of the bridge (`apps/web/src/lib/desktop*.ts`), the examples for
matching languages (`apps/server/internal/locale/testdata/languages.json`), the workflows or `Taskfile.yml`, for `main`
and by hand (Actions → Desktop client → Run workflow). A run keeps its packages as workflow artifacts for 14 days, to be
tried with the list below:

| Artifact                  | Packages                                                                            |
| ------------------------- | ----------------------------------------------------------------------------------- |
| `desktop-macos-universal` | `.dmg` for Apple silicon and Intel                                                  |
| `desktop-windows-x64`     | `-setup.exe` (NSIS) and `.msi`, which administrators deploy                         |
| `desktop-linux-x64`       | AppImage, `.deb`, `.rpm`; built on Ubuntu 22.04, they need its glibc or a newer one |
| `desktop-linux-arm64`     | The same for arm64                                                                  |

Every release carries the same packages with the version of its tag, their cosign signature bundles and `SHA256SUMS`
(`.github/workflows/release.yml`), built to look for updates, and with them `latest.json` and the macOS app as an
archive (`Nacho_<version>_universal.app.tar.gz`), which the installed apps read ("Updates" below). A pre-release such as `1.2.0-rc.1` ships without the `.msi`: WiX takes only a numeric
pre-release. The version is that of `package.json`, which release-please raises with the chart's; `tauri.conf.json` and
`build.rs` take it from there, and Cargo's stays `0.0.0`.

### Unsigned until #148

The packages are not signed for the systems yet, and the systems say so:

- macOS: the app carries an ad-hoc signature only (`bundle.macOS.signingIdentity: "-"`). Opened the first time, macOS
  refuses it ("Apple could not verify …"); System Settings → Privacy & Security → "Open Anyway", confirmed once more,
  starts it, and from then on it opens like any app. Without that signature, macOS would call the downloaded app
  damaged and offer no way to open it. macOS ties its permission for microphone and camera to the signature, and this
  one differs with every build, so it is expected to ask again after each update.
- Windows: SmartScreen warns about an unknown publisher; "More info" → "Run anyway" installs it.
- Linux: AppImage, `.deb` and `.rpm` carry no signature that the systems check.

The release notes say the same. Signing and notarization follow with #148. An update carries the signature of the
key of the updates instead, and the app fetches it itself: in the trial on macOS, the app that replaced itself carried
no quarantine and started without a question. Whether that holds for the packages of a release on every system is part
of rehearsing a release (below).

## Updates

An app of a release looks for a newer one a minute after its start, every six hours and on "Check for updates …"
(specification 3.16, 5.12; `src-tauri/src/update.rs`). It reads
`https://github.com/u-nik/nacho-chat/releases/latest/download/latest.json`, which GitHub serves from the latest
published release, and finds there the version and, for its kind of installation, a package and its signature.

| Installed from              | What the app does                                                                    |
| --------------------------- | ------------------------------------------------------------------------------------ |
| `.dmg`                      | Downloads the `.app.tar.gz`, asks, replaces the app bundle and restarts              |
| `-setup.exe` (NSIS)         | Downloads the `-setup.exe`, asks, runs it and restarts                               |
| AppImage                    | Downloads the AppImage, asks, replaces its own file and restarts                     |
| `.msi`, `.deb`, `.rpm`      | Says that the version exists and opens the page of the release: no entry in the file |
| The sources, a pull request | Nothing: the build names no address                                                  |
| A release before #157       | Nothing: it is replaced by hand, once                                                |

With "Receive pre-release versions" turned on in the menu, the app asks a second address as well,
`https://github.com/u-nik/nacho-chat/releases/download/desktop-prerelease/latest.json`, and takes whichever version is
higher. The release with this fixed tag carries nothing but that file, a copy of the `latest.json` of the pre-release on
offer ("Rehearsing a release" says how it gets there). Only an app that installs its update itself has the entry: from
the `.dmg`, from the `-setup.exe` or as an AppImage.

### The key

The app takes a package only with a signature of the key whose public half is `plugins.updater.pubkey` in
`src-tauri/tauri.conf.json`, for the version `latest.json` names. The key is made once, by the maintainer:

```sh
npx tauri signer generate -w <a file outside the repository>   # asks for a password
```

- The content of `<file>.pub` goes into `plugins.updater.pubkey`. A unit test fails as long as it is empty and holds
  the configuration to this key from then on: an app takes nothing that another key signed.
- The private half and its password are the repository secrets `TAURI_SIGNING_PRIVATE_KEY` (the content of the file)
  and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`: `gh secret set TAURI_SIGNING_PRIVATE_KEY < <file>` and
  `gh secret set TAURI_SIGNING_PRIVATE_KEY_PASSWORD`, which asks for the value. Neither belongs in the repository, a
  log or a chat.
- A copy of both stays outside GitHub. Installed apps trust this key alone: without it, none of them updates itself
  ever again.

`release.yml` has the Tauri CLI write the update packages (`src-tauri/tauri.updates.conf.json`), signs them with the
key in a job of its own, on a runner that built nothing and so out of reach of everything a build runs, and writes
`latest.json` with `.github/scripts/latest-json.mjs`, which refuses unless every signature is one of that public key
for the version of the tag.

### Rehearsing a release

A pre-release that is only published reaches nobody: GitHub's latest release is never one, and the apps that receive
pre-release versions get only the one on offer. Its packages are those of a release all the same,
built, signed and listed in a `latest.json` of their own, and an installed app asks that file instead of the latest
release's when it is started with the tag in `NACHO_DESKTOP_UPDATES_FROM`. So the update is tried before the release
that everybody gets, on macOS, Windows and Linux, with the app of the release before:

1. Tag the commit that is to be released as a pre-release (README, "Release"), for example `v1.5.0-rc.1`, wait for
   `release.yml` and publish its draft as a pre-release. It takes the version of the open release pull request, so that
   the release that follows is higher and replaces it.
2. Quit the installed app of the release before and start it with the tag. An app looks for updates from the first
   release with them on; before that one, install a first pre-release by hand and update it to a second.

   ```sh
   # macOS
   NACHO_DESKTOP_UPDATES_FROM=v1.5.0-rc.1 /Applications/Nacho.app/Contents/MacOS/nacho-desktop
   # Linux
   NACHO_DESKTOP_UPDATES_FROM=v1.5.0-rc.1 ./Nacho_1.4.0_amd64.AppImage
   # Windows, in PowerShell; the folder is the one the installer chose
   $env:NACHO_DESKTOP_UPDATES_FROM = "v1.5.0-rc.1"; & "$env:LOCALAPPDATA\Nacho\nacho-desktop.exe"
   ```

3. Go through step 11 of the list below.
4. Offer it to the apps that receive pre-release versions, with your own `gh`:

   ```sh
   task desktop:prerelease -- v1.5.0-rc.1
   ```

   The task refuses a draft, a release without `latest.json` and one whose `latest.json` names another version, and
   changes nothing but the file of the release `desktop-prerelease`, which it creates the first time. To take a
   pre-release back, offer the one before or remove the file: `gh release delete-asset desktop-prerelease latest.json`.
   This works from the first published release with a `latest.json` on. Before it, the latest release answers no check,
   and a check that gets no answer there has failed, whatever is on offer.

   Then install the app of the release before once more, start it without `NACHO_DESKTOP_UPDATES_FROM`, with which it
   would ask the file of the tag alone, and go through step 12. In the PowerShell of step 2 the variable stays set:
   `Remove-Item Env:NACHO_DESKTOP_UPDATES_FROM`.

The app then runs the pre-release; the release that follows updates it like any other. While the variable is set,
"Check for updates …" names the address it asked under an answer that found nothing or failed. If that is the latest
release's, the app did not take the tag: a tag starts with `v`. For that start the app asks the file of the tag alone,
whatever "Receive pre-release versions" says.

### Rehearsing an update

Against a folder on the same machine, with a key and an identifier of its own, so that neither the key of the releases
nor an installed Nacho is touched. Tried on macOS; on Windows and Linux the kinds are `nsis` and `appimage`, the
entries `windows-x86_64-nsis` and `linux-<architecture>-appimage`.

```sh
cd apps/desktop
npx tauri signer generate --ci -w ~/nacho-rehearsal.key
cat > ~/nacho-rehearsal.json <<EOF
{
  "identifier": "io.github.u-nik.nacho.rehearsal",
  "plugins": {
    "deep-link": { "desktop": { "schemes": ["nacho-rehearsal"] } },
    "updater": { "pubkey": "$(cat ~/nacho-rehearsal.key.pub)", "requireSignedVersion": true }
  }
}
EOF
# A debug build takes an http address.
export NACHO_DESKTOP_UPDATES=http://127.0.0.1:8765/latest.json
export TAURI_SIGNING_PRIVATE_KEY=~/nacho-rehearsal.key TAURI_SIGNING_PRIVATE_KEY_PASSWORD=
build() {
  npx tauri build --debug --bundles app --config ~/nacho-rehearsal.json --config src-tauri/tauri.updates.conf.json "$@"
}
build                                 # the app that updates: copy Nacho.app out of src-tauri/target/debug/bundle/macos
build --config '{"version":"99.0.0"}' # the update: Nacho.app.tar.gz and Nacho.app.tar.gz.sig in the same folder
```

Put `Nacho.app.tar.gz` into an empty folder, next to a `latest.json` with the content of the `.sig` as the signature,
and serve the folder (`python3 -m http.server 8765 --bind 127.0.0.1`):

```json
{
  "version": "99.0.0",
  "platforms": {
    "darwin-aarch64-app": { "url": "http://127.0.0.1:8765/Nacho.app.tar.gz", "signature": "<content of the .sig>" }
  }
}
```

Start the copied app: a minute later it downloads the package and asks. A package changed after signing, or a
`latest.json` that names another version than the signature, is refused, and the app says why on its standard error.
The dialogs, the entry in the menu and the notification have not been looked at this way yet (specification 9).

For pre-releases, the address has to look like GitHub's, or the app has no entry for them. It is built in, so set it
before both builds: `export NACHO_DESKTOP_UPDATES=http://127.0.0.1:8765/releases/latest/download/latest.json`. In the
folder that is served, the `latest.json` of the release then goes into `releases/latest/download/` and that of the
pre-release into `releases/download/desktop-prerelease/`.

## Where things are

| Path                             | What                                                                                                     |
| -------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `src/`                           | The first-run screen: the installations the app knows, a field for another one, the wait for the sign-in |
| `src/messages/`                  | The app's own texts, a file per language with English as the source; a further language is one more file |
| `src-tauri/src/shell.rs`         | The windows and what happens between them: sign-in, links, badge, notifications, zoom                    |
| `src-tauri/src/policy.rs`        | What a window of an installation may load; everything else goes to the system browser                    |
| `src-tauri/src/signin.rs`        | The sign-in through the system browser with a code that only this app can use                            |
| `src-tauri/src/check.rs`         | What the app asks an installation itself: the check of an address, the exchange of the sign-in's code    |
| `src-tauri/src/links.rs`         | `nacho://` links                                                                                         |
| `src-tauri/src/bridge.js`        | The app's end of the bridge to the page (`apps/web/src/lib/desktop.ts` is the other)                     |
| `src-tauri/src/commands.rs`      | What the pages may ask of the app; `capabilities/` and `build.rs` grant it                               |
| `src-tauri/src/menu.rs`          | Menu and tray                                                                                            |
| `src-tauri/src/texts.rs`         | The app's own texts in the language of the system, for the menu, the tray, the questions and `src/`      |
| `src-tauri/src/media.rs`         | Microphone, camera, screen: on which systems the page gets them, the question, the web view's answer     |
| `src-tauri/src/dialog.rs`        | The system's dialogs for the app's questions                                                             |
| `src-tauri/src/update.rs`        | The app's own updates: the check, the download, the question and the restart                             |
| `src-tauri/Info.plist`, `macos/` | What macOS wants for microphone and camera: the reasons in German and English, the entitlements          |
| `src-tauri/icons/`               | The app's icon: `npx tauri icon` on the logo as a PNG of 1024 pixels, cut like the web's `icon-512.png`  |

## By hand, before every release

Not yet automated: tests of the window in CI and signed packages follow with #148 (specification 7.5). On
macOS, Windows and Linux, with the packages of the release (or of a run of the workflow):

1. Install the package, past the warnings of an unsigned one (above). The first-run screen appears; an address that is
   not Nacho's is refused with a reason.
2. Add an installation and sign in: the system browser opens, signs in (with a passkey or a password manager where
   set up), names the account and asks whether the app may sign in; after the click it hands back to the app, which
   opens signed in. Try registering as well, and once with the browser already signed in.
3. Close the window, have someone send a direct message: a notification appears, and the number on the icon (on
   Windows the dot on the taskbar button) and the tooltip of the tray change. A click on the notification opens the
   message.
4. Open a `nacho://<host>/s/<slug>` link from another app: the window shows that page. A link to an installation the
   app does not know offers to add it.
5. A link in a message to another site opens in the system browser; an attachment opens in a window of the app or
   lands in the downloads.
6. Menu: the quick switcher and the shortcuts dialog open, zoom changes and is still set after a restart, "Start at
   login" starts the app hidden at the next login, "Switch installation" shows the list.
7. A misspelled word in the composer is marked, in the language of the system.
8. Signing out in the app ends the session in the browser it came from, and the other way round.
9. Remove the installation on the first-run screen and add it again: the app asks for the sign-in anew. A second
   installation on the same host under another port is refused.
10. On Windows: the session cookie `__Host-nacho-session`, which the app gives an explicit `Domain` (the installation's
    host, `src-tauri/src/signin.rs`), stays with that host and does not reach its subdomains. Chromium refuses a
    `__Host-` cookie with a `Domain` from a server; whether WebView2 keeps it from the app as a host-only cookie is not
    documented. The read-back after the sign-in catches a refusal, not a cookie widened to subdomains: check it in the
    web view's developer tools (Application, Cookies) with an installation that has a subdomain.
11. The update, with a pre-release before the release ("Rehearsing a release") and the app of the release before
    installed from the `.dmg`, the `-setup.exe` and as an AppImage: "Check for updates …" downloads the new version
    and asks; "Later" leaves the entry "Restart to update to …", "Restart now" starts the new version with its window
    shown, still signed in, without a warning of Gatekeeper or SmartScreen and with notifications still allowed, and
    "Check for updates …" then says that the app is up to date. On macOS, microphone and camera are still allowed: a
    clip records without a question of the app; note whether macOS itself asks again ("Unsigned until #148"). Once without a click: start the app and close its
    window within the first minute; a notification says that the version is ready, and the question comes with the
    window. An app from the `.msi`, a `.deb` or an `.rpm` names the version and opens the page of the release. After
    the release itself is published, one app of the release before updates once more; if it does not, make the last
    release with a `latest.json` the latest again (README, "Release").
12. Pre-release versions, from the first pre-release after a published release with a `latest.json` on, with the
    pre-release on offer and the app of the release before, installed as in step 11: "Receive pre-release versions"
    asks first, and "Cancel" leaves the entry without its mark; "Turn on" marks it and leads to the pre-release at once,
    as in step 11. After the restart the entry still has its mark. Turned off again, the app says nothing and stays on
    the pre-release, "Check for updates …" then says that it is up to date, and the release replaces it once it is
    published. Turned off before the restart, the entry about updates offers the pre-release no more. An app from the
    `.msi`, a `.deb` or an `.rpm` has no such entry.
13. Dragging with the mouse: a channel and a direct message into a group of the sidebar and back out, a link of a
    conversation to another place, a file onto the composer. A file dropped next to the composer changes nothing.
14. Clips and calls on macOS, with a real microphone and camera and a second person in a browser:
    1. "Record audio" in the composer: the app asks whether the installation may use microphone and camera. "Don't
       Allow" opens nothing, and the composer says so; "Try again" asks once more. After "Allow", macOS asks for the
       microphone with Nacho's reason.
    2. Record a clip with sound and one with video, listen to each, send them: both play in the browser of the other
       person, with sound and picture.
    3. Start a call in the app and join it in the browser: sound and picture arrive on both sides. A screen shared in
       the browser is shown in the app.
    4. Start a call in the browser: it rings in the app's window, and "Join" there and on the entry in the history joins.
    5. Minimize the window during a call: the call goes on. Close it: the other person sees that the app has left, and
       macOS shows neither microphone nor camera in use any more (a camera that was just being turned on: within 15
       seconds). Close it during a recording: what was recorded waits
       at the composer.
    6. Turn the microphone off for Nacho in System Settings → Privacy & Security → Microphone: the page names the
       settings of the system. Turned on again, a clip records. The same with the camera.
    7. Quit the app and start it again: neither the app nor macOS asks.
    8. Remove the installation and add it again: the app asks once more.

    On Windows and Linux, the app offers neither: no buttons to record at the composer, no phone in the header, and the
    entry of a running call has no "Join". Whoever has tried both there with a real microphone and camera names them in
    `src-tauri/src/media.rs` (specification 9).

15. Sharing the screen on macOS 15 or later, with a second person in a browser. Note the version of macOS:
    1. "Share the screen" in the header of a conversation: the system's picker appears, and neither the app nor macOS
       asks for a permission. Cancel it: nothing has started, and no message appears. Click again: the picker is back.
    2. Choose a window. The browser shows "Screen sharing" and, after "Watch", the window, sharp enough to read small
       text. Stop with the button in the app: the picture is gone in the browser.
    3. The same with a whole screen. Stop it this time in the system, in the menu bar: the app no longer says that it
       shares, and the picture is gone in the browser.
    4. In a call, share a window and close that window: the sharing ends in the app and in the browser, and the call
       goes on.
    5. Share in a call and minimize the app's window: the browser still sees the screen. Close the app's window: the
       browser sees that the app has left, and macOS shows no sharing in the menu bar any more.
    6. After an update of the app (step 11), share once more: macOS asks for no permission.

    On macOS 14 and older, on Windows and on Linux, the app has no button to share the screen, and screens shared in a
    browser are shown where it offers calls. Whoever has tried it on another system, in a call with a browser on the
    other side, names it in `src-tauri/src/media.rs` (specification 9).
