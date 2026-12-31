import { type ComponentProps, useRef } from "react";
import { useMessages } from "@/messages";
import { useOverflow } from "./use-overflow";

// A table in a message's text. One that is wider than the message scrolls within it, also with the arrow keys once it
// has the focus. A long word does not break in it: that would make columns of single letters.
export function MessageTable({ children }: ComponentProps<"table">) {
  const messages = useMessages();
  const ref = useRef<HTMLDivElement>(null);
  const overflows = useOverflow(ref);
  return (
    <div
      ref={ref}
      className="max-w-full self-start overflow-x-auto rounded-control border border-border"
      data-testid="message-table"
      {...(overflows ? { role: "region", tabIndex: 0, "aria-label": messages.message.table } : {})}
    >
      <table className="break-words [&_thead]:bg-surface-raised">{children}</table>
    </div>
  );
}
