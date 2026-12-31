import { callsOnPage } from "./calls.ts";
import { offersDevices } from "./desktop.ts";
import { publicConfig } from "./public-config.ts";

// Whether this page offers calls (callsOnPage); it does not change while the page lives.
export const callsHere = callsOnPage({
  installation: publicConfig.calls,
  devices: offersDevices("microphone", "camera"),
  webRtc: typeof RTCPeerConnection === "function",
});
