import { useHotkey } from "@tanstack/react-hotkeys";
import { CalendarClock, Send } from "lucide-react";
import { type RefObject, useId, useRef, useState } from "react";
import { useHotkeyLabel } from "@/components/hotkeys/use-hotkey-label";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { HOTKEYS } from "@/constants/hotkeys";
import { atLineStart, formatTime, formatWeekday } from "@/lib/format";
import { type SuggestedTime, suggestedTimes } from "@/lib/scheduling";
import { useHold } from "@/lib/use-hold";
import { useLocale, useMessages } from "@/messages";

// Placed inside the menu because its shortcut applies only there: the shortcut that opened the menu closes it again.
// Bound there, it also keeps a key that is still held down from picking the first time.
function CloseByShortcut({ onClose }: { onClose: () => void }) {
  useHotkey(HOTKEYS["message.sendLater"], (event) => {
    if (!event.repeat) {
      onClose();
    }
  });
  return null;
}

interface SendButtonProps {
  // The message can go out now.
  ready: boolean;
  // The ID of the text that says what keeps it from going out, if there is one.
  blockedBy: string | null;
  // It can also go out later.
  schedulable: boolean;
  // The composer, in which the shortcut applies.
  form: RefObject<HTMLFormElement | null>;
  onPick: (at: Date) => void;
  // `goesOn`: once the message is scheduled, work continues in the field.
  onCustom: (goesOn: boolean) => void;
  // The person is writing: after the menu, work continues in the field.
  writing: boolean;
  focusField: () => void;
}

// Send: a click sends the message now; held, with a right click or through the shortcut it offers "Send later", at a
// suggested time or at one the person picks.
export function SendButton({
  ready,
  blockedBy,
  schedulable,
  form,
  onPick,
  onCustom,
  writing,
  focusField,
}: SendButtonProps) {
  const messages = useMessages();
  const texts = messages.composer;
  const later = messages.scheduled.later;
  const locale = useLocale();
  const id = useId();
  const hintId = `${id}-hint`;
  const keys = useHotkeyLabel("message.sendLater", true);
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  // What the menu closed on: a time, or "Custom time …", whose dialog takes focus.
  const choice = useRef<"time" | "custom" | null>(null);
  // Send is disabled once the message is on its way: whoever was writing or uses the keyboard goes on in the field. A
  // press at rest leaves the composer at rest, and on a phone the on-screen keyboard closed, like sending does.
  const goesOn = useRef(false);
  // Send was last pressed with a pointer. Focus does not tell: it returns to Send when the menu closes.
  const pointed = useRef(false);

  const offer = (shortcut: boolean) => {
    if (!schedulable) {
      return false;
    }
    choice.current = null;
    goesOn.current = writing || shortcut || !pointed.current;
    setOpen(true);
    return true;
  };
  const hold = useHold(() => offer(false), true);
  useHotkey(
    HOTKEYS["message.sendLater"],
    (event) => {
      if (!event.repeat) {
        offer(true);
      }
    },
    { target: form },
  );

  const label = (time: SuggestedTime) => {
    const clock = formatTime(locale, time.at.toISOString());
    switch (time.kind) {
      case "inOneHour":
        return later.inOneHour;
      case "tomorrow":
        return later.tomorrowAt({ time: clock });
      case "monday":
        return atLineStart(locale, later.weekdayAt({ weekday: formatWeekday(locale, time.at), time: clock }));
    }
  };

  return (
    <div className="relative flex">
      <Button
        ref={button}
        id={id}
        type="submit"
        size="iconLg"
        aria-label={texts.send}
        aria-describedby={blockedBy ?? hintId}
        title={texts.sendHold}
        disabled={!ready}
        // On gradient-primary once the message can go, which gives way to the accent's hover (DESIGN.md).
        className={
          ready
            ? "gradient-primary select-none text-accent-foreground hover:bg-none"
            : "bg-transparent text-muted disabled:opacity-100"
        }
        // Focus stays in the field: on a phone, the keyboard stays open for the next message.
        onMouseDown={(event) => event.preventDefault()}
        // Chromium passes on a screen reader's click as a mouse that presses nothing: that person is on the keyboard.
        onPointerDownCapture={(event) => {
          pointed.current = event.pointerType !== "mouse" || event.pressure > 0;
        }}
        onKeyDown={() => {
          pointed.current = false;
        }}
        onClick={() => {
          if (writing || !pointed.current) {
            focusField();
          }
        }}
        {...hold}
        data-testid="composer-send"
      >
        <Send aria-hidden="true" />
      </Button>
      <p id={hintId} className="sr-only">
        {keys === null ? texts.sendHoldHint : texts.sendHoldHintWithKeys({ keys })}
      </p>
      <DropdownMenu open={open} onOpenChange={setOpen}>
        {/* Only the menu's place and its name: Send itself opens it. */}
        <DropdownMenuTrigger asChild>
          <span aria-hidden="true" className="pointer-events-none absolute inset-0">
            <span className="sr-only">{later.label}</span>
          </span>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          side="top"
          align="end"
          // The dialog for a custom time returns focus to Send.
          data-menu-of={id}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (choice.current === "time" ? goesOn.current : choice.current === null && writing) {
              focusField();
            } else if (choice.current === null) {
              button.current?.focus();
            }
          }}
          data-testid="composer-send-later-content"
        >
          <CloseByShortcut onClose={() => setOpen(false)} />
          {/* The times as of opening the menu: "in one hour" is at least 59 minutes ahead. */}
          {suggestedTimes(new Date()).map((time) => (
            <DropdownMenuItem
              key={time.kind}
              onSelect={() => {
                choice.current = "time";
                onPick(time.at);
              }}
              data-testid="send-later-option"
              data-kind={time.kind}
              data-at={time.at.toISOString()}
            >
              {label(time)}
              {time.kind === "inOneHour" && (
                <span className="ms-auto ps-4 text-caption text-muted">
                  {formatTime(locale, time.at.toISOString())}
                </span>
              )}
            </DropdownMenuItem>
          ))}
          <DropdownMenuSeparator />
          <DropdownMenuItem
            onSelect={() => {
              choice.current = "custom";
              onCustom(goesOn.current);
            }}
            data-testid="send-later-custom"
          >
            <CalendarClock aria-hidden="true" />
            {later.custom}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
