import { createContext, use } from "react";

// What a mention in a message's text needs to show names instead of IDs.
export interface MentionScope {
  spaceId: string;
  slug: string;
  ownMemberId: string;
  // Whom the server recognized as mentioned in the message, with their current name.
  mentions: readonly { id: string; name: string }[];
  // The message is for everyone (`@channel`, `@here`).
  mentionsAll: boolean;
  // The person sees every member of the Space, not only those of their conversations (a guest).
  seesWholeSpace: boolean;
}

export const MentionScopeContext = createContext<MentionScope | null>(null);

export function useMentionScope(): MentionScope | null {
  return use(MentionScopeContext);
}
