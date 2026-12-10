import type { ReactNode, RefObject } from "react";
import { Popover, PopoverContent } from "@/components/ui/popover";
import { SuggestionList } from "./suggestion-list";
import type { OpenSuggestions } from "./use-suggestion-field";

interface SuggestionPopoverProps {
  suggestions: OpenSuggestions | null;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  onIds: (list: string | null, active: string | null) => void;
  side: "top" | "bottom";
  // The field, with its text area inside a `PopoverAnchor`.
  children: ReactNode;
}

// The suggestion list next to a text field. Focus stays in the field, even on a click into the list, and the page's
// keyboard shortcuts keep working: the list only runs alongside.
export function SuggestionPopover({ suggestions, inputRef, onIds, side, children }: SuggestionPopoverProps) {
  return (
    <Popover
      open={suggestions !== null}
      onOpenChange={(open) => {
        if (!open) {
          suggestions?.dismiss();
        }
      }}
    >
      {children}
      {suggestions !== null && (
        <PopoverContent
          side={side}
          align="start"
          className="w-80 p-0"
          keepsHotkeys={false}
          onOpenAutoFocus={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => event.preventDefault()}
          // Escape belongs to the field, which has focus while the list is open, and closes the list there. Radix
          // would close it first, on the way down, and the field would then take the same Escape as its own: the
          // edit field would cancel the edit.
          onEscapeKeyDown={(event) => event.preventDefault()}
          onMouseDown={(event) => event.preventDefault()}
          onInteractOutside={(event) => {
            if (event.target instanceof Node && inputRef.current?.contains(event.target)) {
              event.preventDefault();
            }
          }}
        >
          <SuggestionList
            kind={suggestions.kind}
            items={suggestions.items}
            activeKey={suggestions.activeKey}
            onActiveKey={suggestions.setActiveKey}
            onIds={onIds}
            onPick={suggestions.pick}
          />
        </PopoverContent>
      )}
    </Popover>
  );
}
