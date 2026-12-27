import type { CustomStatus } from "@/types";
import { CustomStatusEmoji } from "./custom-status-emoji";
import { useCustomStatus } from "./use-custom-status";

// The status of a member where nothing can open a tooltip, such as in the suggestions for a mention: the emoji with text
// and end next to it, as far as there is room; a screen reader gets all of it.
export function CustomStatusNote({ status }: { status: CustomStatus | null }) {
  const view = useCustomStatus(status);
  if (view === null) {
    return null;
  }
  const { text, emoji, customEmoji } = view.status;
  return (
    <span
      className="flex min-w-0 flex-1 items-center gap-1"
      data-testid="custom-status"
      data-emoji={emoji}
      data-text={text}
    >
      <CustomStatusEmoji emoji={emoji} customEmoji={customEmoji} />
      <span aria-hidden="true" className="truncate text-caption text-muted">
        {[text, view.until].filter((part) => part !== null && part !== "").join(" · ")}
      </span>
      <span className="sr-only">{view.label}</span>
    </span>
  );
}
