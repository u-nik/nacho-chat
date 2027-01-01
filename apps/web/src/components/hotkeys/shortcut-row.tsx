import {
  DEFAULT_SEQUENCE_TIMEOUT,
  detectPlatform,
  type RegisteredAppHotkeyListItem,
  useCustomHotkeys,
  useHotkeyRecorder,
} from "@tanstack/react-hotkeys";
import { useEffect, useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { HOTKEYS, isHotkeyId } from "@/constants/hotkeys";
import { onlyOutsideText } from "@/lib/hotkeys";
import { activates, recordingProblem } from "@/lib/shortcuts";
import { textAt } from "@/lib/texts";
import { useMessages } from "@/messages";
import { useHotkeyFormat } from "./use-hotkey-label";

interface ShortcutRowProps {
  item: RegisteredAppHotkeyListItem;
  // Another row is recording a key combination right now, or the bindings cannot be changed at the moment.
  locked: boolean;
  // The list has the shortcut for a formula.
  formulas: boolean;
  // This row is recording or has just stopped: during that time the keyboard belongs to it, Escape included.
  onRecording: (recording: boolean) => void;
}

// A keyboard shortcut in the shortcuts dialog: its name, its binding and the way to change it. The next key combination
// is recorded, or two one after the other ("G then T"), the second within the time in which a sequence also fires;
// whatever is already taken, would fire while typing or operates the page (`recordingProblem`) is rejected. The default
// also comes back only if it is still free.
export function ShortcutRow({ item, locked, formulas, onRecording }: ShortcutRowProps) {
  const texts = useMessages().hotkeys;
  const format = useHotkeyFormat();
  const { findConflicts, setCustomHotkey, resetCustomHotkey } = useCustomHotkeys();
  const [problem, setProblem] = useState<string | null>(null);
  const { id, hotkey } = item.appHotkey;
  const name = textAt(texts.names, id);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const stop = () => {
    setProblem(null);
    onRecording(false);
  };
  const taken = (conflict: { id: string }) => {
    if (!isHotkeyId(conflict.id)) {
      return texts.rejected;
    }
    const other = textAt(texts.names, conflict.id);
    // The bindings are the same in every Space: one that this list leaves out keeps its keys.
    return conflict.id === "format.formula" && !formulas
      ? texts.conflictElsewhere({ name: other })
      : texts.conflict({ name: other });
  };
  const recorder = useHotkeyRecorder({
    maxSteps: 2,
    idleTimeoutMs: DEFAULT_SEQUENCE_TIMEOUT,
    // Enter is a step like any other key.
    commitKeys: "none",
    validate: (recorded, context) => {
      const unusable = recordingProblem(context.kind === "chord" ? [context.event] : context.events);
      if (unusable !== null) {
        return texts[unusable];
      }
      // Also whatever begins with this binding or with which it begins: one of the two would never fire.
      const [conflict] = findConflicts(id, recorded, context);
      return conflict === undefined ? true : taken(conflict);
    },
    onReject: (rejection) => {
      setProblem(rejection.message ?? texts.rejected);
      if (rejection.reason === "validation") {
        // A rejected recording keeps its steps: the next key would become a third one.
        recorder.stopRecording();
        recorder.startRecording();
      }
    },
    onRecord: (recorded, context) => {
      setCustomHotkey(id, recorded, context);
      stop();
    },
    onClear: () => {
      setCustomHotkey(id, null);
      recorder.cancelRecording();
      stop();
    },
    onCancel: stop,
  });
  const { isRecording, steps } = recorder;
  useEffect(() => {
    if (!isRecording) {
      return;
    }
    // The recording intercepts every key, including the one with which someone operates "Cancel": that one is left to
    // the button. Listening on the window comes before the recording, which listens on the document.
    const leaveToCancel = (event: KeyboardEvent) => {
      if (activates(event) && event.target === cancelRef.current) {
        event.stopPropagation();
      }
    };
    window.addEventListener("keydown", leaveToCancel, true);
    return () => window.removeEventListener("keydown", leaveToCancel, true);
  }, [isRecording]);
  const shown = isRecording && steps.length > 0 ? steps : hotkey;
  return (
    <li
      className="flex flex-col gap-2 py-3"
      data-testid="shortcut"
      data-id={id}
      data-custom={item.isCustom}
      data-recording={isRecording}
      data-bound={hotkey !== null}
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-40 flex-1 text-label">{name}</span>
        {item.isCustom && <Badge variant="muted">{texts.custom}</Badge>}
        {shown === null ? (
          <span className="text-caption text-muted" data-testid="shortcut-keys">
            {texts.unbound}
          </span>
        ) : (
          <kbd
            className="rounded-control border border-border bg-surface-raised px-2 font-mono text-code"
            data-testid="shortcut-keys"
          >
            {format(shown)}
          </kbd>
        )}
        {isRecording ? (
          <Button
            ref={cancelRef}
            variant="secondary"
            size="sm"
            onClick={() => {
              recorder.cancelRecording();
              stop();
            }}
            data-testid="shortcut-cancel"
          >
            {texts.cancel}
          </Button>
        ) : (
          <Button
            variant="secondary"
            size="sm"
            aria-label={texts.changeFor({ name })}
            disabled={locked}
            onClick={() => {
              setProblem(null);
              onRecording(true);
              recorder.startRecording();
            }}
            data-testid="shortcut-change"
          >
            {texts.change}
          </Button>
        )}
        <Button
          variant="ghost"
          size="sm"
          aria-label={texts.resetFor({ name })}
          disabled={!item.isCustom || isRecording || locked}
          onClick={() => {
            // The default may belong to another shortcut by now: two with the same binding would both fire.
            const preset = HOTKEYS[id].hotkey;
            const [conflict] = preset === null ? [] : findConflicts(id, preset);
            setProblem(conflict === undefined ? null : taken(conflict));
            if (conflict === undefined) {
              resetCustomHotkey(id);
            }
          }}
          data-testid="shortcut-reset"
        >
          {texts.reset}
        </Button>
      </div>
      {isRecording && (
        <p role="status" className="text-caption text-muted" data-testid="shortcut-recording">
          {texts.recording}
        </p>
      )}
      {!isRecording && onlyOutsideText(hotkey, detectPlatform()) && (
        <p className="text-caption text-muted" data-testid="shortcut-outside-text">
          {texts.outsideText}
        </p>
      )}
      {problem !== null && (
        <p role="alert" className="text-caption text-danger" data-testid="shortcut-problem">
          {problem}
        </p>
      )}
    </li>
  );
}
