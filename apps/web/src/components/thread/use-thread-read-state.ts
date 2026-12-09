import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useAttention } from "@/components/message/use-attention";
import { READ_STATE_DELAY_MS } from "@/constants/chat";
import { $api } from "@/lib/api/client";
import { adoptThread } from "@/lib/queries/sync";

const READ_STATE_PATH =
  "/api/v1/spaces/{spaceId}/conversations/{conversationId}/messages/{messageId}/thread/read-state";

interface ThreadReading {
  spaceId: string;
  conversationId: string;
  rootId: string;
  following: boolean;
  lastReadSeq: number;
  // The highest loaded sequence number in the thread: whoever sees the end has read up to there.
  lastSeq: number;
  // What is loaded reaches the latest reply, and its end is visible.
  atBottom: boolean;
  // One of the person's own replies is on its way: with it the read state moves to the end anyway.
  sending: boolean;
  // Told whether the person is reading the thread at its end right now: what arrives there is read at once.
  onReading: (reading: boolean) => void;
}

// Reports how far the person has read a thread they follow: as soon as its end is visible and the window is visible and
// focused. Whoever does not follow has no read state.
export function useThreadReadState(reading: ThreadReading): void {
  const { spaceId, conversationId, rootId, following, lastReadSeq, lastSeq, atBottom, sending, onReading } = reading;
  const queryClient = useQueryClient();
  const attentive = useAttention();
  const [failedSeq, setFailedSeq] = useState<number | null>(null);

  const { mutate: report, isPending: reporting } = $api.useMutation("put", READ_STATE_PATH, {
    onSuccess: (thread, variables) => adoptThread(queryClient, variables.params.path.spaceId, thread),
    // Silently: the state is reported again as soon as something changes or the person looks again.
    onError: (_error, variables) => setFailedSeq(variables.body.lastReadSeq),
  });

  const due =
    following && attentive && atBottom && !sending && !reporting && lastSeq > lastReadSeq && lastSeq !== failedSeq;

  useEffect(() => {
    if (!due) {
      return;
    }
    const timer = window.setTimeout(() => {
      report({
        params: { path: { spaceId, conversationId, messageId: rootId } },
        body: { lastReadSeq: lastSeq },
      });
    }, READ_STATE_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [due, report, spaceId, conversationId, rootId, lastSeq]);

  useEffect(() => {
    if (!attentive || !atBottom) {
      setFailedSeq(null);
    }
  }, [attentive, atBottom]);

  // A reply that arrives while the person reads at the end is unread only for the moment until its report: the history
  // next to the thread does not mark it as new in between.
  const atEnd = following && attentive && atBottom;
  useEffect(() => {
    onReading(atEnd);
    return () => onReading(false);
  }, [atEnd, onReading]);
}
