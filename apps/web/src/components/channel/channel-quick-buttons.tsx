import { CallButton } from "@/components/call/call-button";
import { FavoriteButton } from "@/components/conversation/favorite-button";
import { useCloseFormDialog, useMayLeaveFormDialog } from "@/components/form/form-dialog-context";
import { FocusKeeper } from "@/components/layout/focus-keeper";
import { NotificationLevelMenu } from "@/components/notifications/notification-level-menu";
import type { Conversation, Space } from "@/types";

interface ChannelQuickButtonsProps {
  space: Space;
  conversation: Conversation;
}

// Below the title of a channel's dialog, for who is in the channel: what the header offers as icons, with text, the star
// first as there. The view of a call stands above the history, so the dialog closes for it.
export function ChannelQuickButtons({ space, conversation }: ChannelQuickButtonsProps) {
  const mayLeave = useMayLeaveFormDialog();
  const close = useCloseFormDialog();
  return (
    <FocusKeeper className="flex-row flex-wrap items-center gap-2 empty:hidden" testId="channel-quick-buttons">
      <FavoriteButton space={space} conversation={conversation} labelled />
      <NotificationLevelMenu space={space} conversation={conversation} labelled />
      <CallButton
        space={space}
        conversation={conversation}
        leave={async () => {
          const leaves = await mayLeave();
          if (leaves) {
            close();
          }
          return leaves;
        }}
      />
    </FocusKeeper>
  );
}
