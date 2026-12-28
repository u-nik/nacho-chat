import { AlarmClock, Check } from "lucide-react";
import { useState } from "react";
import { MessageExcerpt } from "@/components/message/message-excerpt";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { formatDateTime, formatDue } from "@/lib/format";
import { markOf } from "@/lib/saved";
import { useLocale, useMessages } from "@/messages";
import type { Conversation, SavedMessage, Space } from "@/types";
import { ReminderMenuItems } from "./reminder-menu-items";
import type { ReminderHandlers } from "./use-reminder-choices";

interface SavedRowProps extends ReminderHandlers {
  space: Space;
  saved: SavedMessage;
  // The message's conversation, as far as the person's list knows it, and its name.
  conversation: Conversation | undefined;
  conversationName: string | null;
  now: Date;
  // A change is running or the list is reloading after one.
  busy: boolean;
  onDone: () => void;
}

// A saved message in the view: the message as the search shows it, when the person is reminded of it, and what they can
// do with the entry.
export function SavedRow({
  space,
  saved,
  conversation,
  conversationName,
  now,
  busy,
  onDone,
  onPick,
  onCustom,
}: SavedRowProps) {
  const texts = useMessages().saved;
  const locale = useLocale();
  const { message, remindAt, due } = saved;
  const [choosing, setChoosing] = useState(false);
  return (
    <li data-testid="saved-row" data-message-id={message.id} data-due={due} data-remind-at={remindAt ?? undefined}>
      <MessageExcerpt
        space={space}
        message={message}
        conversation={conversation}
        conversationName={conversationName}
        now={now}
        testId="saved-message"
      >
        {remindAt !== null && (
          <p className="flex flex-wrap items-center gap-2 text-caption text-muted" data-testid="saved-reminder">
            {due ? (
              <Badge variant="warning">{texts.onlyDue}</Badge>
            ) : (
              <AlarmClock aria-hidden="true" className="size-4" />
            )}
            <time dateTime={remindAt} title={formatDateTime(locale, remindAt)}>
              {due
                ? texts.dueSince({ when: formatDue(locale, remindAt, now) })
                : texts.reminder({ when: formatDue(locale, remindAt, now) })}
            </time>
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          {/* While a change runs, the buttons do nothing but keep focus: disabled ones would lose it. */}
          <Button
            variant="ghost"
            size="sm"
            aria-disabled={busy || undefined}
            onClick={() => !busy && onDone()}
            data-testid="saved-done"
          >
            <Check aria-hidden="true" />
            {texts.done}
          </Button>
          <DropdownMenu open={choosing} onOpenChange={(open) => setChoosing(open && !busy)}>
            <DropdownMenuTrigger
              className={buttonVariants({ variant: "ghost", size: "sm" })}
              aria-disabled={busy || undefined}
              data-testid="saved-remind"
            >
              <AlarmClock aria-hidden="true" />
              {remindAt === null ? texts.remind : texts.changeReminder}
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-64" data-testid="saved-remind-content">
              <ReminderMenuItems mark={markOf(saved)} onPick={onPick} onCustom={onCustom} />
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </MessageExcerpt>
    </li>
  );
}
