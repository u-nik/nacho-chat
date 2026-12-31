import { useMemo, useSyncExternalStore } from "react";
import { useSignedInAccount } from "@/components/account/use-signed-in-account";
import { useDraftSync } from "@/components/drafts/use-draft-sync";
import type { ReadableSeconds } from "@/constants/self-deleting";
import type { DraftSpot } from "@/lib/draft-sync";
import { placeKey } from "@/lib/message-drafts";
import { choiceOf, choose, textWritten, useSelfDeletingStore } from "@/lib/self-deleting-store";

interface ReadableChoice {
  // For how long the message in the composer is readable once somebody opens it, null for an ordinary one.
  readableSeconds: ReadableSeconds | null;
  chooseReadable: (seconds: ReadableSeconds | null) => void;
  // The person is about to change the text of the draft.
  written: (next: string) => void;
}

// Whether what is written in a composer deletes itself (specification 3.7).
export function useReadableChoice(
  spaceId: string,
  conversationId: string,
  threadRootId: string | null,
): ReadableChoice {
  const { id: accountId } = useSignedInAccount();
  const drafts = useDraftSync();
  const spot = useMemo<DraftSpot>(
    () => ({ spaceId, conversationId, threadRootId }),
    [spaceId, conversationId, threadRootId],
  );
  const place = placeKey(spot);
  const isEmpty = () => drafts.draft(spot).text === "";
  const empty = useSyncExternalStore(drafts.subscribe, isEmpty);
  return {
    readableSeconds: useSelfDeletingStore((state) => choiceOf(state, accountId, place, empty)),
    chooseReadable: (seconds) => choose(accountId, place, seconds),
    written: (next) => textWritten(accountId, place, isEmpty(), next),
  };
}
