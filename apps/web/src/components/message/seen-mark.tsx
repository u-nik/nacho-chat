import { Check, Eye } from "lucide-react";
import type { SeenMark as SeenMarkKind } from "@/lib/seen";
import { useMessages } from "@/messages";

// The mark at the right edge of one's own direct message (docs/specification.md 3.13), on its last line: beside the
// actions, on a phone in front of the menu button. It lies in space its row keeps free, so that nothing moves when it
// comes or changes, and it says so to nobody by itself.
export function SeenMark({ kind }: { kind: Exclude<SeenMarkKind, "none"> }) {
  const text = useMessages().message.seen[kind];
  const Icon = kind === "sent" ? Check : Eye;
  return (
    <span
      className="absolute right-1 bottom-2 text-muted max-md:pointer-coarse:right-12"
      title={text}
      data-testid="message-seen-mark"
      data-kind={kind}
    >
      <Icon aria-hidden="true" className="size-4" />
      <span className="sr-only">{text}</span>
    </span>
  );
}
