import { Link, useParams } from "@tanstack/react-router";
import { type KeyboardEvent, type MouseEvent, memo, useMemo } from "react";
import { useWaitingDrafts } from "@/components/drafts/use-draft-sync";
import { CustomEmojiImage } from "@/components/emoji/custom-emoji-image";
import { CustomStatusDetails } from "@/components/members/custom-status-details";
import { useCustomStatus } from "@/components/members/use-custom-status";
import { PriorityMark } from "@/components/message/priority-mark";
import { useNamedMessage } from "@/components/message/use-named-message";
import { ConversationAvatar } from "@/components/sidebar/conversation-avatar";
import { ConversationMarks } from "@/components/sidebar/conversation-marks";
import { ConversationTitle } from "@/components/sidebar/conversation-title";
import { SidebarCounters } from "@/components/sidebar/sidebar-counters";
import { Tooltip, TooltipTrigger } from "@/components/ui/tooltip";
import { directPeer, inactiveParticipants, isMuted, isOwnChat, reportedUnread } from "@/lib/conversations";
import { type DirectEntry, type DirectsView, lastLine } from "@/lib/directs";
import { formatDateTime, formatRecentShort } from "@/lib/format";
import { type Said, said } from "@/lib/forwarding";
import { lacksNames } from "@/lib/message-edit";
import { hasFormulas } from "@/lib/spaces";
import { cn } from "@/lib/utils";
import { useLocale, useMessages } from "@/messages";
import type { Conversation, Message, Space } from "@/types";

// In the sidebar's place an entry looks like one of the sidebar, on the page like one of any other list.
const ON_SHELL =
  "rounded-control px-2 py-2 hover:bg-surface-glass hover:text-foreground aria-[current=page]:nav-current";
const ON_PAGE = "px-4 py-3 hover:bg-surface-raised";

interface DirectRowProps {
  space: Space;
  conversation: Conversation;
  // Its last message, as in DirectEntry.
  last: DirectEntry["last"];
  name: string;
  // The names of the person's channels by their ID, for a text that refers to one.
  channels: Readonly<Record<string, string>>;
  // What the list shows: the conversation keeps it beside itself.
  view: DirectsView;
  onShell: boolean;
  // When the day began: today shows the time, any other day itself.
  today: number;
  onOpen: (event: MouseEvent<HTMLElement>, conversationId: string) => void;
  onKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
}

// An entry in the list of all direct messages: with whom, when something was said last and what. Its marks and counters
// are those of the entry in the sidebar (ConversationLink), and so is the tooltip with the counterpart's status. Among a
// thousand of them only those render again that change, also while somebody types in the search field.
export const DirectRow = memo(function DirectRow({
  space,
  conversation,
  last,
  name,
  channels,
  view,
  onShell,
  today,
  onOpen,
  onKeyDown,
}: DirectRowProps) {
  const locale = useLocale();
  const ownMemberId = space.membership.memberId;
  const unread = reportedUnread(conversation);
  const mentions = conversation.membership?.mentionCount ?? 0;
  const inactive = inactiveParticipants(conversation, ownMemberId).length > 0;
  const status = useCustomStatus(directPeer(conversation, ownMemberId)?.customStatus);
  // As in the sidebar, the open conversation's counters do not pop, and its draft is in sight.
  const open = useParams({ strict: false, select: (params) => params.conversationId === conversation.id });
  const draft = useWaitingDrafts(space.id).conversations.has(conversation.id) && !open;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Link
          to="/s/$slug/c/$conversationId"
          params={{ slug: space.slug, conversationId: conversation.id }}
          search={{ directs: view }}
          className={cn(
            "flex items-center gap-3 text-label font-normal text-muted transition-colors",
            onShell ? ON_SHELL : ON_PAGE,
          )}
          onClick={(event) => onOpen(event, conversation.id)}
          onKeyDown={onKeyDown}
          data-testid="directs-entry"
          data-conversation-id={conversation.id}
          data-name={name}
          data-unread={unread}
          data-mentions={mentions}
          data-muted={isMuted(conversation)}
          data-inactive={inactive}
          data-draft={draft}
          // Its name holds what the tooltip says: read out once.
          aria-describedby={undefined}
        >
          <ConversationAvatar space={space} conversation={conversation} size="sm" />
          <span className="flex min-w-0 flex-1 flex-col">
            <span
              className={cn(
                "flex min-w-0 items-center gap-2 text-foreground [&>svg]:size-4 [&>svg]:shrink-0",
                unread > 0 && "font-semibold",
              )}
            >
              <ConversationTitle name={name} dimmed={inactive} status={status} />
              <ConversationMarks space={space} conversation={conversation} draft={draft} />
              {last != null && (
                <time
                  dateTime={last.createdAt}
                  title={formatDateTime(locale, last.createdAt)}
                  className="shrink-0 text-caption font-normal text-muted"
                  data-testid="directs-time"
                >
                  {formatRecentShort(locale, last.createdAt, new Date(today))}
                </time>
              )}
            </span>
            <span className="flex min-h-5 min-w-0 items-center gap-2 text-caption">
              <PriorityMark priority={last?.priority} />
              <DirectText space={space} conversation={conversation} last={last} channels={channels} />
              <SidebarCounters
                counts={{ unread, mentions }}
                pop={!open}
                testIds={{ unread: "directs-unread", mentions: "directs-mentions" }}
              />
            </span>
          </span>
        </Link>
      </TooltipTrigger>
      {status !== null && <CustomStatusDetails view={status} />}
    </Tooltip>
  );
});

