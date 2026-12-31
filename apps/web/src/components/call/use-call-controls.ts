import { useCallback } from "react";
import { toast } from "sonner";
import { ERROR_TOAST_MS } from "@/constants/app";
import {
  type CallDevice,
  CallProblem,
  chooseDevice,
  leaveCall,
  toggleCamera,
  toggleMicrophone,
  toggleScreen,
} from "@/lib/call-session";
import { inDesktopApp } from "@/lib/desktop";
import { formatList } from "@/lib/format";
import { useLocale, useMessages } from "@/messages";

export interface CallControls {
  microphone: () => void;
  camera: () => void;
  screen: () => void;
  device: (kind: CallDevice, deviceId: string) => void;
  leave: () => void;
}

// What the buttons of a call do; what the browser or the system refuses is said in a toast.
export function useCallControls(): CallControls {
  const texts = useMessages().call;
  const locale = useLocale();
  const report = useCallback(
    (error: unknown) => {
      if (!(error instanceof CallProblem)) {
        return;
      }
      const { reason } = error;
      const text =
        reason === "screen_taken"
          ? texts.screenTaken({ names: formatList(locale, error.by) })
          : inDesktopApp() && (reason === "microphone" || reason === "camera")
            ? texts.problemInApp[reason]
            : texts.problem[reason];
      toast.warning(text, { duration: ERROR_TOAST_MS, testId: `toast-call-${reason}` });
    },
    [texts, locale],
  );
  return {
    microphone: () => void toggleMicrophone().catch(report),
    camera: () => void toggleCamera().catch(report),
    screen: () => void toggleScreen().catch(report),
    device: (kind, deviceId) => void chooseDevice(kind, deviceId).catch(report),
    leave: () => void leaveCall(),
  };
}
