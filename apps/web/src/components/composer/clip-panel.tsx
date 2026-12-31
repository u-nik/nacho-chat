import { Circle, CircleAlert, LoaderCircle, Mic, RotateCcw, Square, Trash2, Video, X } from "lucide-react";
import { type RefCallback, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { MediaPlayer } from "@/components/files/media-player";
import { Button } from "@/components/ui/button";
import { CLIP_MAX_MS } from "@/constants/clips";
import type { ClipState } from "@/lib/clip-recorder";
import { clipTimeLeft, clipWarning } from "@/lib/clips";
import { inDesktopApp } from "@/lib/desktop";
import { formatClock } from "@/lib/media";
import { textWith } from "@/lib/texts";
import { useMessages } from "@/messages";
import type { ClipControls } from "./use-clip";

// How often the clock of a recording moves.
const CLOCK_MS = 250;

interface ClipPanelProps {
  clip: ClipControls;
  // Something is on its way that the field holds: nothing is attached to it now.
  locked: boolean;
  // What had focus here is gone, and nothing here takes its place.
  onLeft: () => void;
}

// The clip on the composer, from the question for access to the decision: listen, attach, record again or discard
// (specification 3.7).
export function ClipPanel({ clip, locked, onLeft }: ClipPanelProps) {
  const texts = useMessages().clip;
  const { state } = clip;
  const phase = state?.phase ?? null;
  const { panelRef, targetRef } = usePanelFocus(phase, onLeft);
  const elapsed = useElapsed(state);
  const left = clipTimeLeft(elapsed);
  const warning = state?.phase === "recording" ? clipWarning(left) : null;
  // In the desktop app, the system gives the access, not a browser.
  const asking = inDesktopApp() ? texts.askingInApp : texts.asking;
  const failed = inDesktopApp() ? { ...texts.failed, denied: texts.deniedInApp } : texts.failed;
  const { againObstacle } = clip;
  // Like the buttons that record: while no recording can begin, the name says why.
  const again = (name: string) => {
    const label = againObstacle === null ? name : `${name} (${texts.unavailable[againObstacle]})`;
    return { "aria-label": label, title: label, disabled: againObstacle !== null };
  };
  const clock = state?.phase === "review" ? formatClock((state.clip.media?.durationMs ?? 0) / 1000) : "";
  return (
    <>
      {/* Always there, so that a screen reader hears what changes in it: the clock itself would talk without end. */}
      <p role="status" className="sr-only" data-testid="clip-status">
        {phase === "recording" &&
          (warning === null
            ? texts.recording
            : warning >= 60_000
              ? texts.oneMinuteLeft
              : texts.secondsLeft({ seconds: warning / 1000 }))}
        {phase === "finishing" && texts.finishing}
        {phase === "review" && texts.ready({ clock })}
      </p>
      {state !== null && (
        <fieldset
          key={state.phase}
          ref={panelRef}
          aria-label={texts.name[state.kind]}
          className="flex min-w-0 flex-col gap-2 rounded-surface border border-border bg-surface p-2"
          data-testid="clip-panel"
          data-phase={state.phase}
          data-kind={state.kind}
        >
          {state.phase === "asking" && (
            <div className="flex items-center gap-2">
              {state.kind === "audio" ? (
                <Mic aria-hidden="true" className="size-4 shrink-0 text-muted" />
              ) : (
                <Video aria-hidden="true" className="size-4 shrink-0 text-muted" />
              )}
              <p className="min-w-0 flex-1 text-label">{asking[state.kind]}</p>
              <Button ref={targetRef} variant="outline" size="sm" onClick={clip.discard} data-testid="clip-cancel">
                {texts.cancel}
              </Button>
            </div>
          )}
          {state.phase === "recording" && (
            <>
              {state.kind === "video" && <CameraPreview stream={state.stream} label={texts.preview} />}
              <div className="flex flex-wrap items-center gap-2">
                <Circle aria-hidden="true" className="size-4 shrink-0 fill-danger text-danger" />
                <span className="text-label">{texts.recording}</span>
                <span className="text-label tabular-nums" data-testid="clip-elapsed">
                  {formatClock(elapsed / 1000)}
                </span>
                <span className="text-caption text-muted tabular-nums" data-testid="clip-left">
                  {/* A begun second is still left. */}
                  {texts.left({ clock: formatClock(Math.ceil(left / 1000)) })}
                </span>
                <div className="ms-auto flex items-center gap-2">
                  <Button variant="ghost" size="sm" onClick={clip.discard} data-testid="clip-discard">
                    <Trash2 aria-hidden="true" />
                    {texts.discard}
                  </Button>
                  <Button ref={targetRef} size="sm" onClick={clip.stop} data-testid="clip-stop">
                    <Square aria-hidden="true" />
                    {texts.stop}
                  </Button>
                </div>
              </div>
            </>
          )}
          {state.phase === "finishing" && (
            <p ref={targetRef} tabIndex={-1} className="flex items-center gap-2 text-label">
              <LoaderCircle aria-hidden="true" className="size-4 shrink-0 text-muted" />
              {texts.finishing}
            </p>
          )}
          {state.phase === "review" && (
            <>
              {state.clip.ended !== "stopped" && (
                <p className="text-caption" data-testid="clip-ended" data-reason={state.clip.ended}>
                  {textWith(texts.ended[state.clip.ended], { minutes: CLIP_MAX_MS / 60_000 })}
                </p>
              )}
              <MediaPlayer
                name={state.clip.file.name}
                src={state.clip.url}
                kind={state.kind}
                durationMs={state.clip.media?.durationMs ?? null}
                width={state.clip.media?.width ?? null}
                height={state.clip.media?.height ?? null}
                fileId={null}
                // Not "Attach": who holds Enter a little longer on "Stop recording" would press that too.
                toggleRef={targetRef}
              />
              <div className="flex flex-wrap items-center gap-2">
                <Button size="sm" disabled={locked} onClick={clip.attach} data-testid="clip-attach">
                  {texts.attach}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  {...again(texts.again)}
                  onClick={() => clip.start(state.kind)}
                  data-testid="clip-again"
                >
                  <RotateCcw aria-hidden="true" />
                  {texts.again}
                </Button>
                <Button variant="ghost" size="sm" onClick={clip.discard} data-testid="clip-discard">
                  <Trash2 aria-hidden="true" />
                  {texts.discard}
                </Button>
              </div>
            </>
          )}
          {state.phase === "failed" && (
            <div
              className="flex flex-wrap items-center gap-2"
              role="alert"
              data-testid="clip-failed"
              data-reason={state.failure}
            >
              <CircleAlert aria-hidden="true" className="size-4 shrink-0 text-danger" />
              <p className="min-w-0 flex-1 text-label">{failed[state.failure][state.kind]}</p>
              <Button
                ref={targetRef}
                variant="outline"
                size="sm"
                {...again(texts.retry)}
                onClick={() => clip.start(state.kind)}
                data-testid="clip-retry"
              >
                {texts.retry}
              </Button>
              <Button
                variant="ghost"
                size="icon"
                aria-label={texts.dismiss}
                title={texts.dismiss}
                onClick={clip.discard}
                data-testid="clip-dismiss"
              >
                <X aria-hidden="true" />
              </Button>
            </div>
          )}
        </fieldset>
      )}
    </>
  );
}

// What the camera sees, as in a mirror: that is how people know themselves. Its sound stays off, it would howl.
function CameraPreview({ stream, label }: { stream: MediaStream; label: string }) {
  const show = useCallback(
    (element: HTMLVideoElement | null) => {
      if (element !== null) {
        element.srcObject = stream;
        // A browser that saves power may refuse: the recording goes on without the picture.
        element.play().catch(() => {});
      }
    },
    [stream],
  );
  return (
    <video
      ref={show}
      muted
      playsInline
      aria-label={label}
      className="max-h-48 w-fit max-w-full -scale-x-100 rounded-control bg-surface-raised"
      data-testid="clip-preview"
    />
  );
}

// How long the recording has been running, in milliseconds.
function useElapsed(state: ClipState | null): number {
  const startedAt = state?.phase === "recording" ? state.startedAt : null;
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    if (startedAt === null) {
      return;
    }
    const tick = () => setElapsed(performance.now() - startedAt);
    tick();
    const timer = window.setInterval(tick, CLOCK_MS);
    return () => window.clearInterval(timer);
  }, [startedAt]);
  return startedAt === null ? 0 : elapsed;
}

