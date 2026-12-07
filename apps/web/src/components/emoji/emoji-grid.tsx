import { useSuspenseQuery } from "@tanstack/react-query";
import { type KeyboardEvent, useId, useMemo, useRef, useState } from "react";
import { Input } from "@/components/ui/input";
import { EMOJI_SEARCH_RESULTS } from "@/constants/chat";
import { isComposing } from "@/lib/composer";
import { type EmojiEntry, emojiByGroup, searchEmoji } from "@/lib/emoji";
import { emojiQueries } from "@/lib/queries/emoji";
import { useLocale, useMessages } from "@/messages";

const COLUMNS = 8;
const STEPS: Record<string, number> = {
  ArrowLeft: -1,
  ArrowRight: 1,
  ArrowUp: -COLUMNS,
  ArrowDown: COLUMNS,
};

interface EmojiButtonsProps {
  entries: readonly EmojiEntry[];
  // Das eine Emoji der Auswahl, das in der Reihenfolge der Tab-Taste steht.
  tabStop: string | null;
  onPick: (emoji: string) => void;
  onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => void;
}

function EmojiButtons({ entries, tabStop, onPick, onKeyDown }: EmojiButtonsProps) {
  return (
    <div className="grid grid-cols-8 gap-1">
      {entries.map((entry) => (
        <button
          key={entry.emoji}
          type="button"
          title={entry.label}
          aria-label={entry.label}
          tabIndex={entry.emoji === tabStop ? 0 : -1}
          className="flex size-8 items-center justify-center rounded-control text-title hover:bg-surface-raised"
          onClick={() => onPick(entry.emoji)}
          onKeyDown={onKeyDown}
          data-testid="emoji-option"
          data-emoji={entry.emoji}
        >
          {entry.emoji}
        </button>
      ))}
    </div>
  );
}

// Die Emoji zum Auswählen: oben die Suche über Namen und Stichwörter, darunter alle nach Gruppen. Die Pfeiltasten gehen durch das Raster; in der Reihenfolge der Tab-Taste steht nur ein Emoji.
export function EmojiGrid({ onPick }: { onPick: (emoji: string) => void }) {
  const texts = useMessages().emoji;
  const locale = useLocale();
  const { data: entries } = useSuspenseQuery(emojiQueries.all(locale));
  const [search, setSearch] = useState("");
  const gridRef = useRef<HTMLDivElement>(null);
  const headingId = useId();
  const sections = useMemo(() => emojiByGroup(entries), [entries]);
  const found = useMemo(() => searchEmoji(entries, search, EMOJI_SEARCH_RESULTS), [entries, search]);
  const searching = search.trim() !== "";
  const first = searching ? found[0] : sections[0]?.entries[0];

  const options = () => Array.from(gridRef.current?.querySelectorAll<HTMLButtonElement>("button[data-emoji]") ?? []);

  const move = (event: KeyboardEvent<HTMLButtonElement>) => {
    const step = STEPS[event.key];
    if (step === undefined) {
      return;
    }
    const all = options();
    const at = all.indexOf(event.currentTarget);
    const target = all[at + step];
    if (at >= 0 && target !== undefined) {
      event.preventDefault();
      target.focus();
    }
  };

  return (
    <div className="flex flex-col" data-testid="emoji-grid">
      <div className="border-b border-border p-2">
        <Input
          type="search"
          value={search}
          autoFocus
          autoComplete="off"
          aria-label={texts.search}
          placeholder={texts.search}
          onChange={(event) => setSearch(event.target.value)}
          onKeyDown={(event) => {
            // Enter bestätigt während einer Komposition (IME) deren Auswahl und wählt kein Emoji.
            if (isComposing(event.nativeEvent)) {
              return;
            }
            if (event.key === "Enter") {
              event.preventDefault();
              // Enter nimmt den ersten Treffer; ohne Suche wählt es nichts aus Versehen.
              if (searching && first !== undefined) {
                onPick(first.emoji);
              }
            } else if (event.key === "ArrowDown") {
              event.preventDefault();
              options()[0]?.focus();
            }
          }}
          data-testid="emoji-search"
        />
      </div>
      <div ref={gridRef} className="flex max-h-72 flex-col gap-3 overflow-y-auto p-2" data-testid="emoji-options">
        {searching ? (
          found.length === 0 ? (
            <p role="status" className="p-4 text-center text-label text-muted" data-testid="emoji-none">
              {texts.none}
            </p>
          ) : (
            <EmojiButtons entries={found} tabStop={first?.emoji ?? null} onPick={onPick} onKeyDown={move} />
          )
        ) : (
          sections.map((section) => (
            <section
              key={section.group}
              aria-labelledby={`${headingId}-${section.group}`}
              className="flex flex-col gap-1"
            >
              <h3 id={`${headingId}-${section.group}`} className="px-1 text-caption text-muted">
                {texts.groups[section.group]}
              </h3>
              <EmojiButtons entries={section.entries} tabStop={first?.emoji ?? null} onPick={onPick} onKeyDown={move} />
            </section>
          ))
        )}
      </div>
    </div>
  );
}
