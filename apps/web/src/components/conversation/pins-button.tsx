import { Pin } from "lucide-react";
import { useHotkeyLabel } from "@/components/hotkeys/use-hotkey-label";
import { Button } from "@/components/ui/button";
import { pinCountOf } from "@/lib/pins";
import { useMessages } from "@/messages";
import type { Conversation } from "@/types";
import { type ColumnControl, useColumnButton } from "./column-control";

interface PinsButtonProps {
  conversation: Conversation;
  control: ColumnControl;
}

// Opens and closes the column with the pinned messages; without a number where an older server names none.
export function PinsButton({ conversation, control }: PinsButtonProps) {
  const { open, toggle } = control;
  const button = useColumnButton(control);
  const texts = useMessages().pins;
  const keys = useHotkeyLabel("pins.toggle");
  const count = pinCountOf(conversation);
  const label = count === null ? texts.button : texts.buttonCount({ count });

  return (
    <Button
      ref={button}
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
