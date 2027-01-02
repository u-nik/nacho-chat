import type { Track } from "livekit-client";
import { type RefObject, useEffect, useRef } from "react";
import { cn } from "@/lib/utils";

interface CallVideoProps {
  track: Track;
  // A screen shows whole; a camera fills its tile.
  fit: "contain" | "cover";
  // The person's own camera shows mirrored, as in a mirror.
  mirrored?: boolean;
  className?: string;
  // For whoever does something with the element, such as showing it in full screen.
  ref?: RefObject<HTMLVideoElement | null>;
}

// A camera or a screen in the call. The sound runs separately (call-session.ts): a video never plays it.
export function CallVideo({ track, fit, mirrored = false, className, ref }: CallVideoProps) {
  const own = useRef<HTMLVideoElement>(null);
  const video = ref ?? own;
  useEffect(() => {
    const element = video.current;
    if (element === null) {
      return;
    }
    // An iPhone leaves a video paused when it comes back from full screen; what is live has no reason to stand still.
    const goOn = () => void element.play().catch(() => {});
    element.addEventListener("webkitendfullscreen", goOn);
    track.attach(element);
    return () => {
      element.removeEventListener("webkitendfullscreen", goOn);
      track.detach(element);
    };
  }, [track, video]);
  return (
    <video
      ref={video}
      autoPlay
      playsInline
      muted
      className={cn(
        "size-full",
        fit === "contain" ? "object-contain" : "object-cover",
        mirrored && "-scale-x-100",
        className,
      )}
    />
  );
}
