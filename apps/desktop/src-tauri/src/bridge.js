// The app's end of the bridge to the page of an installation (docs/specification.md 3.16); the page's end is
// apps/web/src/lib/desktop.ts with the contract in apps/web/src/lib/desktop-protocol.ts. The app puts this script into
// its window before the page's scripts run; only the installation's own page gets `nachoDesktop`. The app replaces
// __NACHO_ORIGIN__ with the installation's origin and __NACHO_MEDIA__ with the devices its page may offer clips and
// calls with on this system, and the screen where it may share that (src/media.rs).
(() => {
  const origin = __NACHO_ORIGIN__;
  const media = __NACHO_MEDIA__;
  if (window.location.origin !== origin || window.top !== window) {
    return;
  }
  const invoke = (command, args) => window.__TAURI_INTERNALS__.invoke(command, args);
  // A page that holds a lock is not frozen while its window is hidden (Chromium in WebView2): it keeps the real-time
  // connection. The lock is never released; macOS has a setting for the same (src/shell.rs, open_main).
  void navigator.locks?.request("nacho-desktop-keep-alive", () => new Promise(() => {}));
  const listeners = new Set();
  // Requests that came while the page had no listener yet, because it was still loading: they wait for the listeners
  // the page registers when it starts, at most a minute and the last ten. A request that a listener heard does not
  // wait: a listener registered anew does not get it again. That the window was closed waits for nobody either: a page
  // without a listener has nothing open yet, and later the window may be on the screen again.
  const WAIT_MS = 60_000;
  const MAX_WAITING = 10;
  let waiting = [];
  const deliver = (request) => {
    for (const listener of listeners) {
      try {
        listener(request);
      } catch {
        // One listener that fails does not keep the request from the others.
      }
    }
  };
  const flush = () => {
    const now = Date.now();
    const due = waiting.filter((entry) => now - entry.at < WAIT_MS);
    waiting = [];
    for (const entry of due) {
      deliver(entry.request);
    }
  };
  // The app hands its requests over here (src/shell.rs, deliver).
  Object.defineProperty(window, "__nachoDesktopDeliver", {
    value: (request) => {
      if (listeners.size === 0) {
        if (request.type === "closed") {
          return;
        }
        waiting = [...waiting, { request, at: Date.now() }].slice(-MAX_WAITING);
        return;
      }
      deliver(request);
    },
  });
  Object.defineProperty(window, "nachoDesktop", {
    value: Object.freeze({
      version: 1,
      setBadge: async (count) => {
        await invoke("desktop_badge", { count: Number.isSafeInteger(count) && count > 0 ? count : 0 });
      },
      notify: async (notice) => (await invoke("desktop_notify", { notice })) === true,
      // What the page may open, microphone and camera once the app has said yes; without either, the page offers no clips
      // and no calls.
      ...(media.length > 0 && {
        media: Object.freeze(media),
        requestMedia: async () => (await invoke("desktop_media")) === true,
      }),
      listen: (listener) => {
        listeners.add(listener);
        // Once the page has registered what it registers along with this listener.
        if (waiting.length > 0) {
          setTimeout(flush, 0);
        }
        return () => {
          listeners.delete(listener);
        };
      },
    }),
  });
})();
