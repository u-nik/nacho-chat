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

The app's identifier is `io.github.u-nik.nacho` (`src-tauri/tauri.conf.json`). It names the folder of its settings and
its web view's data and is how the systems know the app; the signed packages of #148 keep it.

On macOS, `nacho://` links reach only an app in a bundle that Launch Services knows. `task desktop:dev` runs the bare
binary; for links, build the bundle (`npx tauri build --debug --bundles app`) and start it once.

### In CI and in a release

CI runs the checks and builds the packages on macOS, Windows and Linux (`.github/workflows/desktop.yml`) for pull
requests that touch the app, the web client's end of the bridge (`apps/web/src/lib/desktop*.ts`), the workflows or
`Taskfile.yml`, for `main` and by hand (Actions → Desktop client → Run workflow). A run keeps its packages as workflow
artifacts for 14 days, to be tried with the list below:

| Artifact                  | Packages                                                                            |
| ------------------------- | ----------------------------------------------------------------------------------- |
| `desktop-macos-universal` | `.dmg` for Apple silicon and Intel                                                  |
| `desktop-windows-x64`     | `-setup.exe` (NSIS) and `.msi`, which administrators deploy                         |
| `desktop-linux-x64`       | AppImage, `.deb`, `.rpm`; built on Ubuntu 22.04, they need its glibc or a newer one |
| `desktop-linux-arm64`     | The same for arm64                                                                  |

Every release carries the same packages with the version of its tag, their cosign signature bundles and `SHA256SUMS`
(`.github/workflows/release.yml`). A pre-release such as `1.2.0-rc.1` ships without the `.msi`: WiX takes only a numeric
pre-release. The version is that of `package.json`, which release-please raises with the chart's; `tauri.conf.json` and
`build.rs` take it from there, and Cargo's stays `0.0.0`.

### Unsigned until #148

The packages are not signed for the systems yet, and the systems say so:

- macOS: the app carries an ad-hoc signature only (`bundle.macOS.signingIdentity: "-"`). Opened the first time, macOS
  refuses it ("Apple could not verify …"); System Settings → Privacy & Security → "Open Anyway", confirmed once more,
  starts it, and from then on it opens like any app. Without that signature, macOS would call the downloaded app
  damaged and offer no way to open it.
- Windows: SmartScreen warns about an unknown publisher; "More info" → "Run anyway" installs it.
- Linux: AppImage, `.deb` and `.rpm` carry no signature that the systems check.

The release notes say the same. Signing, notarization and updates follow with #148.

## Where things are

| Path                                | What                                                                                                     |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `src/`                              | The first-run screen: the installations the app knows, a field for another one, the wait for the sign-in |
| `src-tauri/src/shell.rs`            | The windows and what happens between them: sign-in, links, badge, notifications, zoom                    |
| `src-tauri/src/policy.rs`           | What a window of an installation may load; everything else goes to the system browser                    |
| `src-tauri/src/signin.rs`           | The sign-in through the system browser with a code that only this app can use                            |
| `src-tauri/src/check.rs`            | What the app asks an installation itself: the check of an address, the exchange of the sign-in's code    |
| `src-tauri/src/links.rs`            | `nacho://` links                                                                                         |
| `src-tauri/src/bridge.js`           | The app's end of the bridge to the page (`apps/web/src/lib/desktop.ts` is the other)                     |
| `src-tauri/src/commands.rs`         | What the pages may ask of the app; `capabilities/` and `build.rs` grant it                               |
| `src-tauri/src/menu.rs`, `texts.rs` | Menu, tray and their texts in German and English                                                         |
| `src-tauri/icons/`                  | The app's icon: `npx tauri icon` on the logo as a PNG of 1024 pixels, cut like the web's `icon-512.png`  |

## By hand, before every release

Not yet automated: tests of the window in CI, signed packages and updates follow with #148 (specification 7.5). On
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
