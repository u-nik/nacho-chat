import { createStore } from "zustand/vanilla";
import type { MentionPick } from "./mentions.ts";

// Where a composer stands: below a conversation, or below a thread in it.
export interface ComposerPlace {
  conversationId: string;
  threadRootId: string | null;
}

export interface OpenComposer {
  place: ComposerPlace;
  // Puts a name at the caret and goes on in the field.
  mention: (pick: MentionPick) => void;
}

// The composers that are in place right now: what stands next to one, such as the profile card of whoever wrote a
// message, can put something into it.
export const openComposerStore = createStore<{ composers: readonly OpenComposer[] }>(() => ({ composers: [] }));

// Registers a composer; the returned function takes it away again.
export function openComposer(composer: OpenComposer): () => void {
  openComposerStore.setState((state) => ({ composers: [...state.composers, composer] }));
  return () => {
    openComposerStore.setState((state) => ({ composers: state.composers.filter((entry) => entry !== composer) }));
  };
}

// The composer at this place; null where none is, such as in an archived channel or outside a conversation.
export function composerAt(composers: readonly OpenComposer[], place: ComposerPlace | null): OpenComposer | null {
  if (place === null) {
    return null;
  }
  return (
    composers.findLast(
      (entry) => entry.place.conversationId === place.conversationId && entry.place.threadRootId === place.threadRootId,
    ) ?? null
  );
}
