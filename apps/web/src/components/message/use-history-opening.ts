import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useEffectEvent, useState } from "react";
import { historyOpensAt, openHistory } from "@/lib/queries/messages";
import type { Conversation } from "@/types";

type OpeningState = { status: "ready" } | { status: "pending" } | { status: "failed"; error: unknown };

export type HistoryOpening = OpeningState & { retry: () => void };

// Sorgt beim Öffnen dafür, dass der Ausschnitt des Verlaufs die Stelle enthält, an der er stehen soll: die verlinkte Nachricht, sonst die erste ungelesene, sonst das Ende. Meist liegt er schon so im Cache; sonst wird er einmal geholt.
export function useHistoryOpening(
  spaceId: string,
  conversation: Conversation,
  anchorId: string | null,
): HistoryOpening {
  const queryClient = useQueryClient();
  const [state, setState] = useState<OpeningState>(() => ({
    status: historyOpensAt(queryClient, spaceId, conversation, anchorId) ? "ready" : "pending",
  }));
  // Die Stelle gilt, wie sie beim Öffnen war; der Lesestand ändert sich danach, ohne dass der Verlauf springt.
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
