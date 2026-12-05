import { conversationName } from "@/lib/conversations";
import { useLocale, useMessages } from "@/messages";
import type { Conversation, Space } from "@/types";

// Liefert die Funktion, die eine Konversation des Space für die angemeldete Person benennt.
export function useConversationName(space: Space): (conversation: Conversation) => string {
  const locale = useLocale();
  const deletedAccount = useMessages().members.deletedAccount;
  const ownMemberId = space.membership.memberId;
  return (conversation) => conversationName(conversation, ownMemberId, locale, deletedAccount);
}
