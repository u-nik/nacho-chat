import {
  type RegisteredAppHotkeyListItem,
  useCustomHotkeys,
  useFormatForDisplay,
  useHotkeyRecorder,
} from "@tanstack/react-hotkeys";
import { useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { HOTKEYS, isHotkeyId } from "@/constants/hotkeys";
import { activates, needsModifier } from "@/lib/shortcuts";
import { useMessages } from "@/messages";

// Not a text: the marker that the recording does not reject but ends.
const CANCELLED = "\u0000cancelled";

interface ShortcutRowProps {
  item: RegisteredAppHotkeyListItem;
  // Another row is recording a key combination right now.
  locked: boolean;
  // This row is recording or has just stopped: during that time the keyboard belongs to it, Escape included.
  onRecording: (recording: boolean) => void;
}

// A keyboard shortcut in the shortcuts dialog: its name, its binding and the way to change it. The next key combination
// is recorded; whatever is already taken or would fire while typing (`needsModifier`) is rejected. The default also
// comes back only if it is still free.
export function ShortcutRow({ item, locked, onRecording }: ShortcutRowProps) {
  const texts = useMessages().hotkeys;
  const format = useFormatForDisplay();
  const { findConflicts, setCustomHotkey, resetCustomHotkey } = useCustomHotkeys();
  const [problem, setProblem] = useState<string | null>(null);
  const { id, hotkey } = item.appHotkey;
  const name = texts.names[id];
  const cancelRef = useRef<HTMLButtonElement>(null);
  const stop = () => {
    setProblem(null);
    onRecording(false);
  };
  const taken = (conflict: { id: string }) =>
    isHotkeyId(conflict.id) ? texts.conflict(texts.names[conflict.id]) : texts.rejected;
  const recorder = useHotkeyRecorder({
    validate: (recorded, context) => {
      if (needsModifier(context.event)) {
        // The recording intercepts every key, including the one with which someone operates "Cancel".
        return activates(context.event) && context.event.target === cancelRef.current ? CANCELLED : texts.needsModifier;
      }
      const [conflict] = findConflicts(id, recorded, context);
      return conflict === undefined ? true : taken(conflict);
    },
    onReject: (rejection) => {
      if (rejection.message === CANCELLED) {
        recorder.cancelRecording();
      } else {
        setProblem(rejection.message ?? texts.rejected);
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
  const { isRecording } = recorder;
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
        {hotkey === null ? (
          <span className="text-caption text-muted" data-testid="shortcut-keys">
            {texts.unbound}
          </span>
        ) : (
          <kbd
            className="rounded-control border border-border bg-surface-raised px-2 font-mono text-code"
            data-testid="shortcut-keys"
          >
            {format(hotkey)}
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
            aria-label={texts.changeFor(name)}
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
          aria-label={texts.resetFor(name)}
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
      {problem !== null && (
        <p role="alert" className="text-caption text-danger" data-testid="shortcut-problem">
          {problem}
        </p>
      )}
    </li>
  );
}
