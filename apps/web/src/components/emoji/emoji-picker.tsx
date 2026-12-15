import { type ReactNode, useState } from "react";
import { Area } from "@/components/layout/area";
import { ErrorNote } from "@/components/layout/error-note";
import { useCoarsePointer } from "@/components/layout/use-coarse-pointer";
import { useWideLayout } from "@/components/layout/use-wide-layout";
import { buttonVariants } from "@/components/ui/button";
import { DialogTrigger } from "@/components/ui/dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import { useMessages } from "@/messages";
import { EmojiGrid } from "./emoji-grid";

// On a touch screen the picker itself takes focus: the search field would open the on-screen keyboard over the emoji.
function focusPicker(event: Event) {
  event.preventDefault();
  if (event.target instanceof HTMLElement) {
    event.target.focus();
  }
}

interface EmojiPickerProps {
  // What the emoji is for; labels the button.
  label: string;
  onPick: (emoji: string) => void;
  // The button's icon.
  children: ReactNode;
  className?: string;
  variant?: "ghost" | "secondary" | "outline";
  size?: "icon" | "iconLg";
  disabled?: boolean;
  // Where focus goes after closing, if not back to the button: into the field that the emoji went into.
  onClosed?: (event: Event) => void;
  // Opened from elsewhere as well, such as from a message's menu.
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  testId: string;
}

// The emoji picker behind a button: next to it, or in a narrow window as a sheet from the bottom. Its data is loaded
// only by whoever opens it.
export function EmojiPicker({
  label,
  onPick,
  children,
  className,
  variant = "ghost",
  size = "icon",
  disabled = false,
  onClosed,
  open: openFromOutside,
  onOpenChange,
  testId,
}: EmojiPickerProps) {
  const texts = useMessages().emoji;
  const sheet = !useWideLayout();
  const coarse = useCoarsePointer();
  const [ownOpen, setOwnOpen] = useState(false);
  const open = openFromOutside ?? ownOpen;
  const setOpen = (next: boolean) => {
    setOwnOpen(next);
    onOpenChange?.(next);
  };
  const triggerProps = {
    "aria-label": label,
    title: label,
    disabled,
    className: cn(
      buttonVariants({ variant, size }),
      variant === "ghost" && "text-muted hover:text-foreground",
      className,
    ),
    "data-testid": testId,
  };
  const grid = (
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
        focusSearch={!coarse}
        onPick={(emoji) => {
          setOpen(false);
          onPick(emoji);
        }}
      />
    </Area>
  );
  const closed = onClosed === undefined ? {} : { onCloseAutoFocus: onClosed };

  if (sheet) {
    return (
      <Sheet open={open} onOpenChange={setOpen}>
        <DialogTrigger {...triggerProps}>{children}</DialogTrigger>
        <SheetContent
          side="bottom"
          closeLabel={null}
          aria-describedby={undefined}
          {...(coarse ? { onOpenAutoFocus: focusPicker } : {})}
          {...closed}
          data-testid="emoji-picker"
        >
          <SheetTitle className="sr-only">{texts.title}</SheetTitle>
          {grid}
        </SheetContent>
      </Sheet>
    );
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger {...triggerProps}>{children}</PopoverTrigger>
      <PopoverContent
        align="end"
        aria-label={texts.title}
        className="w-80 p-0"
        {...(coarse ? { onOpenAutoFocus: focusPicker } : {})}
        {...closed}
        data-testid="emoji-picker"
      >
        {grid}
      </PopoverContent>
    </Popover>
  );
}
