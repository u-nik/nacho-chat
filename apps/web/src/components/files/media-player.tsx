import { LoaderCircle, Maximize, Pause, Play, TriangleAlert, Volume2, VolumeX } from "lucide-react";
import type { ReactNode, Ref } from "react";
import { Button } from "@/components/ui/button";
import { Slider } from "@/components/ui/slider";
import { previewBox } from "@/lib/files";
import { formatClock, seekByKey } from "@/lib/media";
import { cn } from "@/lib/utils";
import { useLocale, useMessages } from "@/messages";
import { useMediaPlayer } from "./use-media-player";

interface MediaPlayerProps {
  name: string;
  src: string;
  kind: "audio" | "video";
  // What whoever uploaded the file said about it; null where nobody did.
  durationMs: number | null;
  width: number | null;
  height: number | null;
  // The file of a message; null for a clip that is not attached yet.
  fileId: string | null;
  // Said about a file that nothing has scanned.
  notice?: string | null;
  // What else can be done with the file, next to its name.
  actions?: ReactNode;
  // For the button that plays.
  toggleRef?: Ref<HTMLButtonElement>;
}

// Audio or video that plays in place (specification 3.11): play, position, length, speed, volume and, for a video, full
// screen. It plays only after a click, and what played elsewhere on the page then stops.
export function MediaPlayer({
  name,
  src,
  kind,
  durationMs,
  width,
  height,
  fileId,
  notice = null,
  actions,
  toggleRef,
}: MediaPlayerProps) {
  const texts = useMessages().player;
  const locale = useLocale();
  const player = useMediaPlayer(src, durationMs, fileId, notice === null);
  const { position, duration, playing } = player;
  const toggleLabel = playing ? texts.pause({ name }) : texts.play({ name });
  const clock = texts.position({
    position: formatClock(Math.min(position, duration)),
    duration: formatClock(duration),
  });
  const speed = new Intl.NumberFormat(locale).format(player.rate);
  // Fixed before the video has loaded, so that the history does not jump; without its size, 16:9.
  const box = width !== null && height !== null ? previewBox(width, height) : previewBox(1280, 720);
  return (
    <fieldset
      aria-label={name}
      className={cn(
        "flex min-w-0 max-w-full flex-col gap-2",
        // As wide as a preview image, plus the frame. A clip on the composer already lies in the one of its panel.
        fileId === null ? "w-90" : "w-94.5 rounded-surface border p-2",
        fileId !== null && (notice === null ? "border-border bg-surface" : "border-warning bg-warning/10"),
      )}
      data-testid="media-player"
      data-kind={kind}
      data-file-id={fileId ?? ""}
      data-playing={playing}
    >
      {kind === "video" ? (
        <div className="relative flex justify-center overflow-hidden rounded-control bg-surface-raised">
          <video
            ref={player.elementRef}
            {...player.elementProps}
            playsInline
            width={box.width}
            height={box.height}
            className="h-auto max-w-full"
            data-testid="media-element"
          />
          {/* The whole picture plays and pauses, as a larger target for the pointer; the button below is the one that
              keyboard and screen reader use. */}
          <button
            type="button"
            tabIndex={-1}
            aria-hidden="true"
            className="absolute inset-0 flex items-center justify-center"
            onMouseDown={(event) => event.preventDefault()}
            onClick={player.toggle}
            data-testid="media-stage"
          >
            {!playing && (
              <span className="flex size-12 items-center justify-center rounded-full border border-border bg-surface shadow-raised">
                <Play aria-hidden="true" className="size-4" />
              </span>
            )}
          </button>
        </div>
      ) : (
        <audio ref={player.elementRef} {...player.elementProps} data-testid="media-element" />
      )}
      <div className="flex items-center gap-2">
        <Button
          ref={toggleRef}
          variant="secondary"
          size="iconLg"
          className="shrink-0"
          aria-label={toggleLabel}
          title={toggleLabel}
          onClick={player.toggle}
          data-testid="media-toggle"
        >
          {player.waiting ? (
            <LoaderCircle aria-hidden="true" />
          ) : playing ? (
            <Pause aria-hidden="true" />
          ) : (
            <Play aria-hidden="true" />
          )}
        </Button>
        <span className="min-w-0 flex-1 truncate text-label" title={name} data-testid="attachment-name">
          {name}
        </span>
        {actions}
      </div>
      {notice !== null && (
        <p className="flex items-center gap-2 text-caption" data-testid="media-notice">
          <TriangleAlert aria-hidden="true" className="size-4 shrink-0 text-warning" />
          {notice}
        </p>
      )}
      <Slider
        aria-label={texts.seek}
        aria-valuetext={clock}
        min={0}
        max={duration}
        step={0.1}
        value={Math.min(position, duration)}
        disabled={duration === 0}
        onChange={(event) => player.seek(event.target.valueAsNumber)}
        onKeyDown={(event) => {
          const target = seekByKey(event.key, position, duration);
          if (target !== null) {
            event.preventDefault();
            player.seek(target);
          }
        }}
        data-testid="media-position"
      />
      <div className="flex items-center gap-1">
        <span className={cn("text-caption tabular-nums", notice === null && "text-muted")} data-testid="media-clock">
          {clock}
        </span>
        <Button
          variant="ghost"
          size="sm"
          className="ms-auto tabular-nums"
          aria-label={texts.speed({ rate: speed })}
          title={texts.speed({ rate: speed })}
          onClick={player.changeRate}
          data-testid="media-speed"
        >
          {texts.speedShort({ rate: speed })}
        </Button>
        <Button
          variant="ghost"
          size="icon"
          aria-label={player.muted ? texts.unmute : texts.mute}
          title={player.muted ? texts.unmute : texts.mute}
          onClick={player.toggleMuted}
          data-testid="media-mute"
        >
          {player.muted ? <VolumeX aria-hidden="true" /> : <Volume2 aria-hidden="true" />}
        </Button>
        {/* A phone or tablet has keys for it, and Safari there takes no volume from a page. */}
        <Slider
          aria-label={texts.volume}
          aria-valuetext={texts.volumeValue({ percent: Math.round((player.muted ? 0 : player.volume) * 100) })}
          min={0}
          max={1}
          step={0.05}
          value={player.muted ? 0 : player.volume}
          onChange={(event) => player.changeVolume(event.target.valueAsNumber)}
          className="w-16 pointer-coarse:hidden"
          data-testid="media-volume"
        />
        {kind === "video" && player.fullscreen !== null && (
          <Button
            variant="ghost"
            size="icon"
            aria-label={texts.fullscreen}
            title={texts.fullscreen}
            onClick={player.fullscreen}
            data-testid="media-fullscreen"
          >
            <Maximize aria-hidden="true" />
          </Button>
        )}
      </div>
      {player.failed && (
        <p role="alert" className="text-caption text-danger" data-testid="media-failed">
          {texts.failed}
        </p>
      )}
    </fieldset>
  );
}
