import { FormDialog } from "@/components/form/form-dialog";
import { useMessages } from "@/messages";
import type { Bot, Space } from "@/types";
import { BotForm } from "./bot-form";
import { BotPicture } from "./bot-picture";

interface BotDialogProps {
  space: Space;
  // The bot to change; null creates a new one.
  bot: Bot | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  // Where focus goes on closing if the button that opened the dialog is gone: the right to manage bots can be lost
  // while the dialog is open (membersMayManageBots).
  fallbackFocus: () => HTMLElement | null;
}

export function BotDialog({ space, bot, open, onOpenChange, fallbackFocus }: BotDialogProps) {
  const texts = useMessages().integrations;
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title={bot === null ? texts.create.title : texts.edit.title({ name: bot.name })}
      description={bot === null ? texts.create.description : texts.edit.description}
      size="xl"
      testId={bot === null ? "create-bot-dialog" : "edit-bot-dialog"}
      fallbackFocus={fallbackFocus}
    >
      <div className="flex flex-col gap-6">
        {bot !== null && <BotPicture space={space} bot={bot} />}
        <BotForm space={space} bot={bot} />
      </div>
    </FormDialog>
  );
}
