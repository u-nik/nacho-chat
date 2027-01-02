import { Volume2 } from "lucide-react";
import { useMemo } from "react";
import { Button } from "@/components/ui/button";
import { allowAudio, useCallStore } from "@/lib/call-session";
import { shownScreens } from "@/lib/calls";
import { useMessages } from "@/messages";
import type { Conversation } from "@/types";
import { CallControls } from "./call-controls";
import { CallScreens } from "./call-screens";
import { CallTile } from "./call-tile";

interface CallStageProps {
  conversation: Conversation;
  // The conversation's name, for the region's label.
  name: string;
}

// The call above the history of its conversation: everybody's camera or picture, the screens that people show, and the
// buttons.
export function CallStage({ conversation, name }: CallStageProps) {
  const texts = useMessages().call;
  const status = useCallStore((state) => state.status);
  const people = useCallStore((state) => state.people);
  const audioBlocked = useCallStore((state) => state.audioBlocked);
  const order = useCallStore((state) => state.screens);
  // The pictures come from the server's list of who is in the call; the media server knows only names.
  const pictures = useMemo(
    () => new Map((conversation.call?.present ?? []).map((member) => [member.id, member.avatarUrl ?? null])),
    [conversation.call],
  );
  return (
    <section
      aria-label={texts.region({ name })}
      className="flex max-h-[55%] min-h-56 shrink-0 flex-col gap-3 border-b border-border bg-surface p-3"
      data-testid="call-stage"
      data-status={status}
    >
      {status !== "live" && (
        <p className="text-caption text-muted" role="status" data-testid="call-status">
          {status === "reconnecting" ? texts.reconnecting : texts.joining}
        </p>
      )}
      <CallScreens screens={shownScreens(people, order)} tiles={people.length}>
        {people.map((person) => (
          <CallTile key={person.id} person={person} avatarUrl={pictures.get(person.id) ?? null} />
        ))}
      </CallScreens>
      <div className="flex flex-wrap items-center justify-center gap-3">
        <CallControls />
        {audioBlocked && (
          <Button variant="primary" onClick={() => void allowAudio()} data-testid="call-allow-audio">
            <Volume2 aria-hidden="true" />
            {texts.audio}
          </Button>
        )}
      </div>
    </section>
  );
}
