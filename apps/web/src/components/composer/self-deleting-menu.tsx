import { Timer } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { READABLE_NAMES, READABLE_SUGGESTED, READABLE_TIMES, type ReadableSeconds } from "@/constants/self-deleting";
import { cn } from "@/lib/utils";
import { useMessages } from "@/messages";

interface SelfDeletingMenuProps {
  // For how long the next message is readable once opened; null: it is an ordinary one.
  seconds: ReadableSeconds | null;
  // What keeps the next message from deleting itself; the name of the button says it.
  obstacle: "files" | "clip" | null;
  disabled: boolean;
  onChange: (seconds: ReadableSeconds | null) => void;
  // The menu has closed.
  onClosed: () => void;
}

// Makes the next message one that deletes itself (specification 3.7), with the time for which whoever opens it can read
// it.
export function SelfDeletingMenu({ seconds, obstacle, disabled, onChange, onClosed }: SelfDeletingMenuProps) {
  const texts = useMessages().selfDeleting;
  // Whatever is attached or recorded while it is on, turning it off stays possible.
  const why = seconds === null ? obstacle : null;
  const label =
    why !== null
      ? `${texts.message} (${texts.unavailable[why]})`
      : seconds !== null
        ? `${texts.message} (${texts.times[READABLE_NAMES[seconds]]})`
        : texts.message;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={label}
        title={label}
        disabled={disabled || why !== null}
        className={cn(
          buttonVariants({ variant: "ghost", size: "iconLg" }),
          "shrink-0 border border-transparent data-[on=true]:border-control data-[on=true]:bg-surface-raised",
        )}
        // A tap keeps focus in the field until the menu takes it.
        onMouseDown={(event) => event.preventDefault()}
        data-testid="composer-self-deleting"
        data-on={seconds !== null}
        data-seconds={seconds ?? undefined}
      >
        <Timer aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side="top"
        align="end"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          onClosed();
        }}
        data-testid="composer-self-deleting-content"
      >
        <DropdownMenuLabel>{texts.menu}</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={seconds === null ? "" : String(seconds)}
          onValueChange={(value) => {
            // The value comes back as text; only one of the offered times is accepted.
            const next = READABLE_TIMES.find((time) => String(time) === value);
            if (next !== undefined) {
              onChange(next);
            }
          }}
        >
          {READABLE_TIMES.map((time) => (
            <DropdownMenuRadioItem key={time} value={String(time)} data-testid="self-deleting-time" data-seconds={time}>
              {texts.times[READABLE_NAMES[time]]}
              {time === READABLE_SUGGESTED && (
                <span className="ms-auto ps-4 text-caption text-muted">{texts.suggested}</span>
              )}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        {seconds !== null && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => onChange(null)} data-testid="self-deleting-off">
              {texts.ordinary}
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
