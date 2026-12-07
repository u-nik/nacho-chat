import { createContext, use } from "react";

// Was eine Mention im Text einer Nachricht braucht, um Namen statt Kennungen zu zeigen.
export interface MentionScope {
  spaceId: string;
  slug: string;
  ownMemberId: string;
  // Wen der Server in der Nachricht als erwähnt erkannt hat, mit dem Namen von jetzt.
  mentions: readonly { id: string; name: string }[];
  // Die Nachricht gilt allen (`@channel`, `@here`).
  mentionsAll: boolean;
}

export const MentionScopeContext = createContext<MentionScope | null>(null);

export function useMentionScope(): MentionScope | null {
  return use(MentionScopeContext);
}
