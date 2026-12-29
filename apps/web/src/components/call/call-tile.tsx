import { MicOff } from "lucide-react";
import { Avatar } from "@/components/account/avatar";
import type { CallPerson } from "@/lib/call-session";
import { cn } from "@/lib/utils";
import { useMessages } from "@/messages";
import { CallVideo } from "./call-video";

interface CallTileProps {
  person: CallPerson;
  // The address of their picture, where the conversation knows them.
  avatarUrl: string | null;
  className?: string;
}

// One person in the call: their camera or their picture, with their name; a ring while they speak.
export function CallTile({ person, avatarUrl, className }: CallTileProps) {
  const texts = useMessages().call;
  const name = person.local ? texts.you({ name: person.name }) : person.name;
  return (
    <figure
      className={cn(
        "relative flex aspect-video min-h-0 min-w-0 items-center justify-center overflow-hidden rounded-surface bg-sunken ring-2 ring-transparent transition-shadow duration-(--dur-1) data-[speaking=true]:ring-accent",
        className,
      )}
      data-testid="call-tile"
      data-member-id={person.id}
      data-speaking={person.speaking}
      data-camera={person.camera !== null}
      data-microphone={person.microphone}
    >
      {person.camera !== null ? (
        <CallVideo track={person.camera} fit="cover" mirrored={person.local} />
      ) : (
        <Avatar id={person.id} name={person.name} src={avatarUrl} size="lg" />
      )}
      <figcaption className="absolute bottom-2 left-2 flex max-w-[calc(100%-1rem)] items-center gap-1 rounded-control bg-surface-glass px-2 py-0.5 text-caption">
        {!person.microphone && <MicOff aria-label={texts.muted} className="size-3 shrink-0 text-danger" />}
        <span className="truncate">{name}</span>
      </figcaption>
    </figure>
  );
}
