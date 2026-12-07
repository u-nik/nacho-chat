import { type ReactNode, useState } from "react";
import { Area } from "@/components/layout/area";
import { ErrorNote } from "@/components/layout/error-note";
import { buttonVariants } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { useMessages } from "@/messages";
import { EmojiGrid } from "./emoji-grid";

interface EmojiPickerProps {
  // Wozu das Emoji dient; beschriftet die Schaltfläche.
  label: string;
  onPick: (emoji: string) => void;
  // Das Icon der Schaltfläche.
  children: ReactNode;
  className?: string;
  variant?: "ghost" | "secondary";
  size?: "icon" | "iconLg";
  disabled?: boolean;
  // Wohin der Fokus nach dem Schließen geht, wenn nicht zurück zur Schaltfläche: ins Eingabefeld, in das das Emoji kam.
  onClosed?: (event: Event) => void;
  testId: string;
}

// Die Emoji-Auswahl hinter einer Schaltfläche. Die Daten dazu lädt erst, wer sie öffnet.
export function EmojiPicker({
  label,
  onPick,
  children,
  className,
  variant = "ghost",
  size = "icon",
  disabled = false,
  onClosed,
  testId,
}: EmojiPickerProps) {
  const texts = useMessages().emoji;
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        aria-label={label}
        title={label}
        disabled={disabled}
        className={cn(
          buttonVariants({ variant, size }),
          variant === "ghost" && "text-muted hover:text-foreground",
          className,
        )}
        data-testid={testId}
      >
        {children}
      </PopoverTrigger>
      <PopoverContent
        align="end"
        aria-label={texts.title}
        className="w-80 p-0"
        {...(onClosed === undefined ? {} : { onCloseAutoFocus: onClosed })}
        data-testid="emoji-picker"
      >
        <Area
          pending={
            <p role="status" className="p-4 text-center text-label text-muted">
              {texts.loading}
            </p>
          }
          fallback={(error) => (
            <div className="p-2">
              <ErrorNote error={error} testId="emoji-error" />
            </div>
          )}
        >
          <EmojiGrid
            onPick={(emoji) => {
              setOpen(false);
              onPick(emoji);
            }}
          />
        </Area>
      </PopoverContent>
    </Popover>
  );
}
