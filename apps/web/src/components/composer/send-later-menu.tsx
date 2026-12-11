import { CalendarClock, ChevronUp } from "lucide-react";
import { useRef } from "react";
import { buttonVariants } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { formatTime, formatWeekday } from "@/lib/format";
import { type SuggestedTime, suggestedTimes } from "@/lib/scheduling";
import { cn } from "@/lib/utils";
import { useLocale, useMessages } from "@/messages";
import { sendLook } from "./send-look";

interface SendLaterMenuProps {
  disabled: boolean;
  onPick: (at: Date) => void;
  onCustom: () => void;
  // After a picked time, work continues in the text field: the button is disabled while the message is on its way.
  onPicked: () => void;
}

// The second half of the send button: "Send later" at a suggested time or at one the person picks.
export function SendLaterMenu({ disabled, onPick, onCustom, onPicked }: SendLaterMenuProps) {
  const texts = useMessages().scheduled.later;
  const locale = useLocale();
  const picked = useRef(false);
  const label = (time: SuggestedTime) => {
    const clock = formatTime(locale, time.at.toISOString());
    switch (time.kind) {
      case "inOneHour":
        return texts.inOneHour;
      case "tomorrow":
        return texts.tomorrowAt(clock);
      case "monday":
        return texts.weekdayAt(formatWeekday(locale, time.at), clock);
    }
  };
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={texts.label}
        title={texts.label}
        disabled={disabled}
        className={cn(buttonVariants({ size: "iconLgNarrow", join: "end" }), sendLook(!disabled))}
        data-testid="composer-send-later"
      >
        <ChevronUp aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side="top"
        align="end"
        onCloseAutoFocus={(event) => {
          if (picked.current) {
            picked.current = false;
            event.preventDefault();
            onPicked();
          }
        }}
        data-testid="composer-send-later-content"
      >
        {/* The times as of opening the menu: "in one hour" is at least 59 minutes ahead. */}
        {suggestedTimes(new Date()).map((time) => (
          <DropdownMenuItem
            key={time.kind}
            onSelect={() => {
              picked.current = true;
              onPick(time.at);
            }}
            data-testid="send-later-option"
            data-kind={time.kind}
            data-at={time.at.toISOString()}
          >
            {label(time)}
            {time.kind === "inOneHour" && (
              <span className="ms-auto ps-4 text-caption text-muted">{formatTime(locale, time.at.toISOString())}</span>
            )}
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={onCustom} data-testid="send-later-custom">
          <CalendarClock aria-hidden="true" />
          {texts.custom}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
