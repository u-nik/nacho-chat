import { useAppHotkeyList, useHotkey } from "@tanstack/react-hotkeys";
import { useState } from "react";
import { SettingSwitch } from "@/components/form/setting-switch";
import { Area } from "@/components/layout/area";
import { ErrorNote } from "@/components/layout/error-note";
import { FocusKeeper } from "@/components/layout/focus-keeper";
import { useActiveSpace } from "@/components/space/use-active-space";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { HOTKEY_GROUPS, HOTKEYS, type HotkeyId } from "@/constants/hotkeys";
import { hasFormulas } from "@/lib/spaces";
import { useMessages } from "@/messages";
import { useHotkeySync } from "./hotkey-sync";
import { ShortcutRow } from "./shortcut-row";
import { useHotkeyFormat } from "./use-hotkey-label";

// "Use my shortcuts on all my devices", with what keeps the bindings from being changed right now. While a row is
// recording, the switch stays as it is: the recording would catch the keys of the confirmation, and a binding it records
// would come too late for the start. "Try again" disappears once it is pressed or the account has answered: focus then
// goes to the switch, or stays in the area while the switch is locked.
function SyncSwitch({ recording }: { recording: boolean }) {
  const messages = useMessages();
  const texts = messages.hotkeys.sync;
  const sync = useHotkeySync();
  // Why turning it on failed, as long as the dialog is open.
  const [failure, setFailure] = useState<unknown>(null);
  const turn = (on: boolean) => {
    setFailure(null);
    sync.turn(on).catch(setFailure);
  };
  const lock = sync.pending ? "saving" : recording ? "recording" : null;
  const error = failure ?? sync.loadError;
  return (
    <FocusKeeper className="gap-2" testId="shortcuts-sync-region">
      <ul className="flex flex-col rounded-surface border border-border">
        <SettingSwitch
          label={texts.label}
          hint={texts.hint}
          lock={lock === null ? null : texts[lock]}
          lockCode={lock}
          checked={sync.on}
          onCheckedChange={turn}
          testId="shortcuts-sync"
        />
      </ul>
      {error !== null && (
        <div className="flex flex-col items-start gap-2">
          <ErrorNote error={error} testId="shortcuts-sync-error" />
          <Button
            variant="secondary"
            size="sm"
            disabled={lock !== null}
            onClick={() => (failure === null ? sync.reload() : turn(true))}
            data-testid="shortcuts-sync-retry"
          >
            {messages.errorView.retry}
          </Button>
        </div>
      )}
    </FocusKeeper>
  );
}

interface ShortcutListProps {
  recording: HotkeyId | null;
  onRecording: (id: HotkeyId | null) => void;
  onClose: () => void;
}

// Arrow up in the empty composer (specification 3.7): a key of the field, not of the list, so it cannot be reassigned.
function EditLastRow() {
  const texts = useMessages().hotkeys.editLast;
  const format = useHotkeyFormat();
  return (
    <li className="flex flex-col gap-1 py-3" data-testid="shortcut-fixed">
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-40 flex-1 text-label">{texts.name}</span>
        <kbd className="rounded-control border border-border bg-surface-raised px-2 font-mono text-code">
          {format("ArrowUp")}
        </kbd>
      </div>
      <p className="text-caption text-muted">{texts.hint}</p>
    </li>
  );
}

// Placed inside the dialog because its keyboard shortcuts apply only there: the same shortcut that opened it closes it
// again.
function ShortcutList({ recording, onRecording, onClose }: ShortcutListProps) {
  const texts = useMessages().hotkeys;
  const space = useActiveSpace();
  // Where the Space has no formulas, neither the button nor its shortcut is there (specification 3.7).
  const formulas = space === null || hasFormulas(space);
  const items = useAppHotkeyList().filter(({ appHotkey }) => appHotkey.id !== "format.formula" || formulas);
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
                  formulas={formulas}
                  onRecording={(active) => onRecording(active ? item.appHotkey.id : null)}
                />
              ))}
            {group === "writing" && <EditLastRow />}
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
        size="xl"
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
        </DialogHeader>
        <DialogBody>
          <DialogDescription>{texts.description}</DialogDescription>
          <Area fallback={(error) => <ErrorNote error={error} testId="shortcuts-error" />}>
            <div className="flex flex-col gap-4">
              <SyncSwitch recording={recording !== null} />
              <ShortcutList recording={recording} onRecording={setRecording} onClose={() => onOpenChange(false)} />
            </div>
          </Area>
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
