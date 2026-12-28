import type { FocusEvent, ReactNode } from "react";
import { cn } from "@/lib/utils";

// Where the pill can be with a mouse: at the row's top right, from 20 px above the row to its end. Without a mouse this
// is no box, and the pill lies in the row.
const TRACK =
  "contents pointer-fine:pointer-events-none pointer-fine:absolute pointer-fine:-top-5 pointer-fine:right-6 pointer-fine:bottom-0 pointer-fine:block";

// Where the pill stands with room above the message, down to the end of a message of one line.
const HOME = "absolute top-0 hidden h-13 w-px scroll-mt-1 pointer-fine:block";

// A pill: with a mouse floating at the row's top right, half above it, but never cut off at the upper edge of the list
// (`actions-in-view`); without a mouse next to the text, without a shadow. On a phone only the bare menu button stays.
const PILL = cn(
  "flex shrink-0 gap-1 self-start rounded-surface border border-border bg-surface p-1",
  "actions-in-view pointer-fine:pointer-events-none pointer-fine:opacity-0 pointer-fine:shadow-raised",
  // It fades in and grows from its bottom right corner, and back (DESIGN.md, Focus and motion). While its menu is open
  // and closing (`data-closing`, until focus is back on the menu's button), it stays.
  "pointer-fine:origin-bottom-right motion-safe:pointer-fine:scale-97",
  "pointer-fine:group-hover:pointer-events-auto pointer-fine:group-hover:scale-100 pointer-fine:group-hover:opacity-100",
  "pointer-fine:group-focus-within:pointer-events-auto pointer-fine:group-focus-within:scale-100 pointer-fine:group-focus-within:opacity-100",
  "pointer-fine:has-[[data-state=open]]:pointer-events-auto pointer-fine:has-[[data-state=open]]:scale-100 pointer-fine:has-[[data-state=open]]:opacity-100",
  "pointer-fine:has-[[data-closing]]:pointer-events-auto pointer-fine:has-[[data-closing]]:scale-100 pointer-fine:has-[[data-closing]]:opacity-100",
  "max-md:pointer-coarse:absolute max-md:pointer-coarse:top-0 max-md:pointer-coarse:right-1 max-md:pointer-coarse:border-0 max-md:pointer-coarse:bg-transparent max-md:pointer-coarse:p-0",
);

// Tab leads to the message, not only to its buttons, which stay in view without it. Whoever closes a menu or a picker
// comes from nowhere (`relatedTarget`) and keeps the reading position. The events of the menu arrive here too.
const SHOWS_MESSAGE = {
  onFocus: ({ currentTarget, target, relatedTarget }: FocusEvent<HTMLElement>) => {
    const arrives = relatedTarget !== null && !currentTarget.contains(relatedTarget) && currentTarget.contains(target);
    if (arrives && target.matches(":focus-visible")) {
      currentTarget.lastElementChild?.scrollIntoView({ block: "nearest" });
    }
  },
};

// The buttons of a message, inside its row (`group`).
export function MessageActions({ children }: { children: ReactNode }) {
  return (
    <div className={TRACK} {...SHOWS_MESSAGE}>
      <div className={PILL} data-own-taps data-testid="message-actions">
        {children}
      </div>
      {/* Last: before the buttons, it would keep a double click beside the text from selecting a word. */}
      <span aria-hidden="true" className={HOME} />
    </div>
  );
}
