import { callsOnPage } from "./calls.ts";
import { offersDevices } from "./desktop.ts";
import { publicConfig } from "./public-config.ts";

// Whether this page offers calls (callsOnPage); it does not change while the page lives.
export const callsHere = callsOnPage({
  installation: publicConfig.calls,
  devices: offersDevices("microphone", "camera"),
  webRtc: typeof RTCPeerConnection === "function",
});

// Whether the person can show their screen from here. A phone's browser cannot, and the desktop app only where it names
// the screen (specification 3.16); where there are calls, the page shows the screens of others all the same.
export const sharesScreenHere =
  offersDevices("screen") && typeof navigator.mediaDevices?.getDisplayMedia === "function";
