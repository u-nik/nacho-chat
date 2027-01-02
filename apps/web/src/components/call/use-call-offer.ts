import { useCallStore } from "@/lib/call-session";
import { offersCall } from "@/lib/calls";
import { callsHere } from "@/lib/calls-here";
import { isOwnChat } from "@/lib/conversations";
import type { Conversation } from "@/types";

// Whether the conversation offers a way into a call. Whoever is in it has the call's own view above the history
// instead, and nobody calls themselves.
export function useCallOffer(conversation: Conversation): boolean {
  const inside = useCallStore((state) => state.place?.conversationId === conversation.id);
  return offersCall(conversation, callsHere) && !isOwnChat(conversation) && !inside;
}
