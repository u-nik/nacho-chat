import { create } from "zustand";
import { PRESENCE_STALE_MS } from "@/constants/chat";
import type { components } from "@/lib/api/schema";
import { nextStale, type PresenceState, withHeard, withoutStale } from "@/lib/presence";

interface PresenceStore {
  // The last reported status per member of a Space. A member who is missing has not been asked about by the tab, has
  // had no answer yet, or none for too long.
  statuses: PresenceState;
  heard: (spaceId: string, members: readonly components["schemas"]["MemberPresence"][]) => void;
  // Without a connection nothing is valid any more; the next one asks again.
  clear: () => void;
}

let timer: ReturnType<typeof setTimeout> | undefined;

// A status expires on its own: the timer is always set for the one that goes stale next.
function schedule(state: PresenceState, expire: () => void): void {
  clearTimeout(timer);
  const next = nextStale(state, PRESENCE_STALE_MS);
  if (next !== null) {
    timer = setTimeout(expire, Math.max(next - Date.now(), 0));
  }
}

// Who is online, away or offline: ephemeral, only from the connection's events.
export const usePresenceStore = create<PresenceStore>((set, get) => {
  const update = (change: (state: PresenceState) => PresenceState) => {
    const statuses = change(get().statuses);
    if (statuses !== get().statuses) {
      set({ statuses });
    }
    schedule(statuses, () => update((state) => withoutStale(state, Date.now(), PRESENCE_STALE_MS)));
  };
  return {
    statuses: {},
    heard: (spaceId, members) => update((state) => withHeard(state, spaceId, members, Date.now())),
    clear: () => update((state) => (Object.keys(state).length === 0 ? state : {})),
  };
});
