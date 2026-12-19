import { inDesktopApp } from "./desktop.ts";
import { type InstallWay, installWay } from "./install.ts";

// The only place that talks to the browser about installing the app: its offer and the display mode.

// The browser's offer to install the app. Only browsers based on Chromium make it; TypeScript's DOM library lacks the
// type.
interface InstallOffer extends Event {
  prompt: () => Promise<unknown>;
  readonly userChoice: Promise<unknown>;
}

const BROWSER_MODE = "(display-mode: browser)";

let offer: InstallOffer | null = null;
const watchers = new Set<() => void>();

function changed(): void {
  for (const watcher of watchers) {
    watcher();
  }
}

function isOffer(event: Event): event is InstallOffer {
  return typeof (event as Partial<InstallOffer>).prompt === "function";
}

// Listens for the browser's offer from the start of the page: it can arrive before the app has rendered anything. The
// browser's own hint stays: the page does not cancel the event.
export function listenForInstall(): void {
  window.addEventListener("beforeinstallprompt", (event) => {
    if (isOffer(event)) {
      offer = event;
      changed();
    }
  });
  window.addEventListener("appinstalled", () => {
    offer = null;
    changed();
  });
  // Installing can move the tab into the app's window.
  window.matchMedia(BROWSER_MODE).addEventListener("change", changed);
}

// The desktop app counts as the installed app: it has its own icon and badge, and nothing offers to install it.
export function currentInstallWay(): InstallWay {
  if (inDesktopApp()) {
    return "installed";
  }
  return installWay({
    inBrowser: window.matchMedia(BROWSER_MODE).matches,
    standalone: (navigator as { standalone?: unknown }).standalone,
    offered: offer !== null,
  });
}

export function watchInstallWay(watcher: () => void): () => void {
  watchers.add(watcher);
  return () => {
    watchers.delete(watcher);
  };
}

// Asks the browser to install the app. An offer holds once: whatever the person answers, it is used up, and the browser
// makes a new one when it wants to.
export async function install(): Promise<void> {
  const current = offer;
  if (current === null) {
    return;
  }
  offer = null;
  changed();
  try {
    await current.prompt();
    await current.userChoice;
  } catch {
    // The browser no longer takes the offer (shown already, page changed). There is nothing to report: the menu has
    // stopped offering it.
  }
}
