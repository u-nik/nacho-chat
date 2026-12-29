import { FormDialog } from "@/components/form/form-dialog";
import { useMessages } from "@/messages";
import type { CustomCommand, Space } from "@/types";
import { CommandForm } from "./command-form";

interface CommandDialogProps {
  space: Space;
  // The command to change; null creates a new one.
  command: CustomCommand | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  // Where focus goes on closing if the button that opened the dialog is gone: someone else can remove the command, or
  // the right to manage bots can be lost while the dialog is open.
  fallbackFocus: () => HTMLElement | null;
}

export function CommandDialog({ space, command, open, onOpenChange, fallbackFocus }: CommandDialogProps) {
  const texts = useMessages().integrations.commands;
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title={command === null ? texts.create.title : texts.edit.title({ name: command.name })}
      description={command === null ? texts.create.description : texts.edit.description}
      size="xl"
      testId={command === null ? "create-command-dialog" : "edit-command-dialog"}
      fallbackFocus={fallbackFocus}
    >
      <CommandForm space={space} command={command} />
    </FormDialog>
  );
}
