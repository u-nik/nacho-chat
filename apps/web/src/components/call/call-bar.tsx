import { MonitorUp, Phone } from "lucide-react";
import { useEffect } from "react";
import { Button } from "@/components/ui/button";
import { takeWantedCall, useCallStore } from "@/lib/call-session";
import { beganWithScreen, offersCall, runningCall } from "@/lib/calls";
import { callsHere } from "@/lib/calls-here";
import { useMessages } from "@/messages";
import type { Conversation, Space } from "@/types";
import { CallPeople } from "./call-people";
import { useCallActions } from "./use-call-actions";

interface CallBarProps {
  space: Space;
  conversation: Conversation;
}

// "Call in progress" above the history while a call runs that the person is not in, or "Screen sharing" if it began with
// one, with who is there and a way in.
export function CallBar({ space, conversation }: CallBarProps) {
  const texts = useMessages().call;
  const actions = useCallActions(space);
  const inCall = useCallStore((state) => state.place?.callId ?? null);
  const call = runningCall(conversation);
  const wanted = useCallStore((state) => state.wanted !== null && state.wanted === call?.id);
  const { join } = actions;
  // The person chose "Join" on the call's notification; not on a page that offers no calls.
  useEffect(() => {
    if (callsHere && wanted && call !== null && takeWantedCall(call.id)) {
      join(conversation, call);
    }
  }, [wanted, call, join, conversation]);
  if (call === null || inCall === call.id || !offersCall(conversation, callsHere)) {
    return null;
  }
  const screen = beganWithScreen(call);
  const running = screen ? texts.shared.running : texts.running;
  const Icon = screen ? MonitorUp : Phone;
  return (
    <section
      aria-label={running}
      className="flex shrink-0 items-center gap-3 border-b border-border bg-surface px-4 py-2 md:px-6"
      data-testid="call-bar"
      data-call-id={call.id}
    >
      <Icon aria-hidden="true" className="size-4 shrink-0 text-success" />
      <p className="min-w-0 truncate text-label">
        {running} · {texts.people({ count: call.present.length })}
      </p>
      <CallPeople people={call.present} />
      <Button size="sm" className="ms-auto" onClick={() => actions.join(conversation, call)} data-testid="call-join">
        {screen ? texts.watch : texts.join}
      </Button>
    </section>
  );
}
