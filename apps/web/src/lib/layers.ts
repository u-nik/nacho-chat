import { createStore } from "zustand/vanilla";

// A layer in front of the page: a dialog, a sheet, the navigation drawer. The browser's back button closes the topmost
// one instead of leaving the view (docs/specification.md 3.16).
export interface Layer {
  close: () => void;
}

export const layerStore = createStore<{ layers: readonly Layer[] }>(() => ({ layers: [] }));

// Puts a layer on top; the returned function takes it away again, wherever it is in the stack by then.
export function openLayer(layer: Layer): () => void {
  layerStore.setState((state) => ({ layers: [...state.layers, layer] }));
  return () => removeLayer(layer);
}

function removeLayer(layer: Layer): void {
  layerStore.setState((state) =>
    state.layers.includes(layer) ? { layers: state.layers.filter((entry) => entry !== layer) } : state,
  );
}

// The topmost layer. It leaves the stack only once it has closed: a dialog that asks first (unsaved input) and stays
// open keeps its place, and the history gives it a new entry.
export function topLayer(): Layer | null {
  return layerStore.getState().layers.at(-1) ?? null;
}

export interface HistoryPosition {
  // At least one layer is open.
  open: boolean;
  // The current entry of the history is one that a layer added.
  marked: boolean;
  // A step of the history is still on its way: whatever happens next waits for it.
  settling: boolean;
  // The browser arrived at the current entry going forward.
  forward: boolean;
}

// What the history does so that the back button closes the topmost layer: while a layer is open, the current entry is
// one that a layer added, so that going back stays on the page. An entry like that without a layer holds nothing:
// whoever closes the layer otherwise is taken off it, and whoever arrives at it going back (it stayed behind a link
// followed from the layer) moves on past it. Whoever arrives at it going forward stays: the next step forward leads on,
// and the next layer uses the entry.
export function historyStep({ open, marked, settling, forward }: HistoryPosition): "push" | "back" | null {
  if (settling) {
    return null;
  }
  if (open) {
    return marked ? null : "push";
  }
  return marked && !forward ? "back" : null;
}
