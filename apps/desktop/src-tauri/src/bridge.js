// The app's end of the bridge to the page of an installation (docs/specification.md 3.16); the page's end is
// apps/web/src/lib/desktop.ts with the contract in apps/web/src/lib/desktop-protocol.ts. The app puts this script into
// its window before the page's scripts run; only the installation's own page gets `nachoDesktop`. The app replaces
// __NACHO_ORIGIN__ with the installation's origin.
(() => {
  const origin = __NACHO_ORIGIN__;
  if (window.location.origin !== origin || window.top !== window) {
    return;
  }
  const invoke = (command, args) => window.__TAURI_INTERNALS__.invoke(command, args);
  // A page that holds a lock is not frozen while its window is hidden (Chromium in WebView2): it keeps the real-time
  // connection. The lock is never released; macOS has a setting for the same (src/shell.rs, open_main).
  void navigator.locks?.request("nacho-desktop-keep-alive", () => new Promise(() => {}));
  const listeners = new Set();
  // The app hands its requests over here (src/shell.rs, deliver).
  Object.defineProperty(window, "__nachoDesktopDeliver", {
    value: (request) => {
      for (const listener of listeners) {
        try {
          listener(request);
        } catch {
          // One listener that fails does not keep the request from the others.
        }
      }
    },
  });
  Object.defineProperty(window, "nachoDesktop", {
    value: Object.freeze({
      version: 1,
      setBadge: async (count) => {
        await invoke("desktop_badge", { count: Number.isSafeInteger(count) && count > 0 ? count : 0 });
      },
      notify: async (notice) => (await invoke("desktop_notify", { notice })) === true,
      listen: (listener) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    }),
  });
})();
