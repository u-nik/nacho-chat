import { MonitorOff, MonitorUp, Phone, PhoneOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useCallStore } from "@/lib/call-session";
import { beganWithScreen, callMinutes, offersCall } from "@/lib/calls";
import { callsHere } from "@/lib/calls-here";
import { useMessages } from "@/messages";
import type { Conversation, Message, Space } from "@/types";
import { CallPeople } from "./call-people";
import { useCallActions } from "./use-call-actions";

interface CallEntryProps {
  message: Message;
  space: Space;
  conversation: Conversation;
}

// The entry of a call in the history: while it runs, who is in it and a way in; afterwards how long it took and how
// many people took part ("Call, 12 minutes, 4 people", "Screen shared, …" if it began with one). Who is in it comes
// from the conversation, which call.changed reloads; the message changes only when the call ends.
export function CallEntry({ message, space, conversation }: CallEntryProps) {
  const texts = useMessages().call;
  const actions = useCallActions(space);
  const inCall = useCallStore((state) => state.place?.callId ?? null);
  const call = message.call ?? null;
  const screen = beganWithScreen(call);
  if (call === null || call.endedAt !== null) {
    const Ended = screen ? MonitorOff : PhoneOff;
    const summary = screen ? texts.shared.summary : texts.summary;
    return (
      <p className="flex min-h-6 items-center gap-2 text-muted" data-testid="call-entry" data-running="false">
        <Ended aria-hidden="true" className="size-4 shrink-0" />
        {call === null ? texts.started : summary({ minutes: callMinutes(call, Date.now()), people: call.people })}
      </p>
    );
  }
  const Running = screen ? MonitorUp : Phone;
  return (
    <div
      className="flex min-h-6 flex-wrap items-center gap-2"
      data-own-taps
      data-testid="call-entry"
      data-running="true"
    >
      <Running aria-hidden="true" className="size-4 shrink-0 text-success" />
      <span>{screen ? texts.shared.started : texts.started}</span>
      <CallPeople people={conversation.call?.id === call.id ? conversation.call.present : call.present} />
      {inCall !== call.id && offersCall(conversation, callsHere) && (
        <Button
          size="sm"
          variant="outline"
          onClick={() => actions.join(conversation, call)}
          data-testid="call-entry-join"
        >
          {screen ? texts.watch : texts.join}
        </Button>
      )}
    </div>
  );
}
