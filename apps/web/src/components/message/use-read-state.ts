import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { useMarkedReadAt } from "@/components/conversation/use-mark-read";
import { READ_STATE_DELAY_MS } from "@/constants/chat";
import { $api } from "@/lib/api/client";
import { isRetryable } from "@/lib/api/errors";
import { sendScope } from "@/lib/queries/draft-store";
import { applyReadState, applySeen } from "@/lib/queries/sync";
import { readReportDue } from "@/lib/read-state";
import { useMessages } from "@/messages";
import type { Conversation, Message } from "@/types";
import { useHistoryVisible } from "./use-history-visible";

const READ_STATE_PATH = "/api/v1/spaces/{spaceId}/conversations/{conversationId}/read-state";
const REPORT_RETRIES = 2;

interface ReadStateOptions {
  // The history is where it should be on opening.
  positioned: boolean;
  // The bottom end of what is loaded is visible.
  atBottom: boolean;
  // The highest loaded sequence number: whoever sees the end has read up to there.
  lastLoadedSeq: number;
  // The newest loaded message of somebody else: only there does seeing it tell anybody anything.
  lastOthersSeq: number;
  // Something is marked as unread: the state stays put until the person reads on or opens the conversation again.
  held: boolean;
  // One of the person's own messages is on its way: nothing is reported meanwhile.
  sending: boolean;
  // The "New" divider moves in front of the message from which on everything is unread again, and the state holds.
  onMarkedUnread: (lastReadSeq: number) => void;
  // Nothing holds the state anymore: marking failed, or the person has marked the conversation as read since.
  onReleased: () => void;
}

interface ReadState {
  markUnread: (message: Message) => void;
}

// Reports the read state as soon as the end of the history is in view and the person has the history in front of them
// (useHistoryVisible): a conversation that a thread or a dialog covers reads nothing. Never backward, unless the person
// marks something as unread. Only this report says that the messages were in view (`inView`), which their authors learn
// in a direct message (specification 3.13).
export function useReadState(spaceId: string, conversation: Conversation, options: ReadStateOptions): ReadState {
  const messages = useMessages();
  const queryClient = useQueryClient();
  const visible = useHistoryVisible();
  const conversationId = conversation.id;
  const lastReadSeq = conversation.membership?.lastReadSeq ?? null;
  const lastSeenSeq = conversation.membership?.seen?.lastSeenSeq ?? null;
  const { positioned, atBottom, lastLoadedSeq, lastOthersSeq, held, sending, onMarkedUnread, onReleased } = options;
  const [failedSeq, setFailedSeq] = useState<number | null>(null);
  // When the person last marked something here as unread.
  const unreadAt = useRef(0);

  // Reporting, resetting and sending (use-send-message) go out one after another: the server sees them in the order in
  // which the person triggers them. A report that is already on its way thus arrives before the person's own message
  // and does not set the read state back behind it.
  const scope = sendScope(conversationId);

  const { mutate: report, isPending: reporting } = $api.useMutation("put", READ_STATE_PATH, {
    scope,
    retry: (failures, error) => failures < REPORT_RETRIES && isRetryable(error),
    onSuccess: (state, variables) => {
      const { path } = variables.params;
      applyReadState(queryClient, path.spaceId, path.conversationId, state.lastReadSeq, state.mentionCount);
      applySeen(queryClient, path.spaceId, path.conversationId, null, variables.body.lastReadSeq);
    },
    // Silently: the state is reported again as soon as something changes or the person looks again.
    onError: (_error, variables) => setFailedSeq(variables.body.lastReadSeq),
  });

  const { mutate: rewind } = $api.useMutation("put", READ_STATE_PATH, {
    scope,
    meta: { errorToast: messages.message.markUnreadFailed },
    onSuccess: (state, variables) => {
      const { path } = variables.params;
      applyReadState(queryClient, path.spaceId, path.conversationId, state.lastReadSeq, state.mentionCount);
    },
    onError: onReleased,
  });

  const due = readReportDue({
    lastReadSeq,
    lastLoadedSeq,
    lastSeenSeq,
    lastOthersSeq,
    watching: positioned && atBottom && visible,
    held,
    reporting,
    sending,
    failedSeq,
  });

  useEffect(() => {
    if (!due) {
      return;
    }
    const timer = window.setTimeout(() => {
      report({ params: { path: { spaceId, conversationId } }, body: { lastReadSeq: lastLoadedSeq, inView: true } });
    }, READ_STATE_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [due, report, spaceId, conversationId, lastLoadedSeq]);

  const readAt = useMarkedReadAt(spaceId, conversationId);
  useEffect(() => {
    if (held && readAt > unreadAt.current) {
      onReleased();
    }
  }, [readAt, held, onReleased]);

  useEffect(() => {
    if (!visible || !atBottom) {
      setFailedSeq(null);
    }
  }, [visible, atBottom]);

  const markUnread = useCallback(
    (message: Message) => {
      const before = message.seq - 1;
      unreadAt.current = Date.now();
      onMarkedUnread(before);
      rewind({ params: { path: { spaceId, conversationId } }, body: { lastReadSeq: before } });
    },
    [rewind, onMarkedUnread, spaceId, conversationId],
  );

  return { markUnread };
}
