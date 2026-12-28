import { createContext, use } from "react";
import type { ProfileSubject } from "@/lib/profile-card";
import type { CustomEmojiRef } from "@/types";

// What a mention in a message's text needs to show names instead of IDs.
export interface MentionScope {
  spaceId: string;
  slug: string;
  ownMemberId: string;
  // Whom the server recognized as mentioned in the message, with their current name; of a message on its way, the picks
  // from the composer.
  mentions: readonly ProfileSubject[];
  // The message is for everyone (`@channel`, `@here`).
  mentionsAll: boolean;
  // The person sees every member of the Space, not only those of their conversations (a guest).
  seesWholeSpace: boolean;
  // The channels the text refers to (`referencedChannels`): what is unknown of them is looked up together.
  channels: readonly string[];
  // The groups the server recognized in the message, with their current handle.
  groupMentions: readonly { id: string; handle: string }[];
  // The emoji of the Space the message shows (Message.customEmoji), with name and picture.
  customEmoji: readonly CustomEmojiRef[];
  // The message is nothing but a few emoji and shows them large (src/lib/large-emoji.ts).
  largeEmoji: boolean;
}

export const MentionScopeContext = createContext<MentionScope | null>(null);

export function useMentionScope(): MentionScope | null {
  return use(MentionScopeContext);
}
