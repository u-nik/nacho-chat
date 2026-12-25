// Whoever switches to a conversation by keyboard (keyboard shortcut, quick switcher) keeps writing there, and so does
// whoever goes on with a draft from the overview, also in a thread: the composer takes focus as soon as it is in place
// and can get it. The request expires if that does not happen soon, for example in an archived channel.
const FOCUS_REQUEST_MS = 5000;

// Composers go by their place (placeKey, message-drafts.ts): the ID of the conversation, or that and the one of the
// thread behind a colon.
function inThread(key: string): boolean {
  return key.includes(":");
}

// `key` null: the conversation that appears next, just not `except`, which is still in place.
let wanted: { key: string | null; except: string | null; at: number } | null = null;
// The composers that are in place: that of the shown conversation and that of the open thread. `focus` says whether it
// got focus.
const shown = new Map<string, { focus: () => boolean }>();

// Requests focus for the composer at this place. Without one, the request applies to the conversation in which another
// Space is about to open: only that Space's route decides which one it is.
export function requestComposerFocus(key: string | null, now = Date.now()): void {
  const except = key === null ? ([...shown.keys()].find((entry) => !inThread(entry)) ?? null) : null;
  wanted = { key, except, at: now };
}

function meant(key: string): boolean {
  if (wanted === null) {
    return false;
  }
  return wanted.key === null ? !inThread(key) && wanted.except !== key : wanted.key === key;
}

// Fulfills the request once the composer it means is in place. If a dialog holds focus, this fails: the request stays
// until the dialog closes and tries again. true: the composer has focus.
export function grantComposerFocus(now = Date.now()): boolean {
  if (wanted === null) {
    return false;
  }
  if (now - wanted.at >= FOCUS_REQUEST_MS) {
    wanted = null;
    return false;
  }
  const composer = [...shown].find(([key]) => meant(key))?.[1];
  if (composer === undefined || !composer.focus()) {
    return false;
  }
  wanted = null;
  return true;
}

// Registers a composer and fulfills a request that is already waiting for it. The return value unregisters it.
export function registerComposer(key: string, focus: () => boolean, now = Date.now()): () => void {
  const entry = { focus };
  shown.set(key, entry);
  grantComposerFocus(now);
  return () => {
    if (shown.get(key) === entry) {
      shown.delete(key);
    }
  };
}
