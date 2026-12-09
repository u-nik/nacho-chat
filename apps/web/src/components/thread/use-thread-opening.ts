import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useEffectEvent, useState } from "react";
import { openThread, threadOpensAt } from "@/lib/queries/threads";

type OpeningState = { status: "ready" } | { status: "pending" } | { status: "failed"; error: unknown };

export type ThreadOpening = OpeningState & { retry: () => void };

// On opening, makes sure that the slice of the thread's replies contains the spot where it should be: the linked
// reply, however far back it is, otherwise the end. Usually the slice is in the cache like that or loads from the end
// by itself; otherwise it is fetched once. Like useHistoryOpening for a conversation's history.
export function useThreadOpening(
  spaceId: string,
  conversationId: string,
  rootId: string,
  anchorId: string | null,
): ThreadOpening {
  const queryClient = useQueryClient();
  const [state, setState] = useState<OpeningState>(() => ({
    status: threadOpensAt(queryClient, spaceId, conversationId, rootId, anchorId) ? "ready" : "pending",
  }));
  const open = useEffectEvent((signal: AbortSignal) =>
    openThread(queryClient, spaceId, conversationId, rootId, anchorId, signal),
  );
  const pending = state.status === "pending";

  useEffect(() => {
    if (!pending) {
      return;
    }
    // An opening nobody waits for any more must not move the slice under the one that followed it.
    const attempt = new AbortController();
    open(attempt.signal).then(
      () => {
        if (!attempt.signal.aborted) {
          setState({ status: "ready" });
        }
      },
      (error: unknown) => {
        if (!attempt.signal.aborted) {
          setState({ status: "failed", error });
        }
      },
    );
    return () => attempt.abort();
  }, [pending]);

  return { ...state, retry: () => setState({ status: "pending" }) };
}
