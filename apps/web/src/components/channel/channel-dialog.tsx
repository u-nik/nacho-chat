import { FormDialog } from "@/components/form/form-dialog";
import type { ChannelTab } from "@/lib/channel-dialog";
import { useMessages } from "@/messages";
import type { Conversation, Space } from "@/types";
import { ChannelTabs } from "./channel-tabs";

interface ChannelDialogProps {
  space: Space;
  conversation: Conversation;
  // The tab it opens at; null: closed.
  openAt: ChannelTab | null;
  onOpenChange: (open: boolean) => void;
}

// Everything about a channel in one place, each part on a tab (3.5).
export function ChannelDialog({ space, conversation, openAt, onOpenChange }: ChannelDialogProps) {
  const texts = useMessages().channel.settings;
  return (
    <FormDialog
      open={openAt !== null}
      onOpenChange={onOpenChange}
      title={texts.title({ name: conversation.name })}
      description={null}
      size="xl"
      tall
      testId="channel-dialog"
    >
      <ChannelTabs space={space} conversation={conversation} initial={openAt ?? "info"} />
    </FormDialog>
  );
}
