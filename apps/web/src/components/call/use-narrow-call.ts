import { type RefObject, useLayoutEffect, useState } from "react";
import { CALL_SCREENS_SIDE_BY_SIDE_PX } from "@/constants/chat";

// Whether the element is too narrow for two readable screens next to each other, as on a phone or beside an open thread.
export function useNarrowCall(ref: RefObject<HTMLElement | null>): boolean {
  const [narrow, setNarrow] = useState(false);
  useLayoutEffect(() => {
    const element = ref.current;
    if (element === null) {
      return;
    }
    const measure = () => setNarrow(element.clientWidth < CALL_SCREENS_SIDE_BY_SIDE_PX);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  return narrow;
}
