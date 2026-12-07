import { type RefObject, useEffect, useState } from "react";

// Whether an element has been in the visible range at least once. It stays that way afterwards: whatever was loaded for
// it is not discarded again.
export function useSeen(ref: RefObject<Element | null>, enabled: boolean): boolean {
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const element = ref.current;
    if (!enabled || seen || element === null) {
      return;
    }
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        setSeen(true);
      }
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref, enabled, seen]);
  return seen;
}
