import { Maximize, MonitorUp, Volume2, VolumeX } from "lucide-react";
import { useRef } from "react";
import { Button } from "@/components/ui/button";
import { type CallPerson, toggleScreenSound } from "@/lib/call-session";
import { enterFullscreen, showsFullscreen } from "@/lib/fullscreen";
import { cn } from "@/lib/utils";
import { useMessages } from "@/messages";
import { CallVideo } from "./call-video";

interface CallScreenProps {
  person: CallPerson;
  large: boolean;
  // What a click on the screen does; null where it changes nothing.
  click: { action: "enlarge" | "shrink"; run: () => void } | null;
  className?: string;
}

// A screen that somebody shows, with their name: a click makes it large or small again, its buttons show it in full
// screen and mute its sound for the person alone.
export function CallScreen({ person, large, click, className }: CallScreenProps) {
  const texts = useMessages().call;
  const video = useRef<HTMLVideoElement>(null);
  if (person.screen === null) {
    return null;
  }
  const name = person.local ? texts.you({ name: person.name }) : person.name;
  const muted = person.screenSound === "muted";
  const soundLabel = muted ? texts.screenSoundMuted({ name }) : texts.screenSoundOn({ name });
  const fullscreenLabel = texts.fullscreen({ name });
  const clickLabel = click === null ? "" : texts[click.action]({ name });
  return (
    <figure
      className={cn(
        "relative min-h-0 min-w-0 overflow-hidden rounded-surface border border-border bg-sunken",
        className,
      )}
      data-testid="call-screen-share"
      data-member-id={person.id}
      data-size={large ? "large" : "small"}
    >
      <CallVideo ref={video} track={person.screen} fit="contain" />
      {click !== null && (
        // Inside the figure, which cuts off what goes beyond it: the ring too.
        <button
          type="button"
          className="absolute inset-0 rounded-surface -outline-offset-2"
          aria-label={clickLabel}
          title={clickLabel}
          onClick={click.run}
          data-testid="call-screen-size"
          data-action={click.action}
        />
      )}
      {/* On a small screen at its edge, one above the other: its middle belongs to the click on the screen. */}
      <div
        className={cn(
          "pointer-events-none absolute flex *:pointer-events-auto",
          large ? "end-2 top-2 gap-1" : "inset-y-1 end-1 flex-col justify-between",
        )}
      >
        {person.screenSound !== null && (
          <Button
            variant="secondary"
            size="icon"
            aria-label={soundLabel}
            title={soundLabel}
            onClick={() => toggleScreenSound(person.id)}
            data-testid="call-screen-sound"
            data-on={!muted}
          >
            {muted ? <VolumeX aria-hidden="true" className="text-danger" /> : <Volume2 aria-hidden="true" />}
          </Button>
        )}
        {showsFullscreen && (
          <Button
            variant="secondary"
            size="icon"
            aria-label={fullscreenLabel}
            title={fullscreenLabel}
            onClick={() => {
              if (video.current !== null) {
                enterFullscreen(video.current);
              }
            }}
            data-testid="call-screen-fullscreen"
          >
            <Maximize aria-hidden="true" />
          </Button>
        )}
      </div>
      <figcaption
        className={cn(
          "pointer-events-none absolute bottom-2 left-2 flex items-center gap-1 rounded-control bg-surface px-2 py-0.5 text-caption",
          large || person.local ? "max-w-[calc(100%-1rem)]" : "max-w-[calc(100%-3.5rem)]",
        )}
      >
        {person.local ? (
          <span className="line-clamp-2">{texts.sharingSelf}</span>
        ) : (
          <>
            {!large && <MonitorUp aria-hidden="true" className="size-3 shrink-0" />}
            <span className="truncate">{large ? texts.sharing({ name }) : name}</span>
          </>
        )}
      </figcaption>
    </figure>
  );
}
