import { useEffect } from "react";
import { presenceKey } from "@/lib/presence";
import type { PresenceStatus } from "@/types";
import { usePresenceStore } from "./presence-store";
import { signals } from "./signals";

// Der Status eines Mitglieds, solange ihn jemand zeigt: Der Tab fragt den Server nur nach denen, die zu sehen sind. null: noch unbekannt.
export function usePresence(spaceId: string, memberId: string | null): PresenceStatus | null {
  useEffect(() => (memberId === null ? undefined : signals.watch(spaceId, memberId)), [spaceId, memberId]);
  return usePresenceStore((state) =>
    memberId === null ? null : (state.statuses[presenceKey(spaceId, memberId)]?.status ?? null),
  );
}
