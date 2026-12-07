import { useEffect } from "react";
import { type TypingNotice, typingKey, typingNotice } from "@/lib/typing";
import { signals, type TypingPlace } from "./signals";
import { useTypingStore } from "./typing-store";

// Who other than oneself is typing at this place right now.
export function useTypingNotice(place: TypingPlace, ownMemberId: string): TypingNotice | null {
  const typists = useTypingStore((state) => state.typing[typingKey(place.conversationId, place.threadRootId)]);
  return typingNotice(typists, ownMemberId);
}

// For a composer: tells the others that someone is typing here, and takes it back when the field becomes empty or
// disappears.
export function useTypingSignal(place: TypingPlace): (text: string) => void {
  const { spaceId, conversationId, threadRootId } = place;
  useEffect(
    () => () => signals.typing({ spaceId, conversationId, threadRootId }, true),
    [spaceId, conversationId, threadRootId],
  );
  return (text) => signals.typing({ spaceId, conversationId, threadRootId }, text.trim() === "");
}

// Reports which conversation is in front: the tab hears who is typing only from that conversation.
export function useFocusSignal(spaceId: string, conversationId: string | null): void {
  useEffect(() => {
    if (conversationId === null) {
      return;
    }
    signals.focus({ spaceId, conversationId });
    return () => signals.focus(null);
  }, [spaceId, conversationId]);
}
