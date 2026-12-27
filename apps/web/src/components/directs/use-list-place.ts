import { useRouter } from "@tanstack/react-router";
import { type RefObject, useCallback, useEffect } from "react";
import { scrollerOf } from "@/lib/scroll";

interface Place {
  // The entry of the history in which the list was.
  entry: string | undefined;
  query: string;
  top: number;
}

// Where the person left the list last. In memory: after a reload the list begins at its top.
let left: Place | null = null;

interface ListPlace {
  // What was typed in the search field when the person left this entry of the history; "" anywhere else.
  query: () => string;
  // The person is still on this entry, with this in the field.
  keep: (query: string) => void;
  // Scrolls the list to where it was then.
  returnTo: () => void;
}

// In a narrow window a conversation opens over the list, and the way back leads to the same place in it (specification
// 3.16): what was typed and how far it was scrolled belong to the entry of the history. Kept whenever the person leaves
// that entry, wherever to, and once they have arrived at another with the list still there: a dialog has one of its own
// (use-layer-history.ts), and another width of the window puts a new panel in the place of this one.
export function useListPlace(
  field: RefObject<HTMLInputElement | null>,
  list: RefObject<HTMLElement | null>,
): ListPlace {
  const router = useRouter();
  const save = useCallback(
    (entry: string | undefined, query: string) => {
      const scroller = list.current === null ? null : scrollerOf(list.current);
      // While there is no list (it loads, or nobody matches), its place is the one it had.
      left = { entry, query, top: scroller?.scrollTop ?? (left?.entry === entry ? (left?.top ?? 0) : 0) };
    },
    [list],
  );
  useEffect(() => {
    // Without the field the list has gone before the address: what was typed is kept already.
    const saveAt = (entry: string | undefined) => {
      if (field.current !== null) {
        save(entry, field.current.value);
      }
    };
    const stops = [
      router.subscribe("onBeforeNavigate", ({ fromLocation, toLocation }) => {
        const from = fromLocation?.state;
        saveAt(from?.__TSR_key);
        // An address that takes the place of the one before, as in a window that became wide, goes on with its list.
        if (left !== null && left.entry === from?.__TSR_key && toLocation.state.__TSR_index === from?.__TSR_index) {
          left = { ...left, entry: toLocation.state.__TSR_key };
        }
      }),
      // What is on screen has changed by now: whoever left the list has no field any more.
      router.subscribe("onResolved", ({ toLocation }) => saveAt(toLocation.state.__TSR_key)),
    ];
    return () => {
      for (const stop of stops) {
        stop();
      }
    };
  }, [router, field, save]);
  // The entry on screen: while a conversation loads, the history is at its entry already.
  const keep = useCallback(
    (typed: string) => save((router.state.resolvedLocation ?? router.history.location).state.__TSR_key, typed),
    [router, save],
  );
  const here = useCallback(() => {
    const entry = router.history.location.state.__TSR_key;
    return left !== null && entry !== undefined && left.entry === entry ? left : null;
  }, [router]);
  const query = useCallback(() => here()?.query ?? "", [here]);
  const returnTo = useCallback(() => {
    const place = here();
    const scroller = list.current === null ? null : scrollerOf(list.current);
    if (place !== null && scroller !== null) {
      scroller.scrollTop = place.top;
    }
  }, [here, list]);
  return { query, keep, returnTo };
}
