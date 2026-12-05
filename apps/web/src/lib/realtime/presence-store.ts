import { create } from "zustand";
import type { components } from "@/lib/api/schema";

type Schemas = components["schemas"];
export type PresenceStatus = Schemas["PresenceStatus"];

export function presenceKey(spaceId: string, memberId: string): string {
  return `${spaceId}:${memberId}`;
}

interface PresenceStore {
  // Der zuletzt gemeldete Status je Mitglied eines Space. Wer fehlt, nach dem hat der Tab nicht gefragt oder noch keine Antwort.
  statuses: Readonly<Record<string, PresenceStatus>>;
  heard: (spaceId: string, members: readonly Schemas["MemberPresence"][]) => void;
  // Ohne Verbindung gilt nichts mehr; die nächste fragt neu.
  clear: () => void;
}

// Wer online, abwesend oder offline ist: flüchtig, nur aus Events der Verbindung.
export const usePresenceStore = create<PresenceStore>((set, get) => ({
  statuses: {},
  heard: (spaceId, members) => {
    const current = get().statuses;
    const changed = members.filter((member) => current[presenceKey(spaceId, member.memberId)] !== member.status);
    if (changed.length === 0) {
      return;
    }
    const statuses = { ...current };
    for (const member of changed) {
      statuses[presenceKey(spaceId, member.memberId)] = member.status;
    }
    set({ statuses });
  },
  clear: () => {
    if (Object.keys(get().statuses).length > 0) {
      set({ statuses: {} });
    }
  },
}));
