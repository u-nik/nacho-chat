import {
  type RegisteredAppHotkeyListItem,
  useCustomHotkeys,
  useFormatForDisplay,
  useHotkeyRecorder,
} from "@tanstack/react-hotkeys";
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { isHotkeyId } from "@/constants/hotkeys";
import { useMessages } from "@/messages";

interface ShortcutRowProps {
  item: RegisteredAppHotkeyListItem;
  // Eine andere Zeile nimmt gerade eine Tastenkombination auf.
  locked: boolean;
  // Diese Zeile nimmt auf oder hat damit aufgehört: Solange gehört die Tastatur ihr, auch Escape.
  onRecording: (recording: boolean) => void;
}

// Ein Tastenkürzel im Kürzel-Dialog: sein Name, seine Belegung und der Weg, sie zu ändern. Aufgenommen wird die nächste Tastenkombination; was schon vergeben ist, wird abgelehnt.
export function ShortcutRow({ item, locked, onRecording }: ShortcutRowProps) {
  const texts = useMessages().hotkeys;
  const format = useFormatForDisplay();
  const { findConflicts, setCustomHotkey, resetCustomHotkey } = useCustomHotkeys();
  const [problem, setProblem] = useState<string | null>(null);
  const { id, hotkey } = item.appHotkey;
  const name = texts.names[id];
  const stop = () => onRecording(false);
  const recorder = useHotkeyRecorder({
    validate: (recorded, context) => {
      const [conflict] = findConflicts(id, recorded, context);
      if (conflict === undefined) {
        return true;
      }
      return isHotkeyId(conflict.id) ? texts.conflict(texts.names[conflict.id]) : texts.rejected;
    },
    onReject: (rejection) => setProblem(rejection.message ?? texts.rejected),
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
          onClick={() => resetCustomHotkey(id)}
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
      {isRecording && problem !== null && (
        <p role="alert" className="text-caption text-danger" data-testid="shortcut-problem">
          {problem}
        </p>
      )}
    </li>
  );
}
