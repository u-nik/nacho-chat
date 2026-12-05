import { useEffect } from "react";
import { type TypingNotice, typingKey, typingNotice } from "@/lib/typing";
import { signals, type TypingPlace } from "./signals";
import { useTypingStore } from "./typing-store";

// Wer an diesem Ort außer einem selbst gerade tippt.
export function useTypingNotice(place: TypingPlace, ownMemberId: string): TypingNotice | null {
  const typists = useTypingStore((state) => state.typing[typingKey(place.conversationId, place.threadRootId)]);
  return typingNotice(typists, ownMemberId);
}

// Für ein Eingabefeld: sagt den anderen, dass hier jemand tippt, und nimmt es zurück, wenn das Feld leer wird oder verschwindet.
export function useTypingSignal(place: TypingPlace): (text: string) => void {
  const { spaceId, conversationId, threadRootId } = place;
  useEffect(
    () => () => signals.typing({ spaceId, conversationId, threadRootId }, true),
    [spaceId, conversationId, threadRootId],
  );
  return (text) => signals.typing({ spaceId, conversationId, threadRootId }, text.trim() === "");
}

// Meldet, welche Konversation vorn steht: Nur von ihr hört der Tab, wer tippt.
export function useFocusSignal(spaceId: string, conversationId: string | null): void {
  useEffect(() => {
    if (conversationId === null) {
      return;
    }
    signals.focus({ spaceId, conversationId });
    return () => signals.focus(null);
  }, [spaceId, conversationId]);
}
