import {
  type CallDevice,
  CallProblem,
  chooseDevice,
  leaveCall,
  toggleCamera,
  toggleMicrophone,
  toggleScreen,
} from "@/lib/call-session";
import { useCallProblem } from "./use-call-problem";

export interface CallControls {
  microphone: () => void;
  camera: () => void;
  screen: () => void;
  device: (kind: CallDevice, deviceId: string) => void;
  leave: () => void;
}

// What the buttons of a call do; what the browser or the system refuses is said in a toast.
export function useCallControls(): CallControls {
  const say = useCallProblem();
  const report = (error: unknown) => {
    if (error instanceof CallProblem) {
      say(error);
    }
  };
  return {
    microphone: () => void toggleMicrophone().catch(report),
    camera: () => void toggleCamera().catch(report),
    screen: () => void toggleScreen().catch(report),
    device: (kind, deviceId) => void chooseDevice(kind, deviceId).catch(report),
    leave: () => void leaveCall(),
  };
}
