import { type RefObject, useEffect } from "react";

// The buttons of a dialog stay in view while its content scrolls, so what a click on "Save" refuses can lie outside of
// what is shown: the first field with an error, or the note about it, comes into view. Only for a form that was sent
// and is still there; an error that arrives by itself, such as a list that does not reload, moves nothing.
export function useRefusalInView(body: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const container = body.current;
    if (container === null) {
      return;
    }
    let sent: HTMLElement | null = null;
    let frame = 0;
    const onSubmit = ({ target }: Event) => {
      const form = target instanceof HTMLElement ? target : null;
      sent = form;
      window.cancelAnimationFrame(frame);
      // What was refused before and still is adds nothing the observer could see.
      frame = window.requestAnimationFrame(() => {
        form?.querySelector('[role="alert"]')?.scrollIntoView({ block: "nearest" });
      });
    };
    const observer = new MutationObserver((records) => {
      if (sent === null || !sent.isConnected) {
        return;
      }
      const added = records.flatMap((record) => Array.from(record.addedNodes));
      const refusal = Array.from(container.querySelectorAll('[role="alert"]')).find((alert) =>
        added.some((node) => node.contains(alert)),
      );
      if (refusal !== undefined) {
        sent = null;
        refusal.scrollIntoView({ block: "nearest" });
      }
    });
    container.addEventListener("submit", onSubmit);
    observer.observe(container, { childList: true, subtree: true });
    return () => {
      container.removeEventListener("submit", onSubmit);
      window.cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [body]);
}
