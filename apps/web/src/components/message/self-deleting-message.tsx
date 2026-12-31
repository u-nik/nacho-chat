import { useQuery } from "@tanstack/react-query";
import { Copy, Timer } from "lucide-react";
import { type ReactNode, useRef } from "react";
import { ErrorNote } from "@/components/layout/error-note";
import { useFocusHandover } from "@/components/layout/use-focus-handover";
import { Button } from "@/components/ui/button";
import { LAST_CALL_MS, READABLE_NAMES } from "@/constants/self-deleting";
import { formatDue } from "@/lib/format";
import { openingQueries } from "@/lib/queries/openings";
import { timeLeft } from "@/lib/self-deleting";
import { type Messages, useLocale, useMessages } from "@/messages";
import type { Conversation, Message, Space } from "@/types";
import { MessageBody } from "./message-body";
import { useSelfDeleting } from "./use-self-deleting";

function leftText(texts: Messages["selfDeleting"], ms: number): string {
  const left = timeLeft(ms);
  if (left.unit !== "hours") {
    return texts.left[left.unit]({ count: left.count });
  }
  return left.minutes === 0
    ? texts.left.hours({ count: left.count })
    : texts.left.hoursAndMinutes({ hours: left.count, minutes: left.minutes });
}

interface PlaceProps {
  space: Space;
  conversation: Conversation;
  message: Message;
}

// For the author: how many have opened the message, not who, and when it goes at the latest.
function OwnState({ space, conversation, message }: PlaceProps) {
  const texts = useMessages().selfDeleting.own;
  const locale = useLocale();
  const { data } = useQuery(openingQueries.count(space.id, conversation.id, message.id));
  const endsAt = message.selfDeleting?.endsAt;
  return (
    <p className="flex flex-wrap gap-x-2 text-caption text-muted">
      {data !== undefined && (
        <span data-testid="self-deleting-count" data-opened={data.opened} data-readers={data.readers}>
          {texts.opened(data)}
        </span>
      )}
      {endsAt !== undefined && (
        <span data-testid="self-deleting-ends">{texts.ends({ at: formatDue(locale, endsAt, new Date()) })}</span>
      )}
    </p>
  );
}

interface SelfDeletingMessageProps extends PlaceProps {
  // Copies the text of a message; null where the person can select it. On a touch screen, holding the message opens its
  // menu, and that knows nothing of the text.
  onCopy: ((message: Message) => void) | null;
}

// A message that deletes itself (specification 3.7): covered until the person opens it, then its text with the time
// left, until that is over. Its author has the text a click away and sees how many have opened it.
export function SelfDeletingMessage({ space, conversation, message, onCopy }: SelfDeletingMessageProps) {
  const messages = useMessages();
  const texts = messages.selfDeleting;
  const { standing, text, left, over, open, opening, error } = useSelfDeleting(space, conversation, message);
  const box = useRef<HTMLDivElement>(null);
  const author = standing === "author";
  const reader = standing === "reader";
  const offered = text === null && over === null && !(standing === "outsider");
  // The button and the text go away under whoever used them: focus stays with the message.
  const buttonRef = useFocusHandover(offered, box);
  const textRef = useFocusHandover(text !== null, box);
  const readable = message.selfDeleting?.readableSeconds;

  // Screen readers hear the time when the message opens, shortly before the end and at the end, not every second.
  const total = text === null ? 0 : text.secondsLeft * 1000;
  const heard =
    text === null || left === null || author
      ? over === "here" && !author
        ? texts.over
        : ""
      : leftText(texts, total > LAST_CALL_MS && left <= LAST_CALL_MS ? LAST_CALL_MS : total);

  let note: ReactNode = null;
  if (author) {
    note = <OwnState space={space} conversation={conversation} message={message} />;
  } else if (over !== null) {
    note = <p className="text-caption text-muted">{texts.over}</p>;
  } else if (!reader) {
    note = <p className="text-caption text-muted">{texts.outsider}</p>;
  } else if (left === null && readable !== undefined) {
    note = <p className="text-caption text-muted">{texts.covered[READABLE_NAMES[readable]]}</p>;
  }

  return (
    // Focusable by script only: opening leads here, so that the text is what is read next.
    <div
      ref={box}
      tabIndex={-1}
      className="my-1 flex w-fit min-w-0 max-w-full flex-col items-start gap-1 rounded-surface border border-border bg-surface px-3 py-2"
      data-testid="self-deleting"
      data-standing={standing}
      data-state={text !== null ? "open" : over !== null ? "over" : left !== null ? "opened" : "covered"}
    >
      <p className="flex min-h-6 flex-wrap items-center gap-x-2 text-caption text-muted">
        <Timer aria-hidden="true" className="size-4 shrink-0" />
        <span>{texts.message}</span>
        {reader && over === null && left !== null && (
          <span className="tabular-nums text-foreground" data-testid="self-deleting-left">
            {leftText(texts, left)}
          </span>
        )}
      </p>
      {text !== null && (
        <div ref={textRef} className="min-w-0 max-w-full">
          <MessageBody
            body={text.body}
            space={space}
            mentions={text.mentions}
            mentionsAll
            groupMentions={text.groupMentions}
            customEmoji={text.customEmoji}
            passing
          />
        </div>
      )}
      {text !== null && onCopy !== null && (
        <Button
          variant="outline"
          size="sm"
          onClick={() =>
            onCopy({
              ...message,
              body: text.body,
              mentions: text.mentions,
              groupMentions: text.groupMentions,
              customEmoji: text.customEmoji,
            })
          }
          data-testid="self-deleting-copy"
        >
          <Copy aria-hidden="true" />
          {messages.message.copyText}
        </Button>
      )}
      {note}
      {error !== null && <ErrorNote error={error} testId="self-deleting-error" />}
      {offered && (
        <Button
          ref={buttonRef}
          variant="outline"
          size="sm"
          // Not `disabled`: it would lose the focus that the text takes over.
          aria-disabled={opening}
          onClick={open}
          data-testid="self-deleting-open"
        >
          {author ? texts.own.show : left === null ? texts.open : texts.openAgain}
        </Button>
      )}
      <span role="status" className="sr-only" data-testid="self-deleting-heard">
        {heard}
      </span>
    </div>
  );
}
