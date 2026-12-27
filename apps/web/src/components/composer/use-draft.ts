import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { useDraftSync } from "@/components/drafts/use-draft-sync";
import type { DraftSpot, OpenComposer } from "@/lib/draft-sync";
import type { Draft } from "@/lib/message-drafts";

interface ComposerDraft {
  draft: Draft;
  // Files that wait with the draft on another device.
  filesElsewhere: number;
  // The person changed the text.
  store: (draft: Draft) => void;
  // Only what the field knows about its names has changed.
  keep: (draft: Draft) => void;
  // The text has gone out as a message, and the server has deleted the draft with it.
  sent: () => void;
  // The text did its work without becoming a message here.
  erase: () => void;
  // Whether the person is in the composer.
  setWriting: (writing: boolean) => void;
  // The field holds what is on its way: nothing replaces it.
  setLocked: (locked: boolean) => void;
}

// The draft of a composer: what this device holds, or else what another one has saved (specification 3.7). `files`: how
// many are attached here.
export function useDraft(
  spaceId: string,
  conversationId: string,
  threadRootId: string | null,
  files: number,
): ComposerDraft {
  const sync = useDraftSync();
  const spot = useMemo<DraftSpot>(
    () => ({ spaceId, conversationId, threadRootId }),
    [spaceId, conversationId, threadRootId],
  );
  const draft = useSyncExternalStore(sync.subscribe, () => sync.draft(spot));
  const filesElsewhere = useSyncExternalStore(sync.subscribe, () => sync.filesElsewhere(spot));
  const composer = useRef<OpenComposer | null>(null);

  useEffect(() => {
    const opened = sync.open(spot);
    composer.current = opened;
    return () => {
      composer.current = null;
      opened.close();
    };
  }, [sync, spot]);

  useEffect(() => sync.filesChanged(spot, files), [sync, spot, files]);

  const setWriting = useCallback((writing: boolean) => composer.current?.focus(writing), []);
  const setLocked = useCallback((locked: boolean) => composer.current?.lock(locked), []);

  return {
    draft,
    filesElsewhere,
    store: (next) => sync.change(spot, next),
    keep: (next) => sync.change(spot, next, false),
    sent: () => {
      sync.take(spot);
      sync.sent(spot);
    },
    erase: () => sync.erase(spot),
    setWriting,
    setLocked,
  };
}
