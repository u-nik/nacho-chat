import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { toast } from "sonner";
import { useSignedInAccount } from "@/components/account/use-signed-in-account";
import { useConversationName } from "@/components/conversation/use-conversation-name";
import { CALL_RING_MS, CALL_RUNG_KEPT } from "@/constants/chat";
import { useCallStore } from "@/lib/call-session";
import { ringsFor, runningCall } from "@/lib/calls";
import { conversationQueries } from "@/lib/queries/conversations";
import { cameBeforeEnd, isQuiet } from "@/lib/quiet";
import { useMessages } from "@/messages";
import type { Conversation, Space } from "@/types";
import { useCallActions } from "./use-call-actions";

// Which calls have rung in this tab: each one rings once, also after it was dismissed. Only the newest are kept.
const rung = new Set<string>();

function noteRung(callId: string) {
  rung.add(callId);
  for (const oldest of rung) {
    if (rung.size <= CALL_RUNG_KEPT) {
      break;
    }
    rung.delete(oldest);
  }
}

// A call in a direct message of the Space rings in the open window as well: the browser's notification does not show
// while the person looks at it (3.29). "Join" opens the direct message, as the notification's does. Answering or the
// call's end takes the ringing along, and so does a pause of the notifications. A call from a quiet time never rings,
// not even once that is over: the counters and the entry say that it is there.
export function CallRinging({ space }: { space: Space }) {
  const texts = useMessages().call;
  const actions = useCallActions(space);
  const nameOf = useConversationName(space);
  const navigate = useNavigate();
  const inCall = useCallStore((state) => state.place?.callId ?? null);
  const memberId = space.membership.memberId;
  const { quietTime } = useSignedInAccount();
  const ringing = useQuery({
    ...conversationQueries.list(space.id),
    select: (list) => list.items.filter((conversation) => ringsFor(conversation, memberId, inCall)),
  }).data;
  const shown = useRef(new Map<string, Conversation>());
  const answer = (conversation: Conversation, callId: string) => {
    void navigate({ to: "/s/$slug/c/$conversationId", params: { slug: space.slug, conversationId: conversation.id } });
    actions.join(conversation, callId);
  };
  const latest = useRef({ texts, answer, nameOf });
  latest.current = { texts, answer, nameOf };

  useEffect(() => {
    const now = new Set<string>();
    for (const conversation of ringing ?? []) {
      const call = runningCall(conversation);
      if (call === null) {
        continue;
      }
      if (isQuiet(quietTime, Date.now())) {
        // Not noted as rung: it may have begun after a quiet time whose end the page has not heard of yet.
        continue;
      }
      if (cameBeforeEnd(quietTime, call.startedAt)) {
        // Noted: other working hours, or none, move the end the server names, and the call stays silent all the same.
        noteRung(call.id);
        continue;
      }
      now.add(call.id);
      if (rung.has(call.id)) {
        continue;
      }
      noteRung(call.id);
      shown.current.set(call.id, conversation);
      const { texts: words, nameOf: name } = latest.current;
      toast(words.ringing(name(conversation)), {
        id: `call-${call.id}`,
        description: words.ringingText,
        duration: CALL_RING_MS,
        action: { label: words.join, onClick: () => latest.current.answer(conversation, call.id) },
        cancel: { label: words.dismiss, onClick: () => {} },
        testId: "toast-call-ringing",
      });
    }
    for (const id of shown.current.keys()) {
      if (!now.has(id)) {
        toast.dismiss(`call-${id}`);
        shown.current.delete(id);
      }
    }
  }, [ringing, quietTime]);
  return null;
}
