import { useQuery, useQueryClient, useSuspenseInfiniteQuery } from "@tanstack/react-query";
import { useCallback, useMemo, useState } from "react";
import { type HistoryRow, historyMessages, historyRows, startParam } from "@/lib/messages";
import { isSending, type OutgoingMessage, pendingOutgoing } from "@/lib/outbox";
import { reportMutationError } from "@/lib/queries/client";
import { messageQueries, showHistoryAt } from "@/lib/queries/messages";
import { useMessages } from "@/messages";
import type { Conversation, Message } from "@/types";

const NOTHING_OUTGOING: OutgoingMessage[] = [];

interface ReadingMark {
  // Der Lesestand, hinter dem der Trenner „Neu“ steht; null ohne Trenner.
  unreadAfterSeq: number | null;
  // Die Person hat etwas als ungelesen markiert: Der Stand bleibt stehen, bis sie weiterliest.
  held: boolean;
}

interface History {
  messages: Message[];
  rows: HistoryRow[];
  // Vor dem Geladenen gibt es mehr.
  hasOlder: boolean;
  // Das Geladene reicht bis zur jüngsten Nachricht der Konversation.
  atEnd: boolean;
  // Die höchste geladene Sequenznummer; 0 ohne Nachrichten.
  lastSeq: number;
  // Wann zuletzt etwas abgeschickt wurde, das noch nicht bestätigt ist; rückt der Zeitpunkt vor, hat die Person eben gesendet.
  lastQueuedAt: string | null;
  // Eine eigene Nachricht ist zum Server unterwegs.
  sending: boolean;
  loadingOlder: boolean;
  loadingNewer: boolean;
  // Kein Abruf läuft, und keiner ist gescheitert: Das Rollen darf nachladen.
  idle: boolean;
  // Wie oft der Ausschnitt vom Ende angekommen ist, den `showLatest` bestellt hat.
  landed: number;
  // Woran das Nachladen zuletzt scheiterte; null, wenn nichts scheiterte.
  error: unknown;
  loadOlder: () => void;
  loadNewer: () => void;
  retry: () => void;
  // Stellt den Ausschnitt auf das Ende der Konversation; ist er da, rückt `landed` vor.
  showLatest: () => void;
  held: boolean;
  // Als ungelesen markiert: Der Trenner „Neu“ wandert hinter diesen Lesestand, und der Stand bleibt stehen.
  holdUnreadAt: (lastReadSeq: number) => void;
  // Die Person liest weiter: Der Lesestand darf wieder folgen.
  readOn: () => void;
}

// Der Verlauf einer Konversation: ein Ausschnitt, der nach beiden Seiten nachlädt, mit dem noch nicht Gesendeten am Ende.
export function useHistory(spaceId: string, ownMemberId: string, conversation: Conversation): History {
  const texts = useMessages().history;
  const queryClient = useQueryClient();
  const conversationId = conversation.id;
  const conversationLastSeq = conversation.lastSeq;
  // Beides zählt nur beim Öffnen: Der Beginn des Ausschnitts und der Trenner wandern nicht mit dem Lesestand.
  const [start] = useState(() => startParam(conversation, null));
  const [mark, setMark] = useState<ReadingMark>(() => ({
    unreadAfterSeq:
      conversation.membership !== null && conversation.membership.unreadCount > 0
        ? conversation.membership.lastReadSeq
        : null,
    held: false,
  }));

  // Der Sprung ans Ende: wie viele Abrufe dafür laufen und wie viele angekommen sind.
  const [jump, setJump] = useState({ running: 0, landed: 0 });

  const query = useSuspenseInfiniteQuery(messageQueries.history(spaceId, conversationId, start));
  const { data: outbox } = useQuery(messageQueries.outbox(spaceId, conversationId));
  const { pages } = query.data;

  const messages = useMemo(() => historyMessages(query.data), [query.data]);
  const firstSeq = messages[0]?.seq ?? 0;
  const lastSeq = messages.at(-1)?.seq ?? 0;
  // Eine leere Seite am Rand ist die Auskunft des Servers, dass dort nichts mehr kommt; sie gilt vor dem, was die Liste meint.
  const hasOlder = firstSeq > 1 && !(pages.length > 1 && pages[0]?.items.length === 0);
  const atEnd = lastSeq >= conversationLastSeq || (pages.length > 1 && pages.at(-1)?.items.length === 0);

  const outgoing = useMemo(
    () => (atEnd ? pendingOutgoing(outbox, messages, ownMemberId) : NOTHING_OUTGOING),
    [atEnd, outbox, messages, ownMemberId],
  );
  const { unreadAfterSeq } = mark;
  const rows = useMemo(
    () => historyRows(messages, outgoing, { unreadAfterSeq, ownMemberId }),
    [messages, outgoing, unreadAfterSeq, ownMemberId],
  );

  const { fetchPreviousPage, fetchNextPage, refetch, isFetching, isError } = query;
  const loadOlder = useCallback(() => void fetchPreviousPage(), [fetchPreviousPage]);
  const loadNewer = useCallback(() => void fetchNextPage(), [fetchNextPage]);

  const retry = () => {
    if (query.isFetchPreviousPageError) {
      void fetchPreviousPage();
    } else if (query.isFetchNextPageError) {
      void fetchNextPage();
    } else {
      void refetch();
    }
  };

  const showLatest = useCallback(() => {
    setJump((current) => ({ ...current, running: current.running + 1 }));
    showHistoryAt(queryClient, spaceId, conversationId, conversationLastSeq, {}).then(
      () => setJump((current) => ({ running: current.running - 1, landed: current.landed + 1 })),
      (error: unknown) => {
        setJump((current) => ({ ...current, running: current.running - 1 }));
        reportMutationError(texts.loadFailed, error);
      },
    );
  }, [queryClient, spaceId, conversationId, conversationLastSeq, texts]);

  const holdUnreadAt = useCallback((lastReadSeq: number) => setMark({ unreadAfterSeq: lastReadSeq, held: true }), []);
  const readOn = useCallback(() => setMark((current) => (current.held ? { ...current, held: false } : current)), []);

  return {
    messages,
    rows,
    hasOlder,
    atEnd,
    lastSeq,
    lastQueuedAt: outbox.at(-1)?.createdAt ?? null,
    sending: isSending(outbox),
    loadingOlder: query.isFetchingPreviousPage,
    loadingNewer: query.isFetchingNextPage,
    // Während des Sprungs lädt das Rollen nichts nach: Jeder Abruf des alten Ausschnitts stellte ihn wieder her, sobald er antwortet.
    idle: !isFetching && !isError && jump.running === 0,
    landed: jump.landed,
    error: isError ? query.error : null,
    loadOlder,
    loadNewer,
    retry,
    showLatest,
    held: mark.held,
    holdUnreadAt,
    readOn,
  };
}
