import { createContext, use } from "react";
import { useStore } from "zustand";
import { type ComposerPlace, composerAt, type OpenComposer, openComposerStore } from "@/lib/open-composers";

// Which composer belongs to what stands here: that of the conversation or of the thread around it. null: none, such as
// in the search or in the member list.
export const ComposerPlaceContext = createContext<ComposerPlace | null>(null);

// The composer that is open right here; null where nobody can write.
export function useComposerHere(): OpenComposer | null {
  const place = use(ComposerPlaceContext);
  return useStore(openComposerStore, (state) => composerAt(state.composers, place));
}
