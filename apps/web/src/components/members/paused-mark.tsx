import { useNotificationsPaused } from "@/lib/realtime/use-presence";
import { PausedIcon } from "./paused-icon";

// Says of a member whose status is shown next to it that their notifications are paused; nothing otherwise. Why and
// until when, nobody learns.
export function PausedMark({ spaceId, memberId }: { spaceId: string; memberId: string }) {
  return useNotificationsPaused(spaceId, memberId) ? <PausedIcon /> : null;
}
