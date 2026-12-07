// The search field of the open "Search" view, while it is in place. Whoever presses the search shortcut there lands in
// it instead of reopening the search empty.
let shown: { focus: () => void } | null = null;

// Registers the search field; the returned function unregisters it.
export function registerSearchField(focus: () => void): () => void {
  const entry = { focus };
  shown = entry;
  return () => {
    if (shown === entry) {
      shown = null;
    }
  };
}

// Focuses the search field if it is in place. false: the search is not open.
export function focusSearchField(): boolean {
  if (shown === null) {
    return false;
  }
  shown.focus();
  return true;
}
