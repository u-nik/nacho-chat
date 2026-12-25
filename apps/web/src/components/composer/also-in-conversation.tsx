import { type MouseEvent, type Ref, useId } from "react";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { useMessages } from "@/messages";

interface AlsoInConversationProps {
  ref?: Ref<HTMLDivElement>;
  // The channel's name; null in a direct message.
  channel: string | null;
  checked: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
}

// A click leaves focus, and on a phone the keyboard, in the field.
function keepFocus(event: MouseEvent) {
  event.preventDefault();
}

// The choice at a thread's composer to send the next reply to the conversation as well (specification 3.8).
export function AlsoInConversation({ ref, channel, checked, disabled, onChange }: AlsoInConversationProps) {
  const id = useId();
  const texts = useMessages().thread.also;
  return (
    <div ref={ref} className="flex min-w-0 items-center gap-2 px-2 pt-1 pointer-coarse:min-h-touch pointer-coarse:pt-0">
      <Checkbox
        id={id}
        checked={checked}
        disabled={disabled}
        onCheckedChange={(next) => onChange(next === true)}
        onMouseDown={keepFocus}
        data-testid="composer-also"
      />
      <Label htmlFor={id} className="min-w-0 gap-1 font-normal pointer-coarse:min-h-touch" onMouseDown={keepFocus}>
        <span className="shrink-0">{channel === null ? texts.sendDirect : texts.sendToChannel}</span>
        {channel !== null && <span className="truncate font-semibold">#{channel}</span>}
      </Label>
    </div>
  );
}
