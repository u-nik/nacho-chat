import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useHistoryVisible } from "@/components/message/use-history-visible";
import { READ_STATE_DELAY_MS } from "@/constants/chat";
import { $api } from "@/lib/api/client";
import { adoptThread } from "@/lib/queries/sync";
import { threadReadDue } from "@/lib/read-state";

const READ_STATE_PATH =
  "/api/v1/spaces/{spaceId}/conversations/{conversationId}/messages/{messageId}/thread/read-state";

interface ThreadReading {
  spaceId: string;
  conversationId: string;
  rootId: string;
  following: boolean;
  lastReadSeq: number;
  // For whoever does not follow: the latest reply that notified them through a group or a keyword and that they have not
  // read.
  noticeSeq: number | null;
  // The highest loaded sequence number in the thread: whoever sees the end has read up to there.
  lastSeq: number;
  // What is loaded reaches the latest reply, and its end is visible.
  atBottom: boolean;
  // One of the person's own replies is on its way: with it the read state moves to the end anyway.
  sending: boolean;
}

// Reports how far the person has read a thread they follow: as soon as its end is in view and the person has the thread
// in front of them (useHistoryVisible). Whoever does not follow has no read state; only a reply that notified them
// through a group or a keyword is marked read that way.
export function useThreadReadState(reading: ThreadReading): void {
  const { spaceId, conversationId, rootId, following, lastReadSeq, noticeSeq, lastSeq, atBottom, sending } = reading;
  const queryClient = useQueryClient();
  const visible = useHistoryVisible();
  const [failedSeq, setFailedSeq] = useState<number | null>(null);

  const { mutate: report, isPending: reporting } = $api.useMutation("put", READ_STATE_PATH, {
    onSuccess: (thread, variables) => adoptThread(queryClient, variables.params.path.spaceId, thread),
    // Silently: the state is reported again as soon as something changes or the person looks again.
    onError: (_error, variables) => setFailedSeq(variables.body.lastReadSeq),
  });

  const due = threadReadDue({
    following,
    lastReadSeq,
    noticeSeq,
    lastSeq,
    watching: visible && atBottom,
    reporting,
    sending,
    failedSeq,
  });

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
    if (!visible || !atBottom) {
      setFailedSeq(null);
    }
  }, [visible, atBottom]);
}
