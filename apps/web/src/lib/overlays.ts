import { createStore } from "zustand/vanilla";

// Was sich von überall öffnen lässt, per Tastenkürzel oder Schaltfläche: der Schnellwechsler und der Kürzel-Dialog. Offen ist höchstens eines.
export type Overlay = "switcher" | "shortcuts";

export const overlayStore = createStore<{ open: Overlay | null }>(() => ({ open: null }));

export function showOverlay(overlay: Overlay): void {
  overlayStore.setState({ open: overlay });
}

// Schließt nur, was offen ist: Die Meldung eines Dialogs, der schon ersetzt wurde, schließt den neuen nicht.
export function closeOverlay(overlay: Overlay): void {
  if (overlayStore.getState().open === overlay) {
    overlayStore.setState({ open: null });
  }
}
