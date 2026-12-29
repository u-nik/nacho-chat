import { type RefObject, useEffect } from "react";

// The buttons and the note above them are in view by themselves, unless the window is so low that they scroll along.
export function bringRefusalIntoView(refusal: Element): void {
  const footer = refusal.closest('[data-slot="dialog-footer"]');
  if (footer === null || window.getComputedStyle(footer).position !== "sticky") {
    refusal.scrollIntoView({ block: "nearest" });
  }
}

// Between a prompt that a form asks before it is saved and the request, its button is not busy for a moment.
const SAVED_AFTER_MS = 100;

interface Sent {
  form: HTMLElement;
  button: HTMLElement | null;
  // The error that has arrived since.
  refusal: Element | null;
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
    let sent: Sent | null = null;
    let frame = 0;
    let saved = 0;
    // The button of a form says so while it is being saved (SubmitButton).
    const saving = () => sent?.button?.getAttribute("aria-busy") === "true";
    const onSubmit = (event: SubmitEvent) => {
      const form = event.target instanceof HTMLElement ? event.target : null;
      sent = form && { form, button: event.submitter, refusal: null };
      window.clearTimeout(saved);
      window.cancelAnimationFrame(frame);
      // What was refused before and still is adds nothing the observer could see.
      frame = window.requestAnimationFrame(() => {
        const standing = form?.querySelector('[role="alert"]');
        if (standing && !saving()) {
          bringRefusalIntoView(standing);
        }
      });
    };
    const observer = new MutationObserver((records) => {
      if (sent === null) {
        return;
      }
      if (!sent.form.isConnected) {
        sent = null;
        return;
      }
      const added = records.flatMap((record) => Array.from(record.addedNodes));
      const refusal = Array.from(container.querySelectorAll('[role="alert"]')).find((alert) =>
        added.some((node) => node.contains(alert)),
      );
      if (refusal !== undefined) {
        sent.refusal = refusal;
      }
      // While the form is being saved, an error can be about something else: the last one before the answer counts.
      if (saving()) {
        return;
      }
      if (sent.refusal !== null) {
        window.cancelAnimationFrame(frame);
        bringRefusalIntoView(sent.refusal);
        sent = null;
      } else if (records.some(({ type, target }) => type === "attributes" && target === sent?.button)) {
        window.clearTimeout(saved);
        saved = window.setTimeout(() => {
          if (!saving()) {
            sent = null;
          }
        }, SAVED_AFTER_MS);
      }
    });
    container.addEventListener("submit", onSubmit);
    observer.observe(container, { childList: true, subtree: true, attributes: true, attributeFilter: ["aria-busy"] });
    return () => {
      container.removeEventListener("submit", onSubmit);
      window.clearTimeout(saved);
      window.cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [body]);
}
