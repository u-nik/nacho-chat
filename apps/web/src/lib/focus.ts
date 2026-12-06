// So lange wartet der Fokus höchstens auf ein Element, das gerade gesperrt ist, weil die bestätigte Aktion läuft.
const FOCUS_WAIT_MS = 10_000;

// Wohin ein Dialog den Fokus zurückgibt: an das Element von vorher, bei einem Menüeintrag an die Schaltfläche, die das Menü geöffnet hat.
export function focusOrigin(active: Element | null): HTMLElement | null {
  if (!(active instanceof HTMLElement) || active === document.body) {
    return null;
  }
  const menu = active.closest('[role="menu"]');
  if (menu === null) {
    return active;
  }
  const triggerId = menu.getAttribute("aria-labelledby");
  return triggerId === null ? null : document.getElementById(triggerId);
}

function restoreFocus(origin: HTMLElement): void {
  origin.focus();
  if (document.activeElement === origin || !origin.matches(":disabled")) {
    return;
  }
  // Gesperrt, solange die Aktion läuft: Der Fokus folgt, sobald das Element wieder bedienbar ist und niemand ihn sonst hat.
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

// Für `onCloseAutoFocus`: Radix kennt nur die eigene Auslöser-Schaltfläche; ein Dialog, den ein Zustand öffnet, ließe den Fokus sonst am Anfang des Dokuments.
export function returnFocus(event: Event, origin: HTMLElement | null): void {
  if (event.defaultPrevented || origin === null || !origin.isConnected) {
    return;
  }
  event.preventDefault();
  restoreFocus(origin);
}

// Ein Schritt nach einer Aktion, deren Schaltfläche verschwinden kann (`shown`): ob der Fokus jetzt an das Element geht, das bleibt, und ob danach weiter gewartet wird. Gewartet wird, solange die Aktion läuft (`busy`); danach gilt die Vormerkung nicht mehr.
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

// Was Tab nach einem Element erreicht, das verschwunden ist: das erste bedienbare Element in `container`. Was verborgen ist, nimmt den Fokus nicht an; dann geht es zum nächsten.
const TABBABLE =
  "a[href], button:not(:disabled), input:not(:disabled):not([type='hidden']), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex='-1']), [contenteditable='true']";

export function focusFirstIn(container: HTMLElement | null): void {
  for (const candidate of container?.querySelectorAll<HTMLElement>(TABBABLE) ?? []) {
    candidate.focus();
    if (document.activeElement === candidate) {
      return;
    }
  }
}
