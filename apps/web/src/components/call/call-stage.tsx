import { Volume2 } from "lucide-react";
import { useMemo } from "react";
import { Button } from "@/components/ui/button";
import { allowAudio, type CallPerson, useCallStore } from "@/lib/call-session";
import { gridColumns, sharerOf } from "@/lib/calls";
import { useMessages } from "@/messages";
import type { Conversation } from "@/types";
import { CallControls } from "./call-controls";
import { CallTile } from "./call-tile";
import { CallVideo } from "./call-video";

interface CallStageProps {
  conversation: Conversation;
  // The conversation's name, for the region's label.
  name: string;
}

// The call above the history of its conversation: everybody's camera or picture in a grid; while somebody shows their
// screen, the screen large and the people in a strip beside it.
export function CallStage({ conversation, name }: CallStageProps) {
  const texts = useMessages().call;
  const status = useCallStore((state) => state.status);
  const people = useCallStore((state) => state.people);
  const audioBlocked = useCallStore((state) => state.audioBlocked);
  const sharer = sharerOf(people);
  // The pictures come from the server's list of who is in the call; the media server knows only names.
  const pictures = useMemo(
    () => new Map((conversation.call?.present ?? []).map((member) => [member.id, member.avatarUrl ?? null])),
    [conversation.call],
  );
  const tile = (person: CallPerson) => (
    <CallTile key={person.id} person={person} avatarUrl={pictures.get(person.id) ?? null} />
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
      {sharer !== null && sharer.screen !== null ? (
        <div className="flex min-h-0 flex-1 gap-3">
          <figure
            className="relative min-h-0 min-w-0 flex-1 overflow-hidden rounded-surface bg-sunken"
            data-testid="call-screen-share"
            data-member-id={sharer.id}
          >
            <CallVideo track={sharer.screen} fit="contain" />
            <figcaption className="absolute bottom-2 left-2 rounded-control bg-surface-glass px-2 py-0.5 text-caption">
              {texts.sharing({ name: sharer.local ? texts.you({ name: sharer.name }) : sharer.name })}
            </figcaption>
          </figure>
          <div className="flex w-40 shrink-0 flex-col gap-2 overflow-y-auto">
            {people.map((person) => tile(person))}
          </div>
        </div>
      ) : (
        <div
          className="grid min-h-0 flex-1 place-content-center gap-2 overflow-y-auto"
          style={{ gridTemplateColumns: `repeat(${gridColumns(people.length)}, minmax(0, 18rem))` }}
          data-testid="call-grid"
        >
          {people.map((person) => tile(person))}
        </div>
      )}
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
