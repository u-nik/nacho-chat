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
  // Die höchste geladene Sequenznummer im Thread: bis dahin hat gelesen, wer das Ende sieht.
  lastSeq: number;
  // Das Geladene reicht bis zur jüngsten Antwort, und ihr Ende ist zu sehen.
  atBottom: boolean;
  // Eine eigene Antwort ist unterwegs: Mit ihr rückt der Lesestand ohnehin ans Ende.
  sending: boolean;
}

// Meldet, bis wohin die Person einen Thread gelesen hat, dem sie folgt: sobald sein Ende zu sehen ist und das Fenster sichtbar und im Fokus. Wer nicht folgt, hat keinen Lesestand.
export function useThreadReadState(reading: ThreadReading): void {
  const { spaceId, conversationId, rootId, following, lastReadSeq, lastSeq, atBottom, sending } = reading;
  const queryClient = useQueryClient();
  const attentive = useAttention();
  const [failedSeq, setFailedSeq] = useState<number | null>(null);

  const { mutate: report, isPending: reporting } = $api.useMutation("put", READ_STATE_PATH, {
    onSuccess: (thread, variables) => adoptThread(queryClient, variables.params.path.spaceId, thread),
    // Still: Der Stand wird wieder gemeldet, sobald sich etwas ändert oder die Person neu hinsieht.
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
}
