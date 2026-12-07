// Whoever switches to a conversation by keyboard (keyboard shortcut, quick switcher) keeps writing there: its composer
// takes focus as soon as it is in place and can get it. The request expires if that does not happen soon, for example
// in an archived channel.
const FOCUS_REQUEST_MS = 5000;

// `conversationId` null: the conversation that appears next, just not `except`, which is still in place.
let wanted: { conversationId: string | null; except: string | null; at: number } | null = null;
// The composer of the shown conversation, as long as it is in place. `focus` says whether it got focus.
let shown: { conversationId: string; focus: () => boolean } | null = null;

// Requests focus for this conversation's composer. Without an ID, the request applies to the conversation in which
// another Space is about to open: only that Space's route decides which one it is.
export function requestComposerFocus(conversationId: string | null, now = Date.now()): void {
  wanted = { conversationId, except: conversationId === null ? (shown?.conversationId ?? null) : null, at: now };
}

function meant(conversationId: string): boolean {
  return (
    wanted !== null && (wanted.conversationId ?? conversationId) === conversationId && wanted.except !== conversationId
  );
}

// Fulfills the request once the composer of its conversation is in place. If a dialog holds focus, this fails: the
// request stays until the dialog closes and tries again. true: the composer has focus.
export function grantComposerFocus(now = Date.now()): boolean {
  if (wanted === null) {
    return false;
  }
  if (now - wanted.at >= FOCUS_REQUEST_MS) {
    wanted = null;
    return false;
  }
  if (shown === null || !meant(shown.conversationId) || !shown.focus()) {
    return false;
  }
  wanted = null;
  return true;
}

// Registers a conversation's composer and fulfills a request that is already waiting for it. The return value
// unregisters it.
export function registerComposer(conversationId: string, focus: () => boolean, now = Date.now()): () => void {
  const entry = { conversationId, focus };
  shown = entry;
  grantComposerFocus(now);
  return () => {
    if (shown === entry) {
      shown = null;
    }
  };
}
