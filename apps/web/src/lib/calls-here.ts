import { callsOnPage } from "./calls.ts";
import { inDesktopApp, offersDevices } from "./desktop.ts";
import { publicConfig } from "./public-config.ts";

// Whether this page offers calls (callsOnPage); it does not change while the page lives.
export const callsHere = callsOnPage({
  installation: publicConfig.calls,
  devices: offersDevices("microphone", "camera"),
  webRtc: typeof RTCPeerConnection === "function",
});

// Whether the person can show their screen from here. A phone's browser cannot, and the desktop app does not offer it
// (specification 9); both show the screens of others.
export const sharesScreenHere = !inDesktopApp() && typeof navigator.mediaDevices?.getDisplayMedia === "function";
