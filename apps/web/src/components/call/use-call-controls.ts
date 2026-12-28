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
import { useMessages } from "@/messages";

export interface CallControls {
  microphone: () => void;
  camera: () => void;
  screen: () => void;
  device: (kind: CallDevice, deviceId: string) => void;
  leave: () => void;
}

// What the buttons of a call do; what the browser refuses is said in a toast.
export function useCallControls(): CallControls {
  const texts = useMessages().call;
  const report = useCallback(
    (error: unknown) => {
      if (!(error instanceof CallProblem)) {
        return;
      }
      const text =
        error.reason === "screen_taken" ? texts.screenTaken({ name: error.by }) : texts.problem[error.reason];
      toast.warning(text, { duration: ERROR_TOAST_MS, testId: `toast-call-${error.reason}` });
    },
    [texts],
  );
  return {
    microphone: () => void toggleMicrophone().catch(report),
    camera: () => void toggleCamera().catch(report),
    screen: () => void toggleScreen().catch(report),
    device: (kind, deviceId) => void chooseDevice(kind, deviceId).catch(report),
    leave: () => void leaveCall(),
  };
}
