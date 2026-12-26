import { useEffect } from "react";
import { LIMITS } from "@/constants/limits";
import type { AttachmentPlace } from "@/lib/attachments";
import { useCallStore } from "@/lib/call-session";
import { type ClipState, discardClip, endClip, leaveClip, startClip, useClipStore } from "@/lib/clip-recorder";
import type { ClipKind } from "@/lib/clips";
import type { Attachments } from "./use-attachments";

// Why no recording can begin now.
export type ClipObstacle = "call" | "recording" | "full";

export interface ClipControls {
  state: ClipState | null;
  // A clip is being recorded or waits for a decision: no message goes out without it.
  pending: boolean;
  obstacle: ClipObstacle | null;
  start: (kind: ClipKind) => void;
  stop: () => void;
  // Takes away what is there: the question for access, the recording, the clip or the error.
  discard: () => void;
  // Hands the clip over to the files of the composer.
  attach: () => void;
}

// The clip on the composer of a conversation or a thread. The devices are let go of as soon as the composer is left; the
// clip stays in the tab, like the files, until the person comes back.
export function useClip(place: AttachmentPlace, attachments: Attachments): ClipControls {
  const { key } = place;
  const state = useClipStore((store) => store.places[key]?.state ?? null);
  const elsewhere = useClipStore((store) => store.active !== null && store.active !== key);
  const inCall = useCallStore((call) => call.status !== "idle");
  const pending = state !== null && state.phase !== "failed";

  useEffect(() => () => leaveClip(key), [key]);

  return {
    state,
    pending,
    obstacle: inCall
      ? "call"
      : pending || elsewhere
        ? "recording"
        : attachments.items.length >= LIMITS.attachmentsPerMessage
          ? "full"
          : null,
    start: (kind) => void startClip(place, kind),
    stop: () => endClip("stopped"),
    discard: () => discardClip(key),
    attach: () => {
      // If the field has no room any more, it says so, and the clip waits here.
      if (state?.phase === "review" && attachments.add([state.clip.file], state.clip.media)) {
        discardClip(key);
      }
    },
  };
}