interface DirectTextProps {
  space: Space;
  conversation: Conversation;
  last: DirectEntry["last"];
  channels: Readonly<Record<string, string>>;
}

// What was said last, in one line; without a message, that there is none or what the chat with oneself is for.
function DirectText({ space, conversation, last, channels }: DirectTextProps) {
  const texts = useMessages().directs;
  const text = last == null ? null : said(last);
  const line = { space, conversation, channels };
  return (
    <span className="min-w-0 flex-1 truncate" data-testid="directs-text">
      {last == null || text === null ? (
        last === null && (isOwnChat(conversation) ? texts.ownChat : texts.noMessages)
      ) : lacksNames(text) ? (
        <LookedUpLine {...line} message={last} text={text} />
      ) : (
        <LastLine {...line} message={last} text={text} />
      )}
    </span>
  );
}

interface LastLineProps {
  space: Space;
  conversation: Conversation;
  message: Message;
  // What the message says, with the names its text refers to.
  text: Said;
  channels: Readonly<Record<string, string>>;
}

// Only a message that an event brought lacks names: no other entry looks any up.
function LookedUpLine({ text, ...line }: LastLineProps) {
  return <LastLine {...line} text={useNamedMessage(line.space.id, text)} />;
}

function LastLine({ space, conversation, message, text, channels }: LastLineProps) {
  const messages = useMessages();
  const texts = messages.directs;
  const ownMemberId = space.membership.memberId;
  const formulas = hasFormulas(space);
  const { mentions, groupMentions } = text;
  const parts = useMemo(() => {
    const { deletedAccount } = messages.members;
    return lastLine(
      message,
      conversation,
      ownMemberId,
      {
        member: (id) => {
          const member = mentions.find((entry) => entry.id === id);
          return member === undefined ? texts.unknownMember : member.name || deletedAccount;
        },
        group: (id) => groupMentions?.find((entry) => entry.id === id)?.handle ?? texts.unknownGroup,
        channel: (id) => channels[id] ?? messages.message.unknownChannel,
      },
      {
        ...texts.line,
        forwardedMessage: messages.forward.message,
        selfDeleting: messages.selfDeleting.message,
        call: messages.call.entry,
        deleted: messages.message.deleted,
        deletedAccount,
      },
      formulas,
    );
  }, [message, mentions, groupMentions, conversation, ownMemberId, channels, messages, texts, formulas]);
  return parts.map((part, index) => {
    // The pieces of a text are fixed: their position names them.
    const key = `${index}`;
    return part.kind === "text" ? (
      <span key={key}>{part.text}</span>
    ) : (
      <CustomEmojiImage key={key} emoji={part.emoji} size="reaction" />
    );
  });
}
