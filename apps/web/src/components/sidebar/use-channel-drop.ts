import { type DragEvent, useState } from "react";
import { dropPosition } from "@/lib/channel-groups";

// Dragging a channel in the sidebar onto a group or back to "Channels" (specification 3.24). It is an addition for the
// mouse: "Move to group" in the channel's menu is the way that always works.
const CHANNEL_TYPE = "application/x-nacho-channel";

// The channel being dragged: while the pointer moves, the browser lets only the drop read the data it carries. What the
// browser drags shows in its types: if the channel's entry disappears mid-drag and misses the end of it, a file dragged
// later still does not count as the channel.
let dragged: string | null = null;

function draggingChannel(event: DragEvent<HTMLElement>): string | null {
  return event.dataTransfer.types.includes(CHANNEL_TYPE) ? dragged : null;
}

// The drop can read what it carries: it counts only for the very channel whose drag began in this tab, not for one from
// another tab of the app.
function droppedChannel(event: DragEvent<HTMLElement>): string | null {
  const id = event.dataTransfer.getData(CHANNEL_TYPE);
  return id !== "" && id === dragged ? id : null;
}

export function startChannelDrag(event: DragEvent<HTMLElement>, conversationId: string): void {
  dragged = conversationId;
  event.dataTransfer.setData(CHANNEL_TYPE, conversationId);
  event.dataTransfer.effectAllowed = "move";
}

export function endChannelDrag(): void {
  dragged = null;
}

export interface ChannelDrop {
  // The gap the channel would go into while it hovers over the list: 0 before the first entry; null without.
  insertion: number | null;
  handlers: {
    onDragOver: (event: DragEvent<HTMLElement>) => void;
    onDragLeave: (event: DragEvent<HTMLElement>) => void;
    onDrop: (event: DragEvent<HTMLElement>) => void;
  };
}

// A list that takes a dragged channel. Its entries carry `data-drop-index`; over an entry's upper half the channel goes
// before it, over its lower half after it, anywhere else at the end. `onDrop` gets the place as the server counts it.
export function useChannelDrop(
  ids: readonly string[],
  onDrop: (conversationId: string, position: number) => void,
): ChannelDrop {
  const [insertion, setInsertion] = useState<number | null>(null);
  return {
    insertion,
    handlers: {
      onDragOver: (event) => {
        if (draggingChannel(event) === null) {
          return;
        }
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        const entry = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-drop-index]") : null;
        let gap = ids.length;
        if (entry !== null && event.currentTarget.contains(entry)) {
          const box = entry.getBoundingClientRect();
          gap = Number(entry.dataset.dropIndex) + (event.clientY > box.top + box.height / 2 ? 1 : 0);
        }
        setInsertion(gap);
      },
      onDragLeave: (event) => {
        if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) {
          setInsertion(null);
        }
      },
      onDrop: (event) => {
        const id = droppedChannel(event);
        setInsertion(null);
        if (id === null) {
          return;
        }
        event.preventDefault();
        dragged = null;
        onDrop(id, dropPosition(ids, id, insertion ?? ids.length));
      },
    },
  };
}

// The insertion line in `accent` at an entry of a list that takes a drop (`dropMark`).
export const DROP_MARK =
  "relative data-[drop=after]:after:absolute data-[drop=after]:after:inset-x-2 data-[drop=after]:after:bottom-0 data-[drop=after]:after:border-t-2 data-[drop=after]:after:border-accent data-[drop=before]:before:absolute data-[drop=before]:before:inset-x-2 data-[drop=before]:before:top-0 data-[drop=before]:before:border-t-2 data-[drop=before]:before:border-accent";
