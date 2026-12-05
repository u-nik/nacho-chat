import { MessagesSquare } from "lucide-react";
import { formatRecent } from "@/lib/format";
import { useLocale, useMessages } from "@/messages";
import type { Message } from "@/types";

interface ThreadSummaryProps {
  message: Message;
  onOpen: (message: Message) => void;
}

// Der Thread einer Nachricht in einer Zeile: wie viele Antworten, und wann die letzte kam. Ein Klick öffnet ihn.
export function ThreadSummary({ message, onOpen }: ThreadSummaryProps) {
  const texts = useMessages().thread;
  const locale = useLocale();
  const { thread } = message;
  if (thread === null) {
    return null;
  }
  return (
    <button
      type="button"
      className="flex min-h-8 w-fit max-w-full flex-wrap items-center gap-x-2 rounded-control text-label hover:underline"
      onClick={() => onOpen(message)}
      data-testid="thread-summary"
      data-replies={thread.replyCount}
    >
      <MessagesSquare aria-hidden="true" className="size-4 shrink-0" />
      {texts.replies(thread.replyCount)}
      <span className="text-caption text-muted">
        {texts.lastReply(formatRecent(locale, thread.lastReplyAt, new Date()))}
      </span>
    </button>
  );
}
