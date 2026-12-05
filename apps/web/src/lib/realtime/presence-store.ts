import { create } from "zustand";
import { PRESENCE_STALE_MS } from "@/constants/chat";
import type { components } from "@/lib/api/schema";
import { nextStale, type PresenceState, withHeard, withoutStale } from "@/lib/presence";

interface PresenceStore {
  // Der zuletzt gemeldete Status je Mitglied eines Space. Wer fehlt, nach dem hat der Tab nicht gefragt, noch keine Antwort oder zu lange keine mehr.
  statuses: PresenceState;
  heard: (spaceId: string, members: readonly components["schemas"]["MemberPresence"][]) => void;
  // Ohne Verbindung gilt nichts mehr; die nächste fragt neu.
  clear: () => void;
}

let timer: ReturnType<typeof setTimeout> | undefined;

// Ein Status verfällt von selbst: Der Wecker steht immer auf dem, der als nächster zu alt wird.
function schedule(state: PresenceState, expire: () => void): void {
  clearTimeout(timer);
  const next = nextStale(state, PRESENCE_STALE_MS);
  if (next !== null) {
    timer = setTimeout(expire, Math.max(next - Date.now(), 0));
  }
}

// Wer online, abwesend oder offline ist: flüchtig, nur aus Events der Verbindung.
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
