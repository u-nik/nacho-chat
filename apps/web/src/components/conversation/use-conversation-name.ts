import { conversationName } from "@/lib/conversations";
import { useLocale, useMessages } from "@/messages";
import type { Conversation, Space } from "@/types";

// Returns the function that names a conversation of the Space for the signed-in person.
export function useConversationName(space: Space): (conversation: Conversation) => string {
  const locale = useLocale();
  const messages = useMessages();
  const ownMemberId = space.membership.memberId;
  return (conversation) =>
    conversationName(
      conversation,
      ownMemberId,
      locale,
      messages.members.deletedAccount,
      messages.conversation.own.name,
    );
}
