import { type FocusEvent, useState } from "react";
import { heldOrder } from "@/lib/directs";

interface HeldOrder {
  ids: readonly string[];
  // For the list itself: they say whether the person has it in hand.
  handlers: {
    onPointerEnter: () => void;
    onPointerLeave: () => void;
    onFocus: (event: FocusEvent<HTMLElement>) => void;
    onBlur: (event: FocusEvent<HTMLElement>) => void;
  };
}

function same(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((id, index) => id === right[index]);
}

// The order in which the list shows its entries: `next`, but not while the person uses the list by pointer or keyboard.
// Then every entry stays where it is, so that nobody picks another one than they meant, and the new order waits until
// pointer and focus have left. `scope` names what the list shows: with another choice or search it begins anew.
export function useHeldOrder(next: readonly string[], known: ReadonlySet<string>, scope: string): HeldOrder {
  const [pointer, setPointer] = useState(false);
  const [keyboard, setKeyboard] = useState(false);
  const [shown, setShown] = useState({ scope, ids: next });
  const ids = (pointer || keyboard) && shown.scope === scope ? heldOrder(shown.ids, next, known) : next;
  if (shown.scope !== scope || !same(shown.ids, ids)) {
    setShown({ scope, ids });
  }
  return {
    ids,
    handlers: {
      onPointerEnter: () => setPointer(true),
      onPointerLeave: () => setPointer(false),
      // A click leaves focus on the entry as well: only what the keyboard reached counts.
      onFocus: (event) => setKeyboard(event.target.matches(":focus-visible")),
      // With the window's focus gone, that of the entry comes back with it.
      onBlur: () => {
        if (document.hasFocus()) {
          setKeyboard(false);
        }
      },
    },
  };
}
