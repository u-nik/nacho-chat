import { createStore } from "zustand/vanilla";

// What the app shell opens from anywhere; at most one at a time, so opening another from the drawer closes the drawer.
export type Overlay = "switcher" | "shortcuts" | "create-space" | "pause" | "status" | "navigation";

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
