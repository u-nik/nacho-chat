import { type RefObject, useEffect } from "react";

// The buttons of a dialog stay in view while its content scrolls, so what a click on "Save" refuses can lie outside of
// what is shown: the first field with an error, or the note about it, comes into view. Only after a form was sent; an
// error that arrives by itself, such as a list that does not reload, moves nothing.
export function useRefusalInView(body: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const container = body.current;
    if (container === null) {
      return;
    }
    let sent = false;
    const onSubmit = () => {
      sent = true;
    };
    const observer = new MutationObserver((records) => {
      if (!sent) {
        return;
      }
      const added = records.flatMap((record) => Array.from(record.addedNodes));
      const refusal = Array.from(container.querySelectorAll('[role="alert"]')).find((alert) =>
        added.some((node) => node.contains(alert)),
      );
      if (refusal !== undefined) {
        sent = false;
        refusal.scrollIntoView({ block: "nearest" });
      }
    });
    container.addEventListener("submit", onSubmit);
    observer.observe(container, { childList: true, subtree: true });
    return () => {
      container.removeEventListener("submit", onSubmit);
      observer.disconnect();
    };
  }, [body]);
}
