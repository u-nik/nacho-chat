import { useHotkey } from "@tanstack/react-hotkeys";
import { useEffect } from "react";
import { toast } from "sonner";
import { ERROR_TOAST_MS } from "@/constants/app";
import { HOTKEYS } from "@/constants/hotkeys";
import { forgetEnd, forgetScreenGone, useCallStore } from "@/lib/call-session";
import { useMessages } from "@/messages";
import { CallDock } from "./call-dock";
import { useCallControls } from "./use-call-controls";

// What belongs to the call of this tab wherever the person is: the compact view, the microphone's keyboard shortcut and
// a word when the call ended without them leaving, or when their screen went off.
export function CallHost() {
  const texts = useMessages().call;
  const live = useCallStore((state) => state.status === "live");
  const end = useCallStore((state) => state.end);
  const screenGone = useCallStore((state) => state.screenGone);
  const controls = useCallControls();
  useHotkey(live ? HOTKEYS["call.microphone"] : null, controls.microphone);
  useEffect(() => {
    if (end !== null) {
      toast.info(texts.end[end], { testId: `toast-call-end-${end}` });
      forgetEnd();
    }
  }, [end, texts]);
  useEffect(() => {
    if (screenGone !== null) {
      toast.warning(texts.screenGone[screenGone], {
        duration: ERROR_TOAST_MS,
        testId: `toast-call-screen_${screenGone}`,
      });
      forgetScreenGone();
    }
  }, [screenGone, texts]);
  return <CallDock />;
}