interface PanelFocus {
  // For the panel of a phase, which goes with it.
  panelRef: RefCallback<HTMLElement>;
  // What takes focus in this phase.
  targetRef: RefCallback<HTMLElement>;
}

// Every phase has other buttons. Whoever has just used one goes on with the next one there, instead of at the start of
// the page; who writes meanwhile keeps the field.
function usePanelFocus(phase: string | null, onLeft: () => void): PanelFocus {
  const target = useRef<HTMLElement | null>(null);
  // Focus was in the panel that is gone, or on the button that opened this one.
  const had = useRef(false);
  const shown = useRef(phase);
  const left = useRef(onLeft);
  useLayoutEffect(() => {
    left.current = onLeft;
  });
  useLayoutEffect(() => {
    if (shown.current === phase) {
      return;
    }
    const opened = shown.current === null;
    shown.current = phase;
    if (!opened && !had.current) {
      return;
    }
    had.current = false;
    if (phase === null) {
      left.current();
    } else {
      target.current?.focus({ preventScroll: true });
    }
  }, [phase]);
  return {
    // React lets go of the ref before it takes the panel out of the page: only then can it still be asked.
    panelRef: useCallback((panel: HTMLElement | null) => {
      if (panel === null) {
        return;
      }
      return () => {
        had.current = panel.contains(document.activeElement);
      };
    }, []),
    targetRef: useCallback((element: HTMLElement | null) => {
      target.current = element;
    }, []),
  };
}
