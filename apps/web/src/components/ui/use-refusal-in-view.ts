import { type RefObject, useEffect } from "react";

// The buttons and the note above them are in view by themselves, unless the window is so low that they scroll along.
export function bringRefusalIntoView(refusal: Element): void {
  const footer = refusal.closest('[data-slot="dialog-footer"]');
  if (footer === null || window.getComputedStyle(footer).position !== "sticky") {
    refusal.scrollIntoView({ block: "nearest" });
  }
}

// The buttons of a dialog stay in view while its content scrolls, so what a click on "Save" refuses can lie outside of
// what is shown: the first field with an error, or the note about it, comes into view. Only for a form that was sent
// and is not answered yet; an error that arrives by itself, such as a list that does not reload, moves nothing.
export function useRefusalInView(body: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const container = body.current;
    if (container === null) {
      return;
    }
    let sent: { form: HTMLElement; button: HTMLElement | null } | null = null;
    let frame = 0;
    const onSubmit = (event: SubmitEvent) => {
      const form = event.target instanceof HTMLElement ? event.target : null;
      sent = form && { form, button: event.submitter };
      window.cancelAnimationFrame(frame);
      // What was refused before and still is adds nothing the observer could see.
      frame = window.requestAnimationFrame(() => {
        const standing = form?.querySelector('[role="alert"]');
        if (standing) {
          bringRefusalIntoView(standing);
        }
      });
    };
    const observer = new MutationObserver((records) => {
      if (sent === null) {
        return;
      }
      const { form, button } = sent;
      if (!form.isConnected) {
        sent = null;
        return;
      }
      const added = records.flatMap((record) => Array.from(record.addedNodes));
      const refusal = Array.from(container.querySelectorAll('[role="alert"]')).find((alert) =>
        added.some((node) => node.contains(alert)),
      );
      if (refusal !== undefined) {
        sent = null;
        window.cancelAnimationFrame(frame);
        bringRefusalIntoView(refusal);
      } else if (records.some(({ type, target }) => type === "attributes" && target === button)) {
        // The button of a form says so while it is being saved (SubmitButton). Without an error at the end, all is well.
        sent = button?.getAttribute("aria-busy") === "true" ? sent : null;
      }
    });
    container.addEventListener("submit", onSubmit);
    observer.observe(container, { childList: true, subtree: true, attributes: true, attributeFilter: ["aria-busy"] });
    return () => {
      container.removeEventListener("submit", onSubmit);
      window.cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [body]);
}
