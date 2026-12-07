import { create } from "zustand";
import { TYPING_SHOWN_MS } from "@/constants/chat";
import { nextExpiry, type TypingState, typingKey, withoutExpired, withoutTypist, withTypist } from "@/lib/typing";
import type { RealtimeEvent } from "./events";

type TypingEvent = Extract<RealtimeEvent, { type: "typing" }>;

interface TypingStore {
  typing: TypingState;
  // Someone is typing or has stopped.
  heard: (event: TypingEvent) => void;
  // A message from the person has arrived: what they typed is now in the history.
  sent: (conversationId: string, threadRootId: string | null, memberId: string) => void;
  // Without a connection the tab no longer learns who stops.
  clear: () => void;
}

let timer: ReturnType<typeof setTimeout> | undefined;

// The indicator disappears on its own: the timer is always set to the deadline that expires next.
function schedule(state: TypingState, expire: () => void): void {
  clearTimeout(timer);
  const next = nextExpiry(state);
  if (next !== null) {
    timer = setTimeout(expire, Math.max(next - Date.now(), 0));
  }
}

// Who is typing where right now: ephemeral, only from the connection's events.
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
