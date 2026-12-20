// How this browser puts the app on the device (docs/specification.md 3.16). "installed": the page runs as the installed
// app, or in the desktop app (src/lib/browser-install.ts). "prompt": the browser offers to install it (`beforeinstallprompt`), and the account menu asks it to. "home-screen":
// Safari on iPhone and iPad installs only through its share menu, which no page can open; the profile explains the way,
// because notifications there need it (3.14). "none": the browser offers nothing, or not yet.
export type InstallWay = "installed" | "prompt" | "home-screen" | "none";

// `inBrowser`: the display mode is `browser`, a tab and no app window. `standalone` is `navigator.standalone`, which only
// the browsers on iPhone and iPad know: true in the app on the Home Screen, false in a tab. `offered`: the browser's
// offer is waiting.
export function installWay(browser: { inBrowser: boolean; standalone: unknown; offered: boolean }): InstallWay {
  if (browser.standalone === true || !browser.inBrowser) {
    return "installed";
  }
  if (browser.offered) {
    return "prompt";
  }
  return browser.standalone === false ? "home-screen" : "none";
}
