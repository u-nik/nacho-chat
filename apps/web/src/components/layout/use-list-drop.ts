import { type DragEvent, useState } from "react";
import { dropPosition } from "@/lib/channel-groups";

// Moving an entry of a list by dragging it, within the list or into another of its kind. It is an addition for the
// mouse: a menu offers the same.

// The entry being dragged: while the pointer moves, the browser lets only the drop read the data it carries. What the
// browser drags shows in its types: if the entry disappears mid-drag and misses the end of it, a file dragged later
// still does not count as the entry.
let dragged: string | null = null;

function dragging(event: DragEvent<HTMLElement>, types: readonly string[]): string | null {
  return types.some((type) => event.dataTransfer.types.includes(type)) ? dragged : null;
}

// The drop can read what it carries: it counts only for the very entry whose drag began in this tab, not for one from
// another tab of the app.
function dropped(event: DragEvent<HTMLElement>, types: readonly string[]): string | null {
  return types.some((type) => event.dataTransfer.getData(type) === dragged) ? dragged : null;
}

// `type` names the kind of entry (`application/x-nacho-…`): a list takes only the kinds it names.
export function startDrag(event: DragEvent<HTMLElement>, type: string, id: string): void {
  dragged = id;
  event.dataTransfer.setData(type, id);
  event.dataTransfer.effectAllowed = "move";
}

export function endDrag(): void {
  dragged = null;
}

export interface ListDrop {
  // The gap the entry would go into while it hovers over the list: 0 before the first entry; null without.
  insertion: number | null;
  handlers: {
    onDragOver: (event: DragEvent<HTMLElement>) => void;
    onDragLeave: (event: DragEvent<HTMLElement>) => void;
    onDrop: (event: DragEvent<HTMLElement>) => void;
  };
}

// A list that takes a dragged entry, laid out in a column or in a row. Its entries carry `data-drop-index`; over an
// entry's first half the dragged one goes before it, over its second half after it, anywhere else at the end. `onDrop`
// gets the place as the server counts it.
export function useListDrop(
  types: readonly string[],
  layout: "column" | "row",
  ids: readonly string[],
  onDrop: (id: string, position: number) => void,
): ListDrop {
  const [insertion, setInsertion] = useState<number | null>(null);
  return {
    insertion,
    handlers: {
      onDragOver: (event) => {
        if (dragging(event, types) === null) {
          return;
        }
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        const entry = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-drop-index]") : null;
        let gap = ids.length;
        if (entry !== null && event.currentTarget.contains(entry)) {
          const box = entry.getBoundingClientRect();
          const second =
            layout === "column" ? event.clientY > box.top + box.height / 2 : event.clientX > box.left + box.width / 2;
          gap = Number(entry.dataset.dropIndex) + (second ? 1 : 0);
        }
        setInsertion(gap);
      },
      onDragLeave: (event) => {
        if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) {
          setInsertion(null);
        }
      },
      onDrop: (event) => {
        const id = dropped(event, types);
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
