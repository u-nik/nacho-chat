import { create } from "zustand";
import { TYPING_SHOWN_MS } from "@/constants/chat";
import { nextExpiry, type TypingState, typingKey, withoutExpired, withoutTypist, withTypist } from "@/lib/typing";
import type { RealtimeEvent } from "./events";

type TypingEvent = Extract<RealtimeEvent, { type: "typing" }>;

interface TypingStore {
  typing: TypingState;
  // Jemand tippt oder hat aufgehört.
  heard: (event: TypingEvent) => void;
  // Eine Nachricht der Person ist eingetroffen: Was sie tippte, steht jetzt im Verlauf.
  sent: (conversationId: string, threadRootId: string | null, memberId: string) => void;
  // Ohne Verbindung erfährt der Tab nicht mehr, wer aufhört.
  clear: () => void;
}

let timer: ReturnType<typeof setTimeout> | undefined;

// Die Anzeige verschwindet von selbst: Der Wecker steht immer auf der Frist, die als nächste abläuft.
function schedule(state: TypingState, expire: () => void): void {
  clearTimeout(timer);
  const next = nextExpiry(state);
  if (next !== null) {
    timer = setTimeout(expire, Math.max(next - Date.now(), 0));
  }
}

// Wer gerade wo tippt: flüchtig, nur aus Events der Verbindung.
export const useTypingStore = create<TypingStore>((set, get) => {
  const update = (change: (state: TypingState) => TypingState) => {
    const typing = change(get().typing);
    if (typing !== get().typing) {
      set({ typing });
    }
    schedule(typing, () => update((state) => withoutExpired(state, Date.now())));
  };
  return {
    typing: {},
    heard: (event) => {
      const key = typingKey(event.conversationId, event.threadRootId);
      update((state) =>
        event.stopped
          ? withoutTypist(state, key, event.member.id)
          : withTypist(state, key, {
              memberId: event.member.id,
              name: event.member.name,
              until: Date.now() + TYPING_SHOWN_MS,
            }),
      );
    },
    sent: (conversationId, threadRootId, memberId) =>
      update((state) => withoutTypist(state, typingKey(conversationId, threadRootId), memberId)),
    clear: () => update(() => ({})),
  };
});
