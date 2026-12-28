import type { FocusEvent, ReactNode } from "react";
import { cn } from "@/lib/utils";

// Where the pill can be with a mouse: at the row's top right, from 20 px above the row to its end. Without a mouse this
// is no box, and the pill lies in the row.
const TRACK =
  "contents pointer-fine:pointer-events-none pointer-fine:absolute pointer-fine:-top-5 pointer-fine:right-6 pointer-fine:bottom-0 pointer-fine:block pointer-fine:scroll-mt-1";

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

// From the keyboard, the whole message comes into view with its pill. The browser scrolls only to the button with the
// focus, and since the pill comes to meet it, that would leave the message itself out of view. The events of the menu
// arrive here too, although it is rendered elsewhere.
const SHOWS_MESSAGE = {
  onFocus: ({ currentTarget, target }: FocusEvent<HTMLElement>) => {
    if (currentTarget.contains(target) && target.matches(":focus-visible")) {
      currentTarget.scrollIntoView({ block: "nearest" });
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
    </div>
  );
}
