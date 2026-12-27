import { useQuery } from "@tanstack/react-query";
import { type KeyboardEvent, type ReactNode, useMemo, useRef, useState } from "react";
import { ErrorNote } from "@/components/layout/error-note";
import { useCoarsePointer } from "@/components/layout/use-coarse-pointer";
import { Input } from "@/components/ui/input";
import { EMOJI_COLUMNS, EMOJI_COLUMNS_COARSE } from "@/constants/chat";
import { LIMITS } from "@/constants/limits";
import { isComposing } from "@/lib/composer";
import { matchingCustomEmoji } from "@/lib/custom-emoji";
import { arrowTarget } from "@/lib/emoji";
import { customEmojiQueries } from "@/lib/queries/custom-emoji";
import { cn } from "@/lib/utils";
import { useMessages } from "@/messages";
import type { CustomEmoji } from "@/types";
import { CustomEmojiImage } from "./custom-emoji-image";

const COLUMNS = { 6: "grid-cols-6", 8: "grid-cols-8" } as const;

interface SpaceEmojiGridProps {
  spaceId: string;
  onPick: (emoji: CustomEmoji) => void;
  // As in EmojiGrid: on a touch screen the search field would open the on-screen keyboard over the grid.
  focusSearch: boolean;
}

interface SpaceEmojiOptionProps {
  emoji: CustomEmoji;
  inTabOrder: boolean;
  onPick: (emoji: CustomEmoji) => void;
  onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => void;
}

// One emoji of the grid. An animated one moves only under the pointer or with the focus: hundreds at once would not let
// anybody choose.
function SpaceEmojiOption({ emoji, inTabOrder, onPick, onKeyDown }: SpaceEmojiOptionProps) {
  const [pointed, setPointed] = useState(false);
  const [focused, setFocused] = useState(false);
  return (
    <button
      type="button"
      title={`:${emoji.name}:`}
      aria-label={`:${emoji.name}:`}
      tabIndex={inTabOrder ? 0 : -1}
      className="flex size-8 items-center justify-center rounded-control hover:bg-surface-raised pointer-coarse:size-touch"
      onClick={() => onPick(emoji)}
      onKeyDown={onKeyDown}
      onPointerEnter={() => setPointed(true)}
      onPointerLeave={() => setPointed(false)}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      data-testid="space-emoji-option"
      data-emoji-id={emoji.id}
      data-name={emoji.name}
    >
      <CustomEmojiImage emoji={emoji} size="picker" decorative moving={pointed || focused} />
    </button>
  );
}

// The emoji of the Space (specification 3.28) in the picker's tab "This space": a search across their names and the
// grid, by name. The arrow keys move through the grid; only one emoji is in the Tab order.
export function SpaceEmojiGrid({ spaceId, onPick, focusSearch }: SpaceEmojiGridProps) {
  const texts = useMessages().emoji.space;
  const columns = useCoarsePointer() ? EMOJI_COLUMNS_COARSE : EMOJI_COLUMNS;
  const list = useQuery(customEmojiQueries.list(spaceId));
  const [search, setSearch] = useState("");
  const gridRef = useRef<HTMLDivElement>(null);
  const all = list.data?.items;
  const found = useMemo(
    () => matchingCustomEmoji(all ?? [], search.trim().toLowerCase(), LIMITS.customEmojiPerSpace),
    [all, search],
  );
  const searching = search.trim() !== "";
  const first = found[0];

  const options = () => Array.from(gridRef.current?.querySelectorAll<HTMLButtonElement>("button[data-emoji-id]") ?? []);
  const move = (event: KeyboardEvent<HTMLButtonElement>) => {
    const buttons = options();
    const target = arrowTarget(event, buttons.indexOf(event.currentTarget), buttons.length, columns);
    if (target !== null) {
      event.preventDefault();
      buttons[target]?.focus();
    }
  };

  let content: ReactNode;
  if (all === undefined) {
    content = list.isError ? (
      <ErrorNote error={list.error} testId="space-emoji-error" />
    ) : (
      <p role="status" className="p-4 text-center text-label text-muted">
        {texts.loading}
      </p>
    );
  } else if (found.length === 0) {
    content = (
      <p role="status" className="p-4 text-center text-label text-muted" data-testid="space-emoji-none">
        {searching ? texts.none : texts.empty}
      </p>
    );
  } else {
    content = (
      <div className={cn("grid justify-items-center gap-1", COLUMNS[columns])}>
        {found.map((emoji) => (
          <SpaceEmojiOption
            key={emoji.id}
            emoji={emoji}
            inTabOrder={emoji.id === first?.id}
            onPick={onPick}
            onKeyDown={move}
          />
        ))}
      </div>
    );
  }

  return (
    <div className="flex flex-col" data-testid="space-emoji-grid">
      <div className="border-b border-border p-2">
        <Input
          type="search"
          value={search}
          autoFocus={focusSearch}
          autoComplete="off"
          aria-label={texts.search}
          placeholder={texts.search}
          onChange={(event) => setSearch(event.target.value)}
          onKeyDown={(event) => {
            if (isComposing(event.nativeEvent)) {
              return;
            }
            const modified = event.altKey || event.ctrlKey || event.metaKey;
            if (event.key === "Enter") {
              event.preventDefault();
              // As in the other tab: Enter takes the first match, and without a search nothing by accident.
              if (searching && first !== undefined && !modified) {
                onPick(first);
              }
            } else if (event.key === "ArrowDown" && !modified) {
              event.preventDefault();
              options()[0]?.focus();
            }
          }}
          data-testid="space-emoji-search"
        />
      </div>
      <div ref={gridRef} className="max-h-72 overflow-y-auto p-2" data-testid="space-emoji-options">
        {content}
      </div>
    </div>
  );
}
