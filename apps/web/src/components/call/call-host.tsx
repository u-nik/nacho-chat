import { useHotkey } from "@tanstack/react-hotkeys";
import { useEffect } from "react";
import { toast } from "sonner";
import { ERROR_TOAST_MS } from "@/constants/app";
import { HOTKEYS } from "@/constants/hotkeys";
import { forgetEnd, forgetTakenBack, useCallStore } from "@/lib/call-session";
import { useMessages } from "@/messages";
import { CallDock } from "./call-dock";
import { useCallControls } from "./use-call-controls";

// What belongs to the call of this tab wherever the person is: the compact view, the microphone's keyboard shortcut and
// a word when the call ended without them leaving, or when their screen went back.
export function CallHost() {
  const texts = useMessages().call;
  const live = useCallStore((state) => state.status === "live");
  const end = useCallStore((state) => state.end);
  const takenBack = useCallStore((state) => state.screenTakenBack);
  const controls = useCallControls();
  useHotkey(live ? HOTKEYS["call.microphone"] : null, controls.microphone);
  useEffect(() => {
    if (end !== null) {
      toast.info(texts.end[end], { testId: `toast-call-end-${end}` });
      forgetEnd();
    }
  }, [end, texts]);
  useEffect(() => {
    if (takenBack) {
      toast.warning(texts.screenTakenBack, { duration: ERROR_TOAST_MS, testId: "toast-call-screen_taken_back" });
      forgetTakenBack();
    }
  }, [takenBack, texts]);
  return <CallDock />;
}
