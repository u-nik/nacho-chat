import { type RefObject, useEffect } from "react";
import { scrollerOf } from "@/lib/scroll";

// While something in the element has the focus, the whole element stays in view when it or the area it scrolls in changes
// its height. A list follows its own end then: it would push an edit field out of view that grows at the upper edge, or
// as soon as the composer, which the focus has left, goes back to one line.
export function useStayInView(ref: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const element = ref.current;
    const scroller = element === null ? null : scrollerOf(element);
    if (element === null || scroller === null) {
      return;
    }
    // Its first call comes with observing, before the next paint: the element comes into view as it opens. Created
    // after the list's own observer, it has the last word.
    const observer = new ResizeObserver(() => {
      if (element.contains(document.activeElement)) {
        element.scrollIntoView({ block: "nearest" });
      }
    });
    observer.observe(element);
    observer.observe(scroller);
    return () => observer.disconnect();
  }, [ref]);
}
