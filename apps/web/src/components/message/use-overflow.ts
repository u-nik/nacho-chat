import { type RefObject, useLayoutEffect, useState } from "react";

// Whether the content of an element is wider than the element, which then scrolls sideways: only then it is a stop for
// the keyboard. Measured again whenever the element or its content changes its size.
export function useOverflow(ref: RefObject<HTMLElement | null>): boolean {
  const [overflows, setOverflows] = useState(false);
  useLayoutEffect(() => {
    const element = ref.current;
    if (element === null) {
      return;
    }
    // A fraction of a pixel is none that anybody could scroll.
    const measure = () => setOverflows(element.scrollWidth > element.clientWidth + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    for (const child of element.children) {
      observer.observe(child);
    }
    return () => observer.disconnect();
  });
  return overflows;
}
