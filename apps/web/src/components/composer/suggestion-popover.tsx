import { type ReactNode, useRef } from "react";
import { Popover, PopoverContent } from "@/components/ui/popover";
import { SuggestionList } from "./suggestion-list";
import { useRoomAbove } from "./use-room-above";
import type { OpenSuggestions } from "./use-suggestion-field";

interface SuggestionPopoverProps {
  suggestions: OpenSuggestions | null;
  // The field the list belongs to, the text area or the rich-text field.
  fieldElement: () => HTMLElement | null;
  onIds: (list: string | null, active: string | null) => void;
  side: "top" | "bottom";
  // In a narrow window the list rises from the field as a sheet over what is above it, the width of the field's
  // positioned container; otherwise it is a popover at the field.
  sheet?: boolean;
  // The field, with its text area or rich-text field inside a `PopoverAnchor`.
  children: ReactNode;
}

// The suggestion list next to a text field. Focus stays in the field, even on a click into the list, and the page's
// keyboard shortcuts keep working: the list only runs alongside.
export function SuggestionPopover({
  suggestions,
  fieldElement,
  onIds,
  side,
  sheet = false,
  children,
}: SuggestionPopoverProps) {
  const sheetRef = useRef<HTMLDivElement>(null);
  const list = suggestions !== null && (
    <SuggestionList
      kind={suggestions.kind}
      query={suggestions.query}
      spaceId={suggestions.spaceId}
      items={suggestions.items}
      activeKey={suggestions.activeKey}
      onActiveKey={suggestions.setActiveKey}
      onIds={onIds}
      onPick={suggestions.pick}
    />
  );
  useRoomAbove(sheetRef, sheet && list !== false);
  return (
    <>
      {sheet && list !== false && (
        <div
          ref={sheetRef}
          className="absolute inset-x-0 bottom-full z-10 flex max-h-(--room-above) flex-col rounded-t-surface border-t border-border bg-surface shadow-raised"
          data-closes-outside
          data-testid="suggestion-sheet"
        >
          {list}
        </div>
      )}
      <Popover
        open={suggestions !== null && !sheet}
        onOpenChange={(open) => {
          if (!open) {
            suggestions?.dismiss();
          }
        }}
      >
        {children}
        {!sheet && list !== false && (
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
              if (event.target instanceof Node && fieldElement()?.contains(event.target)) {
                event.preventDefault();
              }
            }}
          >
            {list}
          </PopoverContent>
        )}
      </Popover>
    </>
  );
}
