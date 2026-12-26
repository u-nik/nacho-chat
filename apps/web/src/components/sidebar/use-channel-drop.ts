import type { DragEvent } from "react";
import { type ListDrop, startDrag, useListDrop } from "@/components/layout/use-list-drop";

// Dragging a channel in the sidebar onto a group or back to "Channels" (specification 3.24). It is an addition for the
// mouse: "Move to group" in the channel's menu is the way that always works.
const CHANNEL_TYPE = "application/x-nacho-channel";

export type { ListDrop as ChannelDrop } from "@/components/layout/use-list-drop";
export { endDrag as endChannelDrag } from "@/components/layout/use-list-drop";

export function startChannelDrag(event: DragEvent<HTMLElement>, conversationId: string): void {
  startDrag(event, CHANNEL_TYPE, conversationId);
}

// A list of the sidebar that takes a dragged channel.
export function useChannelDrop(
  ids: readonly string[],
  onDrop: (conversationId: string, position: number) => void,
): ListDrop {
  return useListDrop(CHANNEL_TYPE, "column", ids, onDrop);
}

// The insertion line in `accent` at an entry of a list that takes a drop (`dropMark`).
export const DROP_MARK =
  "relative data-[drop=after]:after:absolute data-[drop=after]:after:inset-x-2 data-[drop=after]:after:bottom-0 data-[drop=after]:after:border-t-2 data-[drop=after]:after:border-accent data-[drop=before]:before:absolute data-[drop=before]:before:inset-x-2 data-[drop=before]:before:top-0 data-[drop=before]:before:border-t-2 data-[drop=before]:before:border-accent";
