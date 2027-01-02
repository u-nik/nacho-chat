import { Phone } from "lucide-react";
import { Button } from "@/components/ui/button";
import { beganWithScreen, runningCall } from "@/lib/calls";
import { useMessages } from "@/messages";
import type { Conversation, Space } from "@/types";
import { useCallActions } from "./use-call-actions";
import { useCallOffer } from "./use-call-offer";

interface CallButtonProps {
  space: Space;
  conversation: Conversation;
  // In a dialog the button says what it does, and the dialog makes room for the call first. false: it stays, and nothing
  // is called.
  leave?: () => Promise<boolean>;
}

// Starts a call in the conversation's header, or joins the one that runs there.
export function CallButton({ space, conversation, leave }: CallButtonProps) {
  const texts = useMessages().call;
  const actions = useCallActions(space);
  if (!useCallOffer(conversation)) {
    return null;
  }
  const call = runningCall(conversation);
  const label = call === null ? texts.start : beganWithScreen(call) ? texts.shared.join : texts.joinCall;
  const enter = () => (call === null ? actions.start(conversation) : actions.join(conversation, call));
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
