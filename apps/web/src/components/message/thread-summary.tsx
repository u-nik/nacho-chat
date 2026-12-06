import { MessagesSquare } from "lucide-react";
import { Avatar } from "@/components/account/avatar";
import { listNames } from "@/lib/conversations";
import { formatRecent } from "@/lib/format";
import { memberLabel } from "@/lib/members";
import { useLocale, useMessages } from "@/messages";
import type { Message } from "@/types";

interface ThreadSummaryProps {
  message: Message;
  onOpen: (message: Message) => void;
}

// Der Thread einer Nachricht in einer Zeile: wer zuletzt geantwortet hat, wie viele Antworten es sind, und wann die letzte kam. Ein Klick öffnet ihn.
export function ThreadSummary({ message, onOpen }: ThreadSummaryProps) {
  const messages = useMessages();
  const texts = messages.thread;
  const locale = useLocale();
  const { thread } = message;
  if (thread === null) {
    return null;
  }
  const names = listNames(
    thread.participants.map((member) => memberLabel(member, messages.members.deletedAccount)),
    locale,
  );
  return (
    <button
      type="button"
      className="flex min-h-8 w-fit max-w-full flex-wrap items-center gap-x-2 rounded-control text-label hover:underline"
      onClick={() => onOpen(message)}
      data-testid="thread-summary"
      data-replies={thread.replyCount}
    >
      <MessagesSquare aria-hidden="true" className="size-4 shrink-0" />
      {thread.participants.length > 0 && (
        // Die Kreise zeigen Initialen; die Namen stehen für alle da, die sie nicht sehen oder nicht zuordnen.
        <span className="flex shrink-0 gap-1" title={names} data-testid="thread-participants" data-names={names}>
          {thread.participants.map((member) => (
            <Avatar key={member.id} name={member.name} src={member.avatarUrl} size="xs" />
          ))}
          <span className="sr-only">{texts.participants(names)}</span>
        </span>
      )}
      {texts.replies(thread.replyCount)}
      <span className="text-caption text-muted">
        {texts.lastReply(formatRecent(locale, thread.lastReplyAt, new Date()))}
      </span>
    </button>
  );
}
