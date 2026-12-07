import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useState } from "react";
import { READ_STATE_DELAY_MS } from "@/constants/chat";
import { $api } from "@/lib/api/client";
import { isRetryable } from "@/lib/api/errors";
import { applyReadState } from "@/lib/queries/sync";
import { readReportDue } from "@/lib/read-state";
import { useMessages } from "@/messages";
import type { Conversation, Message } from "@/types";
import { useAttention } from "./use-attention";

const READ_STATE_PATH = "/api/v1/spaces/{spaceId}/conversations/{conversationId}/read-state";
const REPORT_RETRIES = 2;

interface ReadStateOptions {
  // Der Verlauf steht, wo er beim Öffnen stehen soll.
  positioned: boolean;
  // Das untere Ende des Geladenen ist zu sehen.
  atBottom: boolean;
  // Die höchste geladene Sequenznummer: bis dahin hat gelesen, wer das Ende sieht.
  lastLoadedSeq: number;
  // Etwas ist als ungelesen markiert: Der Stand bleibt stehen, bis die Person weiterliest oder die Konversation neu öffnet.
  held: boolean;
  // Eine eigene Nachricht ist unterwegs: Solange wird nichts gemeldet.
  sending: boolean;
  // Der Trenner „Neu“ wandert vor die Nachricht, ab der wieder alles ungelesen ist, und der Stand hält.
  onMarkedUnread: (lastReadSeq: number) => void;
  // Das Markieren ist gescheitert: Nichts hält den Stand mehr.
  onMarkUnreadFailed: () => void;
}

interface ReadState {
  markUnread: (message: Message) => void;
}

// Meldet den Lesestand, sobald das Ende des Verlaufs zu sehen ist und das Fenster sichtbar und im Fokus ist; nie rückwärts, außer die Person markiert etwas als ungelesen.
export function useReadState(spaceId: string, conversation: Conversation, options: ReadStateOptions): ReadState {
  const messages = useMessages();
  const queryClient = useQueryClient();
  const attentive = useAttention();
  const conversationId = conversation.id;
  const lastReadSeq = conversation.membership?.lastReadSeq ?? null;
  const { positioned, atBottom, lastLoadedSeq, held, sending, onMarkedUnread, onMarkUnreadFailed } = options;
  const [failedSeq, setFailedSeq] = useState<number | null>(null);

  // Melden, Zurücksetzen und Senden (use-send-message) gehen nacheinander hinaus: Der Server sieht sie in der Reihenfolge, in der die Person sie auslöst. Eine Meldung, die schon unterwegs ist, kommt so vor der eigenen Nachricht an und setzt den Lesestand nicht hinter sie zurück.
  const scope = { id: `send:${conversationId}` };

  const { mutate: report, isPending: reporting } = $api.useMutation("put", READ_STATE_PATH, {
    scope,
    retry: (failures, error) => failures < REPORT_RETRIES && isRetryable(error),
    onSuccess: (state, variables) => {
      const { path } = variables.params;
      applyReadState(queryClient, path.spaceId, path.conversationId, state.lastReadSeq, state.mentionCount);
    },
    // Still: Der Stand wird wieder gemeldet, sobald sich etwas ändert oder die Person neu hinsieht.
    onError: (_error, variables) => setFailedSeq(variables.body.lastReadSeq),
  });

  const { mutate: rewind } = $api.useMutation("put", READ_STATE_PATH, {
    scope,
    meta: { errorToast: messages.message.markUnreadFailed },
    onSuccess: (state, variables) => {
      const { path } = variables.params;
      applyReadState(queryClient, path.spaceId, path.conversationId, state.lastReadSeq, state.mentionCount);
    },
    onError: onMarkUnreadFailed,
  });

  const due = readReportDue({
    lastReadSeq,
    lastLoadedSeq,
    watching: positioned && atBottom && attentive,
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
      report({ params: { path: { spaceId, conversationId } }, body: { lastReadSeq: lastLoadedSeq } });
    }, READ_STATE_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [due, report, spaceId, conversationId, lastLoadedSeq]);

  useEffect(() => {
    if (!attentive || !atBottom) {
      setFailedSeq(null);
    }
  }, [attentive, atBottom]);

  const markUnread = useCallback(
    (message: Message) => {
      const before = message.seq - 1;
      onMarkedUnread(before);
      rewind({ params: { path: { spaceId, conversationId } }, body: { lastReadSeq: before } });
    },
    [rewind, onMarkedUnread, spaceId, conversationId],
  );

  return { markUnread };
}
