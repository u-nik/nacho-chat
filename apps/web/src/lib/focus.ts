// The maximum time focus waits for an element that is disabled because the confirmed action is running.
const FOCUS_WAIT_MS = 10_000;

// Where a dialog returns focus: to the element from before; for a menu item, to the button that opened the menu. A
// dropdown menu names that button with `aria-labelledby`, a menu that rises as a sheet with `data-menu-of`: the sheet
// is gone by the time the dialog closes. A menu within the menu names its entry there, and that menu its button.
export function focusOrigin(active: Element | null): HTMLElement | null {
  if (!(active instanceof HTMLElement) || active === document.body) {
    return null;
  }
  const menu = active.closest('[role="menu"], [data-menu-of]');
  if (menu === null) {
    return active;
  }
  const triggerId = menu.getAttribute("data-menu-of") ?? menu.getAttribute("aria-labelledby");
  return triggerId === null ? null : focusOrigin(document.getElementById(triggerId));
}

function restoreFocus(origin: HTMLElement): void {
  origin.focus();
  if (document.activeElement === origin || !origin.matches(":disabled")) {
    return;
  }
  // Disabled while the action runs: focus follows as soon as the element is usable again and nobody else has focus.
  const observer = new MutationObserver(() => {
    if (!origin.isConnected) {
      observer.disconnect();
    } else if (!origin.matches(":disabled")) {
      observer.disconnect();
      if (document.activeElement === null || document.activeElement === document.body) {
        origin.focus();
      }
    }
  });
  observer.observe(origin, { attributes: true, attributeFilter: ["disabled"] });
  window.setTimeout(() => observer.disconnect(), FOCUS_WAIT_MS);
}

// For `onCloseAutoFocus`: Radix only knows its own trigger button; a dialog opened by a state would otherwise leave
// focus at the start of the document. If the element from before has disappeared meanwhile, focus goes to the first
// usable element in `fallbackFocus`, or to that element itself if nothing in it accepts focus (with tabIndex -1).
export function returnFocus(event: Event, origin: HTMLElement | null, fallbackFocus?: () => HTMLElement | null): void {
  if (event.defaultPrevented || origin === null) {
    return;
  }
  if (origin.isConnected) {
    event.preventDefault();
    restoreFocus(origin);
  } else if (fallbackFocus !== undefined) {
    event.preventDefault();
    const fallback = fallbackFocus();
    focusFirstIn(fallback);
    if (fallback !== null && !fallback.contains(document.activeElement)) {
      fallback.focus();
    }
  }
}

// A step after an action whose button can disappear (`shown`): whether focus now goes to the element that stays, and
// whether waiting continues afterwards. Waiting continues while the action runs (`busy`); after that the reservation no
// longer applies.
export function fallbackStep(
  expecting: boolean,
  shown: boolean,
  busy: boolean,
  focusLost: boolean,
): { focus: boolean; expecting: boolean } {
  if (!expecting) {
    return { focus: false, expecting: false };
  }
  return { focus: !shown && focusLost, expecting: busy };
}

// What Tab can reach, disabled or not; tabbables() leaves out a button that is not in the Tab order, such as a picture
// next to the name.
const TABBABLE =
  "a[href], button, input:not([type='hidden']), select, textarea, [tabindex]:not([tabindex='-1']), [contenteditable='true']";

function tabbables(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(TABBABLE)).filter((element) => element.tabIndex >= 0);
}

// What Tab reaches after an element that has disappeared: the first usable element in `container`. Whatever is disabled
// or hidden does not accept focus; then focus goes to the next one.
export function focusFirstIn(container: HTMLElement | null): void {
  for (const candidate of container === null ? [] : tabbables(container)) {
    candidate.focus();
    if (document.activeElement === candidate) {
      return;
    }
  }
}

// With reduced motion, the row a permalink leads to does not flash: it takes focus, once, when the view opens there
// (DESIGN.md, Focus and motion), and shows the ring also when a click led there (`data-permalink-focus`). Once focus
// leaves it, it is an ordinary row again: it is not focusable by itself. A row that cannot take focus (in a column
// behind another one) is one at once.
export function focusPermalink(row: HTMLElement): void {
  if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    return;
  }
  const release = () => {
    row.removeEventListener("blur", onBlur);
    row.removeAttribute("tabindex");
    delete row.dataset.permalinkFocus;
  };
  // When the window loses focus, the row keeps it and gets it back with the window.
  const onBlur = () => {
    if (document.hasFocus()) {
      release();
    }
  };
  row.tabIndex = -1;
  row.dataset.permalinkFocus = "";
  row.focus({ preventScroll: true });
  if (document.activeElement === row) {
    row.addEventListener("blur", onBlur);
  } else {
    release();
  }
}

