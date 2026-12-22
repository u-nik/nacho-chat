import type { Track } from "livekit-client";
import { useEffect, useRef } from "react";
import { cn } from "@/lib/utils";

interface CallVideoProps {
  track: Track;
  // A screen shows whole; a camera fills its tile.
  fit: "contain" | "cover";
  // The person's own camera shows mirrored, as in a mirror.
  mirrored?: boolean;
  className?: string;
}

// A camera or a screen in the call. The sound runs separately (call-session.ts): a video never plays it.
export function CallVideo({ track, fit, mirrored = false, className }: CallVideoProps) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const element = ref.current;
    if (element === null) {
      return;
    }
    track.attach(element);
    return () => {
      track.detach(element);
    };
  }, [track]);
  return (
    <video
      ref={ref}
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
