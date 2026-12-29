import { FormDialog } from "@/components/form/form-dialog";
import { useMessages } from "@/messages";
import type { Bot, EventSubscription, Space } from "@/types";
import { SubscriptionForm } from "./subscription-form";

interface SubscriptionDialogProps {
  space: Space;
  bot: Bot;
  // The subscription to change; null creates a new one.
  subscription: EventSubscription | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  // Where focus goes on closing if the button that opened the dialog is gone: someone else can remove the
  // subscription or the bot, or the right to manage bots can be lost while the dialog is open.
  fallbackFocus: () => HTMLElement | null;
}

export function SubscriptionDialog({
  space,
  bot,
  subscription,
  open,
  onOpenChange,
  fallbackFocus,
}: SubscriptionDialogProps) {
  const texts = useMessages().integrations.subscriptions;
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title={subscription === null ? texts.create.title({ bot: bot.name }) : texts.edit.title({ bot: bot.name })}
      description={subscription === null ? texts.create.description : texts.edit.description}
      size="xl"
      testId={subscription === null ? "create-subscription-dialog" : "edit-subscription-dialog"}
      fallbackFocus={fallbackFocus}
    >
      <SubscriptionForm space={space} bot={bot} subscription={subscription} />
    </FormDialog>
  );
}
