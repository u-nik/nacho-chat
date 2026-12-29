import { FormDialog } from "@/components/form/form-dialog";
import { useMessages } from "@/messages";
import type { Bot, Space } from "@/types";
import { TokenForm } from "./token-form";

interface TokenDialogProps {
  space: Space;
  bot: Bot;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  // Where focus goes on closing if the button that opened the dialog is gone: the bot can be removed meanwhile.
  fallbackFocus: () => HTMLElement | null;
}

export function TokenDialog({ space, bot, open, onOpenChange, fallbackFocus }: TokenDialogProps) {
  const texts = useMessages().integrations.token;
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title={texts.title({ bot: bot.name })}
      description={texts.description}
      size="xl"
      testId="token-dialog"
      fallbackFocus={fallbackFocus}
    >
      <TokenForm space={space} bot={bot} />
    </FormDialog>
  );
}
