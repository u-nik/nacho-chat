import { type RefObject, useEffect } from "react";

// In a low window the whole dialog scrolls instead of its content (`low:`), and where it stood is lost with the change.
// A phone gets there while somebody writes, when the on-screen keyboard opens: the field with the focus stays in view.
export function useFocusInView(body: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const container = body.current;
    if (container === null) {
      return;
    }
    const scrolls = () => window.getComputedStyle(container).overflowY !== "visible";
    let before = scrolls();
    const observer = new ResizeObserver(() => {
      const now = scrolls();
      if (now === before) {
        return;
      }
      before = now;
      if (container.contains(document.activeElement)) {
        document.activeElement?.scrollIntoView({ block: "nearest" });
      }
    });
    observer.observe(container);
    return () => observer.disconnect();
  }, [body]);
}
