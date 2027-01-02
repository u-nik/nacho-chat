import {
  type DesktopMedia,
  type DesktopNotice,
  type DesktopRequest,
  isDesktopShell,
  parseDesktopMedia,
  parseDesktopRequest,
} from "./desktop-protocol.ts";

// The only place that talks to the desktop app (src/lib/desktop-protocol.ts). In a browser there is no `nachoDesktop`,
// and everything here does nothing. `globalThis` is the window in a page; the unit tests run without one.

function shell() {
  const candidate: unknown = (globalThis as { nachoDesktop?: unknown }).nachoDesktop;
  return isDesktopShell(candidate) ? candidate : null;
}

// Whether the page runs in the desktop app. It does not change while the page lives: the app puts its object on the
// window before the page's scripts run.
export function inDesktopApp(): boolean {
  return shell() !== null;
}

// Whether the page may offer something that needs these devices, or the screen: in the app only what it names, in a
// browser always, which asks the person itself. It does not change while the page lives.
export function offersDevices(...needed: DesktopMedia[]): boolean {
  const current = shell();
  if (current === null) {
    return true;
  }
  const named = parseDesktopMedia(current.media);
  return needed.every((name) => named.includes(name));
}

// To be asked every time before the page opens microphone or camera: the app asks the person the first time and
// remembers a yes. False if they said no; true in a browser, which asks when the device opens.
export async function allowDevices(): Promise<boolean> {
  const request = shell()?.requestMedia;
  if (typeof request !== "function") {
    return true;
  }
  try {
    return (await request()) === true;
  } catch {
    return false;
  }
}

// The number on the app's icon (dock, taskbar) and in its tray; 0 removes it.
export async function setDesktopBadge(count: number): Promise<void> {
  try {
    await shell()?.setBadge(count);
  } catch {
    // Nothing depends on the badge: the counters in the app show the same.
  }
}

// Has the app show a notification; false if it did not (the person sits in front of its window) or could not.
export async function showDesktopNotification(notice: DesktopNotice): Promise<boolean> {
  try {
    return (await shell()?.notify(notice)) === true;
  } catch {
    return false;
  }
}

// What the app asks of the page: the message of a notification that was clicked, a command of its menu, letting go of
// microphone and camera with its window closed. Returns the way to stop listening.
export function onDesktopRequest(listener: (request: DesktopRequest) => void): () => void {
  const current = shell();
  if (current === null) {
    return () => {};
  }
  return current.listen((data) => {
    const request = parseDesktopRequest(data);
    if (request !== null) {
      listener(request);
    }
  });
}
