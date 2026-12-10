import { Pin } from "lucide-react";
import { type RefObject, useEffect } from "react";
import { useHotkeyLabel } from "@/components/hotkeys/use-hotkey-label";
import { Button } from "@/components/ui/button";
import { pinCountOf } from "@/lib/pins";
import { useMessages } from "@/messages";
import type { Conversation } from "@/types";

// What the conversation's view gives the button: the column's state and how it toggles.
export interface PinsControl {
  // Whether the column with the pinned messages is open next to the history.
  open: boolean;
  toggle: () => void;
  buttonRef: RefObject<HTMLButtonElement | null>;
  // Whether the button takes focus once it is in place: after the column it opened closes.
  takeFocus: () => boolean;
}

interface PinsButtonProps {
  conversation: Conversation;
  control: PinsControl;
}

// The button in a conversation's header that opens and closes the column with its pinned messages, with their number. A
// server of the previous release names no number; the button is there all the same.
export function PinsButton({ conversation, control }: PinsButtonProps) {
  const { open, toggle, buttonRef, takeFocus } = control;
  const texts = useMessages().pins;
  const keys = useHotkeyLabel("pins.toggle");
  const count = pinCountOf(conversation);
  const label = texts.button(count);

  // Mounted anew too: in a narrow window the column stands in place of the conversation.
  useEffect(() => {
    if (!open && takeFocus()) {
      buttonRef.current?.focus();
    }
  }, [open, takeFocus, buttonRef]);

  return (
    <Button
      ref={buttonRef}
      variant="ghost"
      size={count !== null && count > 0 ? "sm" : "icon"}
      className="text-muted hover:text-foreground aria-pressed:text-foreground"
      aria-label={label}
      aria-pressed={open}
      title={keys === null ? label : `${label} (${keys})`}
      onClick={toggle}
      data-testid="conversation-pins"
      data-count={count ?? undefined}
      data-open={open}
    >
      <Pin aria-hidden="true" />
      {count !== null && count > 0 && <span aria-hidden="true">{count}</span>}
    </Button>
  );
}
