import { createStore } from "zustand/vanilla";

// What can be opened from anywhere, by keyboard shortcut or button: the quick switcher and the shortcuts dialog. At
// most one is open.
export type Overlay = "switcher" | "shortcuts";

export const overlayStore = createStore<{ open: Overlay | null }>(() => ({ open: null }));

export function showOverlay(overlay: Overlay): void {
  overlayStore.setState({ open: overlay });
}

// Closes only what is open: the report of a dialog that has already been replaced does not close the new one.
export function closeOverlay(overlay: Overlay): void {
  if (overlayStore.getState().open === overlay) {
    overlayStore.setState({ open: null });
  }
}
