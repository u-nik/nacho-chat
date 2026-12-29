import { MessageSquare } from "lucide-react";
import { Avatar } from "@/components/account/avatar";
import { Badge } from "@/components/ui/badge";
import { formatList, formatRecent } from "@/lib/format";
import { memberLabel } from "@/lib/members";
import { cn } from "@/lib/utils";
import { useLocale, useMessages } from "@/messages";
import type { Message } from "@/types";

// Of the (at most five) people who replied last, the narrow layout shows this many.
const NARROW_PARTICIPANTS = 3;

interface ThreadSummaryProps {
  message: Message;
  // How many replies the person has not read in this thread; 0 if they do not follow it or have read all of it.
  unread: number;
  onOpen: (message: Message) => void;
}

// A message's thread in one line: who replied last, how many replies there are, how many of them are new to whoever
// follows it, and when the last one came (not in the narrow layout, where the line would not fit). A click opens it.
export function ThreadSummary({ message, unread, onOpen }: ThreadSummaryProps) {
  const messages = useMessages();
  const texts = messages.thread;
  const locale = useLocale();
  const { thread } = message;
  if (thread === null) {
    return null;
  }
  const names = formatList(
    locale,
    thread.participants.map((member) => memberLabel(member, messages.members.deletedAccount)),
  );
  return (
    <button
      type="button"
      className="flex min-h-8 w-fit max-w-full pointer-coarse:min-h-touch items-center gap-2 rounded-control pr-2 pl-1 text-muted transition-colors hover:bg-surface hover:inset-ring hover:inset-ring-border"
      onClick={() => onOpen(message)}
      data-testid="thread-summary"
      data-replies={thread.replyCount}
      data-unread={unread}
    >
      <MessageSquare aria-hidden="true" className="size-4 shrink-0" />
      {thread.participants.length > 0 && (
        // The circles show initials; the names are there for everyone who does not see them or cannot tell who they
        // are. They overlap, each with a ring in the surface's color.
        <span
          className="flex shrink-0 [&>*+*]:-ml-1"
          title={names}
          data-testid="thread-participants"
          data-names={names}
        >
          {/* In the narrow layout three at most, so that the row keeps to one line on a small phone. */}
          {thread.participants.map((member, index) => (
            <Avatar
              key={member.id}
              id={member.id}
              name={member.name}
              src={member.avatarUrl}
              size="xs"
              className={cn("ring-2 ring-surface", index >= NARROW_PARTICIPANTS && "max-md:hidden")}
            />
          ))}
          <span className="sr-only">{texts.participants({ names })}</span>
        </span>
      )}
      <span className="shrink-0 text-label font-semibold text-foreground">
        {texts.replies({ count: thread.replyCount })}
      </span>
      {unread > 0 && (
        <Badge variant="new" data-testid="thread-summary-unread">
          {texts.unread({ count: unread })}
        </Badge>
      )}
      <span className="min-w-0 truncate text-caption max-md:hidden" data-testid="thread-summary-last">
        {texts.lastReply({ when: formatRecent(locale, thread.lastReplyAt, new Date()) })}
      </span>
    </button>
  );
}
