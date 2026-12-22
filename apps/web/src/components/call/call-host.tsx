import { useHotkey } from "@tanstack/react-hotkeys";
import { useEffect } from "react";
import { toast } from "sonner";
import { HOTKEYS } from "@/constants/hotkeys";
import { forgetEnd, useCallStore } from "@/lib/call-session";
import { useMessages } from "@/messages";
import { CallDock } from "./call-dock";
import { useCallControls } from "./use-call-controls";

// What belongs to the call of this tab wherever the person is: the compact view, the microphone's keyboard shortcut and
// a word when the call ended without them leaving.
export function CallHost() {
  const texts = useMessages().call;
  const live = useCallStore((state) => state.status === "live");
  const end = useCallStore((state) => state.end);
  const controls = useCallControls();
  useHotkey(live ? HOTKEYS["call.microphone"] : null, controls.microphone);
  useEffect(() => {
    if (end !== null) {
      toast.info(texts.end[end], { testId: `toast-call-end-${end}` });
      forgetEnd();
    }
  }, [end, texts]);
  return <CallDock />;
}