// Where the element with focus was before it disappeared: what identifies it (kind and label), which one of this kind
// it was and which usable element it was overall.
export interface LostFocus {
  signature: string;
  occurrence: number;
  index: number;
}

// Where focus goes when the element `lost` has disappeared, among the usable elements with these signatures: to the
// element of the same kind at the same position, i.e. the same button in the next row, at the end that of the last row.
// If there is none of this kind left, to the same number. null if there is nothing.
export function focusSpot(lost: LostFocus, signatures: readonly string[]): number | null {
  const same = signatures.flatMap((signature, index) => (signature === lost.signature ? [index] : []));
  if (same.length > 0) {
    return same[Math.min(lost.occurrence, same.length - 1)] ?? null;
  }
  return signatures.length === 0 ? null : Math.min(Math.max(lost.index, 0), signatures.length - 1);
}

function signatureOf(element: HTMLElement): string {
  return `${element.tagName}|${element.textContent?.trim() ?? ""}`;
}

function precedes(element: HTMLElement, other: HTMLElement): boolean {
  return (element.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
}

// Whether an element is present and would accept focus.
function usable(element: HTMLElement): boolean {
  return element.isConnected && !element.matches(":disabled") && element.closest("[hidden]") === null;
}

// Keeps focus in an area whose content changes: a list a row disappears from, or an error view that gives way to the
// loading indicator on retry. If the element with focus disappears, focus goes to whatever is in its place (focusSpot).
// If nothing is there or it is currently disabled, the area itself holds focus until something is ready again. Whoever
// has meanwhile moved focus elsewhere or given it up keeps that. Returns the function that ends the observation.
export function keepFocusIn(container: HTMLElement): () => void {
  // The element with focus and where it was, as last seen.
  let last: HTMLElement | null = null;
  let lost: LostFocus = { signature: "", occurrence: 0, index: 0 };
  // The area holds focus until an element is ready again.
  let holding = false;

  const place = (): boolean => {
    const all = tabbables(container);
    const spot = focusSpot(lost, all.map(signatureOf));
    const target = spot === null ? undefined : all[spot];
    target?.focus();
    return target !== undefined && document.activeElement === target;
  };
  const settle = () => {
    const active = document.activeElement;
    if (holding) {
      if (active !== container || place()) {
        holding = false;
      }
      return;
    }
    if (last === null || last.isConnected || (active !== null && active !== document.body)) {
      return;
    }
    last = null;
    if (!place()) {
      container.focus();
      holding = document.activeElement === container;
    }
  };
  const remember = (target: EventTarget | null) => {
    if (!(target instanceof HTMLElement) || target === container || !container.contains(target)) {
      return;
    }
    const all = tabbables(container);
    const signature = signatureOf(target);
    holding = false;
    last = target;
    lost = {
      signature,
      occurrence: Math.max(all.filter((element) => signatureOf(element) === signature).indexOf(target), 0),
      // How many stand before it: a button with focus that Tab does not reach has its place among the others as well.
      index: all.filter((element) => precedes(element, target)).length,
    };
  };
  const enter = (event: FocusEvent) => remember(event.target);
  // If the person gives up focus into nothing, for example with a click next to everything usable, the element is still
  // there and usable afterwards: then the area does not take focus back when the element disappears later. The element
  // stays remembered if it disappears itself, is disabled or hidden (the browser then takes focus away from it), or if
  // focus goes to a menu or a confirmation prompt for it.
  const leave = (event: FocusEvent) => {
    if (event.relatedTarget !== null) {
      return;
    }
    const left = event.target;
    queueMicrotask(() => {
      const active = document.activeElement;
      if (last !== null && left === last && usable(last) && (active === null || active === document.body)) {
        last = null;
      }
    });
  };
  const observer = new MutationObserver(settle);
  observer.observe(container, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["disabled", "hidden"],
  });
  // What has the focus already.
  remember(document.activeElement);
  container.addEventListener("focusin", enter);
  container.addEventListener("focusout", leave);
  return () => {
    observer.disconnect();
    container.removeEventListener("focusin", enter);
    container.removeEventListener("focusout", leave);
  };
}
