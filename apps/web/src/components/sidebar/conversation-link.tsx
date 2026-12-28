import { Link, useParams } from "@tanstack/react-router";
import { ConversationIcon } from "@/components/conversation/conversation-icon";
import { useWaitingDrafts } from "@/components/drafts/use-draft-sync";
import { CustomStatusDetails } from "@/components/members/custom-status-details";
import { useCustomStatus } from "@/components/members/use-custom-status";
import { Tooltip, TooltipTrigger } from "@/components/ui/tooltip";
import { directPeer, inactiveParticipants, isMuted, reportedUnread } from "@/lib/conversations";
import { cn } from "@/lib/utils";
import { useMessages } from "@/messages";
import type { Conversation, Space } from "@/types";
import { ConversationAvatar } from "./conversation-avatar";
import { ConversationMarks } from "./conversation-marks";
import { ConversationTitle } from "./conversation-title";
import { SidebarCounters } from "./sidebar-counters";
import { SIDEBAR_LINK, SIDEBAR_UNREAD } from "./sidebar-link";
import { endChannelDrag, startChannelDrag } from "./use-channel-drop";

interface ConversationLinkProps {
  space: Space;
  conversation: Conversation;
  name: string;
  // A channel can be dragged into a channel group or back out of one.
  draggable?: boolean;
}

// A conversation in the sidebar. Unread messages show in the name, semibold and in the color, and additionally in the
// counter, mentions in a separate counter after it; archived channels, direct messages without an active counterpart or
// with one whose notifications are paused, muted conversations and those with a draft carry an icon at the right edge,
// before the counters. A muted one does not signal unread messages, but it does signal mentions. The status the
// counterpart of a direct message gave themselves stands right behind the name; what it says is the tooltip of the
// entry, by pointer and by keyboard.
export function ConversationLink({ space, conversation, name, draggable = false }: ConversationLinkProps) {
  const messages = useMessages();
  const muted = isMuted(conversation);
  const unread = reportedUnread(conversation);
  const mentions = conversation.membership?.mentionCount ?? 0;
  const archived = conversation.archivedAt !== null;
  const inactive = inactiveParticipants(conversation, space.membership.memberId);
  const peer = directPeer(conversation, space.membership.memberId);
  const status = useCustomStatus(peer?.customStatus);
  const shared = conversation.shared ?? null;
  // The open conversation's counters do not pop: whoever reads at its end would see them pop and vanish with every
  // message, until the read state comes back.
  const open = useParams({ strict: false, select: (params) => params.conversationId === conversation.id });
  // In the open conversation the draft is in sight, or its thread is a step away.
  const draft = useWaitingDrafts(space.id).conversations.has(conversation.id) && !open;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Link
          to="/s/$slug/c/$conversationId"
          params={{ slug: space.slug, conversationId: conversation.id }}
          className={cn(SIDEBAR_LINK, "shrink-0", unread > 0 && SIDEBAR_UNREAD)}
          // Without it the browser's own drag of a link stays (to a tab, to the bookmarks); `false` would turn that off.
          draggable={draggable || undefined}
          onDragStart={draggable ? (event) => startChannelDrag(event, conversation.id) : undefined}
          onDragEnd={draggable ? endChannelDrag : undefined}
          data-testid="conversation-link"
          data-conversation-id={conversation.id}
          data-kind={conversation.kind}
          data-name={name}
          data-unread={unread}
          data-mentions={mentions}
          data-archived={archived}
          data-inactive={inactive.length > 0}
          data-muted={muted}
          data-shared={shared !== null}
          data-draft={draft}
          // Its name holds what the tooltip says: read out once.
          aria-describedby={undefined}
        >
          {/* A direct message shows whom it is with; a channel its kind. */}
          {conversation.kind === "dm" || conversation.kind === "group_dm" ? (
            <ConversationAvatar space={space} conversation={conversation} />
          ) : (
            <ConversationIcon kind={conversation.kind} />
          )}
          {conversation.kind === "private" && <span className="sr-only">{messages.conversation.kinds.private}</span>}
          {/* A muted conversation stays as readable as any other: it carries its icon and never stands out as unread. */}
          <ConversationTitle name={name} dimmed={archived || inactive.length > 0} status={status} />
          <ConversationMarks space={space} conversation={conversation} draft={draft} />
          {/* Mentions sit separately after the counter: they are addressed to the person. */}
          <SidebarCounters
            counts={{ unread, mentions }}
            pop={!open}
            testIds={{ unread: "unread-count", mentions: "mention-count" }}
          />
        </Link>
      </TooltipTrigger>
      {status !== null && <CustomStatusDetails view={status} />}
    </Tooltip>
  );
}
