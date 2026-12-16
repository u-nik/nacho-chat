import { useAppHotkeyList, useHotkey } from "@tanstack/react-hotkeys";
import { useState } from "react";
import { SettingSwitch } from "@/components/form/setting-switch";
import { Area } from "@/components/layout/area";
import { ErrorNote } from "@/components/layout/error-note";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { HOTKEY_GROUPS, HOTKEYS, type HotkeyId } from "@/constants/hotkeys";
import { useMessages } from "@/messages";
import { useHotkeySync } from "./hotkey-sync";
import { ShortcutRow } from "./shortcut-row";

// "Use my shortcuts on all my devices", with what keeps the bindings from being changed right now.
function SyncSwitch() {
  const messages = useMessages();
  const texts = messages.hotkeys.sync;
  const sync = useHotkeySync();
  return (
    <div className="flex flex-col gap-2">
      <ul className="flex flex-col rounded-surface border border-border">
        <SettingSwitch
          label={texts.label}
          hint={texts.hint}
          lock={sync.pending ? texts.saving : null}
          lockCode={sync.pending ? "saving" : null}
          checked={sync.on}
          onCheckedChange={sync.turn}
          testId="shortcuts-sync"
        />
      </ul>
      {sync.error !== null && (
        <div className="flex flex-col items-start gap-2">
          <ErrorNote error={sync.error} testId="shortcuts-sync-error" />
          <Button variant="secondary" size="sm" onClick={sync.retry} data-testid="shortcuts-sync-retry">
            {messages.errorView.retry}
          </Button>
        </div>
      )}
    </div>
  );
}

interface ShortcutListProps {
  recording: HotkeyId | null;
  onRecording: (id: HotkeyId | null) => void;
  onClose: () => void;
}

// Placed inside the dialog because its keyboard shortcuts apply only there: the same shortcut that opened it closes it
// again.
function ShortcutList({ recording, onRecording, onClose }: ShortcutListProps) {
  const texts = useMessages().hotkeys;
  const items = useAppHotkeyList();
  const sync = useHotkeySync();
  // What is being saved or not loaded yet from the account cannot be changed meanwhile.
  const fixed = sync.pending || sync.waiting;
  useHotkey(HOTKEYS["shortcuts.show"], onClose);
  return (
    <div className="flex flex-col gap-4" data-testid="shortcut-list">
      {HOTKEY_GROUPS.map((group) => (
        <section key={group} className="flex flex-col">
          <h3 className="text-caption text-muted">{texts.groups[group]}</h3>
          <ul className="flex flex-col divide-y divide-border">
            {items
              .filter((item) => item.appHotkey.meta?.group === group)
              .map((item) => (
                <ShortcutRow
                  key={item.appHotkey.id}
                  item={item}
                  locked={fixed || (recording !== null && recording !== item.appHotkey.id)}
                  onRecording={(active) => onRecording(active ? item.appHotkey.id : null)}
                />
              ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

interface ShortcutsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

// The shortcuts dialog: all of the application's keyboard shortcuts by group, each with its own binding.
export function ShortcutsDialog({ open, onOpenChange }: ShortcutsDialogProps) {
  const messages = useMessages();
  const texts = messages.hotkeys;
  const [recording, setRecording] = useState<HotkeyId | null>(null);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setRecording(null);
        onOpenChange(next);
      }}
    >
      <DialogContent
        closeLabel={messages.common.close}
        className="max-w-xl"
        // While a row is recording, Escape cancels the recording and does not close the dialog.
        onEscapeKeyDown={(event) => {
          if (recording !== null) {
            event.preventDefault();
          }
        }}
        data-testid="shortcuts-dialog"
      >
        <DialogHeader>
          <DialogTitle>{texts.title}</DialogTitle>
          <DialogDescription>{texts.description}</DialogDescription>
        </DialogHeader>
        <Area fallback={(error) => <ErrorNote error={error} testId="shortcuts-error" />}>
          <div className="flex flex-col gap-4">
            <SyncSwitch />
            <ShortcutList recording={recording} onRecording={setRecording} onClose={() => onOpenChange(false)} />
          </div>
        </Area>
      </DialogContent>
    </Dialog>
  );
}
