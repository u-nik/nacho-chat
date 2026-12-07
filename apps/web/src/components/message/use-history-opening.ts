import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useEffectEvent, useState } from "react";
import { historyOpensAt, openHistory } from "@/lib/queries/messages";
import type { Conversation } from "@/types";

type OpeningState = { status: "ready" } | { status: "pending" } | { status: "failed"; error: unknown };

export type HistoryOpening = OpeningState & { retry: () => void };

// On opening, makes sure that the history's range contains the spot where it should be: the linked message, otherwise
// the first unread one, otherwise the end. Usually the range is already in the cache like that; otherwise it is fetched
// once.
export function useHistoryOpening(
  spaceId: string,
  conversation: Conversation,
  anchorId: string | null,
): HistoryOpening {
  const queryClient = useQueryClient();
  const [state, setState] = useState<OpeningState>(() => ({
    status: historyOpensAt(queryClient, spaceId, conversation, anchorId) ? "ready" : "pending",
  }));
  // The spot applies as it was on opening; the read state changes afterwards without the history jumping.
  const open = useEffectEvent(() => openHistory(queryClient, spaceId, conversation, anchorId));
  const pending = state.status === "pending";

  useEffect(() => {
    if (!pending) {
      return;
    }
    let current = true;
    open().then(
      () => {
        if (current) {
          setState({ status: "ready" });
        }
      },
      (error: unknown) => {
        if (current) {
          setState({ status: "failed", error });
        }
      },
    );
    return () => {
      current = false;
    };
  }, [pending]);

  return { ...state, retry: () => setState({ status: "pending" }) };
}
