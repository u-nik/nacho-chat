import { Flag } from "lucide-react";
import { useRef } from "react";
import { PriorityMark } from "@/components/message/priority-mark";
import { buttonVariants } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  type MessageMarks,
  PRIORITIES,
  shownPriority,
  withoutRequest,
  withPriority,
  withRequest,
} from "@/lib/priority";
import { cn } from "@/lib/utils";
import { useMessages } from "@/messages";

// The value of the level without a mark: a menu entry needs one.
const STANDARD = "standard";

interface PriorityMenuProps {
  marks: MessageMarks;
  // Whether there is anybody who could acknowledge the message: not in the chat with oneself or with a bot.
  asks: boolean;
  // The message deletes itself: it takes a priority but no request, whatever is ticked for an ordinary one.
  selfDeleting: boolean;
  disabled: boolean;
  className?: string;
  onChange: (marks: MessageMarks) => void;
  // After a choice, work continues in the text field.
  onChosen: () => void;
}

// The button in the composer of a conversation that marks the next message as important or urgent and asks everybody to
// acknowledge it (specification 3.7). The menu stays open after a choice: "Urgent" ticks the request, and the person sees
// that and can untick it.
export function PriorityMenu({
  marks,
  asks,
  selfDeleting,
  disabled,
  className,
  onChange,
  onChosen,
}: PriorityMenuProps) {
  const texts = useMessages().priority;
  const chosen = useRef(false);
  const choose = (next: MessageMarks) => {
    chosen.current = true;
    onChange(next);
  };
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={texts.button}
        title={texts.button}
        disabled={disabled}
        className={cn(buttonVariants({ variant: "ghost", size: "iconLg" }), className)}
        data-testid="composer-priority"
      >
        <Flag aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side="top"
        align="start"
        className="w-72 max-w-xs"
        onCloseAutoFocus={(event) => {
          if (chosen.current) {
            chosen.current = false;
            event.preventDefault();
            onChosen();
          }
        }}
        data-testid="composer-priority-content"
      >
        <DropdownMenuLabel>{texts.menu}</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={marks.priority ?? STANDARD}
          onValueChange={(value) => choose(withPriority(marks, shownPriority(value), asks))}
        >
          {[STANDARD, ...PRIORITIES].map((level) => {
            const priority = shownPriority(level);
            return (
              <DropdownMenuRadioItem
                key={level}
                value={level}
                onSelect={(event) => event.preventDefault()}
                data-testid="composer-priority-level"
                data-level={level}
              >
                {priority === null ? texts.standard : <PriorityMark priority={priority} />}
              </DropdownMenuRadioItem>
            );
          })}
        </DropdownMenuRadioGroup>
        {asks && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuCheckboxItem
              checked={(selfDeleting ? withoutRequest(marks) : marks).acknowledgementRequested}
              disabled={selfDeleting}
              onCheckedChange={(checked) => choose(withRequest(marks, checked))}
              onSelect={(event) => event.preventDefault()}
              data-testid="composer-acknowledgement"
            >
              <span className="flex min-w-0 flex-col py-1">
                {texts.request}
                <span className="text-caption text-muted">
                  {selfDeleting ? texts.requestOpening : texts.requestHint}
                </span>
              </span>
            </DropdownMenuCheckboxItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
