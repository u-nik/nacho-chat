import type { DragEvent } from "react";
import { type ListDrop, startDrag, useListDrop } from "@/components/layout/use-list-drop";
import { isChannel } from "@/lib/conversations";
import type { Conversation } from "@/types";

// Dragging a channel or a direct message in the sidebar onto a group or back to its section (specification 3.24). It is
// an addition for the mouse: "Move to group" in the conversation's menu is the way that always works.
const CHANNEL_TYPE = "application/x-nacho-channel";
const DIRECT_TYPE = "application/x-nacho-direct";

// What a list of the sidebar takes: a group everything, "Channels" and "Direct messages" only their own.
const TAKES = {
  group: [CHANNEL_TYPE, DIRECT_TYPE],
  channels: [CHANNEL_TYPE],
  directs: [DIRECT_TYPE],
} as const;

export type { ListDrop as ConversationDrop } from "@/components/layout/use-list-drop";
export { endDrag as endConversationDrag } from "@/components/layout/use-list-drop";

export function startConversationDrag(event: DragEvent<HTMLElement>, conversation: Conversation): void {
  startDrag(event, isChannel(conversation) ? CHANNEL_TYPE : DIRECT_TYPE, conversation.id);
}

// A list of the sidebar that takes a dragged conversation.
export function useConversationDrop(
  list: keyof typeof TAKES,
  ids: readonly string[],
  onDrop: (conversationId: string, position: number) => void,
): ListDrop {
  return useListDrop(TAKES[list], "column", ids, onDrop);
}

// The insertion line in `accent` at an entry of a list that takes a drop (`dropMark`).
export const DROP_MARK =
  "relative data-[drop=after]:after:absolute data-[drop=after]:after:inset-x-2 data-[drop=after]:after:bottom-0 data-[drop=after]:after:border-t-2 data-[drop=after]:after:border-accent data-[drop=before]:before:absolute data-[drop=before]:before:inset-x-2 data-[drop=before]:before:top-0 data-[drop=before]:before:border-t-2 data-[drop=before]:before:border-accent";
