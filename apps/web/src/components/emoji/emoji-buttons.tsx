import type { KeyboardEvent } from "react";
import type { EmojiOption } from "@/lib/emoji";
import { cn } from "@/lib/utils";

const COLUMNS = { 6: "grid-cols-6", 8: "grid-cols-8" } as const;

interface EmojiButtonsProps {
  options: readonly EmojiOption[];
  columns: keyof typeof COLUMNS;
  // The one emoji of the picker that is in the Tab order, by its `id`.
  tabStop: string | null;
  onPick: (emoji: string) => void;
  onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => void;
  // The element that says how to get at the skin tones of an emoji that has some.
  tonedHintId?: string;
}

// A grid of emoji to pick from. A button says through `data-toned` that the emoji comes in skin tones; whoever shows the
// grid offers them (`useSkinVariants`).
export function EmojiButtons({ options, columns, tabStop, onPick, onKeyDown, tonedHintId }: EmojiButtonsProps) {
  return (
    <div className={cn("grid justify-items-center gap-1", COLUMNS[columns])}>
      {options.map((option) => (
        <button
          key={option.id}
          type="button"
          title={option.label}
          aria-label={option.label}
          aria-describedby={option.toned ? tonedHintId : undefined}
          tabIndex={option.id === tabStop ? 0 : -1}
          // A finger that stays on the emoji asks for its skin tones, not for the browser's text selection.
          className="flex size-8 items-center justify-center rounded-control text-title select-none hover:bg-surface-raised pointer-coarse:size-touch"
          onClick={() => onPick(option.emoji)}
          onKeyDown={onKeyDown}
          data-testid="emoji-option"
          data-emoji={option.emoji}
          data-id={option.id}
          data-toned={option.toned ? "" : undefined}
        >
          {option.emoji}
        </button>
      ))}
    </div>
  );
}
