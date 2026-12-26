import { useEffect } from "react";
import { presenceKey } from "@/lib/presence";
import type { PresenceStatus } from "@/types";
import { usePresenceStore } from "./presence-store";
import { signals } from "./signals";

// A member's status while someone shows it: the tab asks the server only about the members that are visible. null: not
// known yet.
export function usePresence(spaceId: string, memberId: string | null): PresenceStatus | null {
  useEffect(() => (memberId === null ? undefined : signals.watch(spaceId, memberId)), [spaceId, memberId]);
  return usePresenceStore((state) =>
    memberId === null ? null : (state.statuses[presenceKey(spaceId, memberId)]?.status ?? null),
  );
}

// Whether the notifications of a member are paused, as far as the tab knows: whoever shows it shows their status as
// well, and with that has the tab ask about them.
export function useNotificationsPaused(spaceId: string, memberId: string | null): boolean {
  return usePresenceStore((state) =>
    memberId === null ? false : (state.statuses[presenceKey(spaceId, memberId)]?.paused ?? false),
  );
}
