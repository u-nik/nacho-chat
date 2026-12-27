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
  // Scrolls the list to where it was then.
  returnTo: () => void;
}

// In a narrow window a conversation opens over the list, and the way back leads to the same place in it (specification
// 3.16): what was typed and how far it was scrolled belong to the entry of the history. Kept whenever the person leaves
// that entry, wherever to: a dialog has one of its own (use-layer-history.ts), and the way back from what it opened
// leads over it.
export function useListPlace(
  field: RefObject<HTMLInputElement | null>,
  list: RefObject<HTMLElement | null>,
): ListPlace {
  const router = useRouter();
  useEffect(
    () =>
      router.subscribe("onBeforeNavigate", ({ fromLocation }) => {
        left = {
          entry: fromLocation?.state.__TSR_key,
          query: field.current?.value ?? "",
          top: (list.current === null ? null : scrollerOf(list.current))?.scrollTop ?? 0,
        };
      }),
    [router, field, list],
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
  return { query, returnTo };
}
