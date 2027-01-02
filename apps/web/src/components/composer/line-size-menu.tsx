import type { ReactNode } from "react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { LINE_SIZES, type LineSize } from "@/lib/rich-text/view";

// How a line of the size looks, in the menu as in the message.
const LOOKS: Record<LineSize, string> = {
  0: "text-body",
  1: "text-headline",
  2: "text-heading",
  3: "text-body font-semibold",
};

interface LineSizeMenuProps {
  size: LineSize;
  // What the sizes are called, and their shortcuts, where they have one.
  name: (size: LineSize) => string;
  keys: (size: LineSize) => string | null;
  onChoose: (size: LineSize) => void;
  // The menu is closed: work continues in the field.
  onClosed: () => void;
  // The button that opens it.
  children: ReactNode;
}

// The toolbar's menu for text and the three headings (specification 3.7).
export function LineSizeMenu({ size, name, keys, onChoose, onClosed, children }: LineSizeMenuProps) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>{children}</DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          onClosed();
        }}
        data-testid="format-size-menu"
      >
        <DropdownMenuRadioGroup
          value={String(size)}
          onValueChange={(value) => {
            const next = LINE_SIZES.find((entry) => String(entry) === value);
            if (next !== undefined) {
              onChoose(next);
            }
          }}
        >
          {LINE_SIZES.map((entry) => {
            const shortcut = keys(entry);
            return (
              <DropdownMenuRadioItem
                key={entry}
                value={String(entry)}
                data-testid="format-size-option"
                data-size={entry}
              >
                <span className={LOOKS[entry]}>{name(entry)}</span>
                {shortcut !== null && <kbd className="ml-auto pl-4 font-mono text-code text-muted">{shortcut}</kbd>}
              </DropdownMenuRadioItem>
            );
          })}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
