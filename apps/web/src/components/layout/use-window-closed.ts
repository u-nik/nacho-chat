import { useEffect } from "react";
import { closeCall } from "@/lib/call-session";
import { closeClip } from "@/lib/clip-recorder";
import { onDesktopRequest } from "@/lib/desktop";

// Closing the desktop app's window only hides it, and its page goes on for the real-time connection. Nobody sees any more
// that microphone and camera are on: the page leaves the call and ends the recording, as a closed tab would.
export function useWindowClosed(): void {
  useEffect(
    () =>
      onDesktopRequest((request) => {
        if (request.type === "closed") {
          closeCall();
          closeClip();
        }
      }),
    [],
  );
}
