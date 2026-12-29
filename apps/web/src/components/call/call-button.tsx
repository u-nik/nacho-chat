import { Phone } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useCallStore } from "@/lib/call-session";
import { offersCall, runningCall } from "@/lib/calls";
import { callsHere } from "@/lib/calls-here";
import { isOwnChat } from "@/lib/conversations";
import { useMessages } from "@/messages";
import type { Conversation, Space } from "@/types";
import { useCallActions } from "./use-call-actions";

interface CallButtonProps {
  space: Space;
  conversation: Conversation;
  // In a dialog the button says what it does, and the dialog makes room for the call first. false: it stays, and nothing
  // is called.
  leave?: () => Promise<boolean>;
}

// Starts a call in the conversation's header, or joins the one that runs there. Whoever is in it has the call's own
// view above the history instead, and nobody calls themselves.
export function CallButton({ space, conversation, leave }: CallButtonProps) {
  const texts = useMessages().call;
  const actions = useCallActions(space);
  const inside = useCallStore((state) => state.place?.conversationId === conversation.id);
  if (!offersCall(conversation, callsHere) || isOwnChat(conversation) || inside) {
    return null;
  }
  const call = runningCall(conversation);
  const label = call === null ? texts.start : texts.joinCall;
  const enter = () => (call === null ? actions.start(conversation) : actions.join(conversation, call.id));
  if (leave !== undefined) {
    return (
      <Button
        variant="secondary"
        size="sm"
        disabled={actions.starting}
        onClick={() => {
          void leave().then((left) => {
            if (left) {
              enter();
            }
          });
        }}
        data-testid="call-start"
        data-running={call !== null}
      >
        <Phone aria-hidden="true" />
        {label}
      </Button>
    );
  }
  return (
    <Button
      variant="ghost"
      size="icon"
      className="text-muted hover:text-foreground"
      aria-label={label}
      title={label}
      disabled={actions.starting}
      onClick={enter}
      data-testid="call-start"
      data-running={call !== null}
    >
      <Phone aria-hidden="true" />
    </Button>
  );
}
