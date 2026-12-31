import { MonitorUp } from "lucide-react";
import { Button } from "@/components/ui/button";
import { sharesScreenHere } from "@/lib/calls-here";
import { useMessages } from "@/messages";
import type { Conversation, Space } from "@/types";
import { useCallActions } from "./use-call-actions";
import { useCallOffer } from "./use-call-offer";

interface CallShareButtonProps {
  space: Space;
  conversation: Conversation;
}

// Shares the screen in the conversation's header, beside the phone: without calling anybody, or in the call that runs
// there. The button stays while the browser asks for the screen, and a second click does nothing (bringScreen).
export function CallShareButton({ space, conversation }: CallShareButtonProps) {
  const label = useMessages().call.screenOff;
  const actions = useCallActions(space);
  if (!useCallOffer(conversation) || !sharesScreenHere) {
    return null;
  }
  return (
    <Button
      variant="ghost"
      size="icon"
      className="text-muted hover:text-foreground"
      aria-label={label}
      title={label}
      onClick={() => actions.share(conversation)}
      data-testid="call-share"
    >
      <MonitorUp aria-hidden="true" />
    </Button>
  );
}
