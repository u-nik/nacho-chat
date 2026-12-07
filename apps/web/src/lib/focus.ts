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

// Was Tab erreichen kann, gesperrt oder nicht.
const TABBABLE =
  "a[href], button, input:not([type='hidden']), select, textarea, [tabindex]:not([tabindex='-1']), [contenteditable='true']";

function tabbables(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(TABBABLE));
}

// Was Tab nach einem Element erreicht, das verschwunden ist: das erste bedienbare Element in `container`. Was gesperrt oder verborgen ist, nimmt den Fokus nicht an; dann geht es zum nächsten.
export function focusFirstIn(container: HTMLElement | null): void {
  for (const candidate of container === null ? [] : tabbables(container)) {
    candidate.focus();
    if (document.activeElement === candidate) {
      return;
    }
  }
}

// Wo das Element mit dem Fokus stand, bevor es verschwand: woran es zu erkennen ist (Art und Beschriftung), das wievielte dieser Art es war und das wievielte bedienbare überhaupt.
export interface LostFocus {
  signature: string;
  occurrence: number;
  index: number;
}

// Wohin der Fokus geht, wenn das Element `lost` verschwunden ist, unter den bedienbaren Elementen mit diesen Kennzeichen: an das Element derselben Art an derselben Stelle, also dieselbe Schaltfläche der nächsten Zeile, am Ende die der letzten. Gibt es keines dieser Art mehr, an dieselbe Nummer. null, wenn nichts da ist.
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

// Ob ein Element dasteht und den Fokus annähme.
function usable(element: HTMLElement): boolean {
  return element.isConnected && !element.matches(":disabled") && element.closest("[hidden]") === null;
}

// Hält den Fokus in einem Bereich, dessen Inhalt wechselt: einer Liste, aus der eine Zeile verschwindet, oder einer Fehleransicht, die beim neuen Versuch der Ladeanzeige weicht. Verschwindet das Element mit dem Fokus, geht er an das, was an seiner Stelle steht (focusSpot). Ist dort nichts oder ist es gerade gesperrt, hält ihn der Bereich selbst, bis wieder etwas bereitsteht. Wer den Fokus inzwischen woanders hat oder ihn abgegeben hat, behält das. Gibt die Funktion zurück, die das Beobachten beendet.
export function keepFocusIn(container: HTMLElement): () => void {
  // Das Element mit dem Fokus und wo es stand, zuletzt gesehen.
  let last: HTMLElement | null = null;
  let lost: LostFocus = { signature: "", occurrence: 0, index: 0 };
  // Der Bereich hält den Fokus, bis wieder ein Element bereitsteht.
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
  const remember = (event: FocusEvent) => {
    if (!(event.target instanceof HTMLElement) || event.target === container) {
      return;
    }
    const all = tabbables(container);
    const signature = signatureOf(event.target);
    holding = false;
    last = event.target;
    lost = {
      signature,
      occurrence: Math.max(all.filter((element) => signatureOf(element) === signature).indexOf(event.target), 0),
      index: Math.max(all.indexOf(event.target), 0),
    };
  };
  // Gibt die Person den Fokus ins Leere ab, etwa mit einem Klick neben alles Bedienbare, steht das Element danach noch bedienbar da: Dann holt ihn der Bereich nicht zurück, wenn es später verschwindet. Bleibt es gemerkt, wenn es selbst verschwindet, gesperrt oder verborgen wird (der Browser nimmt ihm dann den Fokus) oder wenn der Fokus an ein Menü oder eine Rückfrage dazu geht.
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
  container.addEventListener("focusin", remember);
  container.addEventListener("focusout", leave);
  return () => {
    observer.disconnect();
    container.removeEventListener("focusin", remember);
    container.removeEventListener("focusout", leave);
  };
}
