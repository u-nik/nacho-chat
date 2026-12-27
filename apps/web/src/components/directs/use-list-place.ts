import { useRouter } from "@tanstack/react-router";
import { useCallback } from "react";
import { scrollerOf } from "@/lib/scroll";

interface Place {
  // The entry of the history in which the list was.
  entry: string | undefined;
  query: string;
  top: number;
}

// Where the person left the list for a conversation. In memory: after a reload the list begins at its top.
let left: Place | null = null;

interface ListPlace {
  // What was typed in the search field when the person left this entry of the history; "" anywhere else.
  query: () => string;
  leave: (query: string, list: HTMLElement | null) => void;
  returnTo: (list: HTMLElement | null) => void;
}

// In a narrow window a conversation opens over the list, and the way back leads to the same place in it (specification
// 3.16): what was typed and how far it was scrolled belong to the entry of the history.
export function useListPlace(): ListPlace {
  const router = useRouter();
  const here = useCallback(() => {
    const entry = router.history.location.state.__TSR_key;
    return left !== null && entry !== undefined && left.entry === entry ? left : null;
  }, [router]);
  const query = useCallback(() => here()?.query ?? "", [here]);
  const leave = useCallback(
    (typed: string, list: HTMLElement | null) => {
      left = {
        entry: router.history.location.state.__TSR_key,
        query: typed,
        top: (list === null ? null : scrollerOf(list))?.scrollTop ?? 0,
      };
    },
    [router],
  );
  const returnTo = useCallback(
    (list: HTMLElement | null) => {
      const place = here();
      const scroller = list === null ? null : scrollerOf(list);
      if (place !== null && scroller !== null) {
        scroller.scrollTop = place.top;
      }
    },
    [here],
  );
  return { query, leave, returnTo };
}
