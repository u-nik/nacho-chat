import { useHotkey } from "@tanstack/react-hotkeys";
import { useSuspenseQuery } from "@tanstack/react-query";
import { type KeyboardEvent, useId, useMemo, useRef, useState } from "react";
import { useHotkeyLabel } from "@/components/hotkeys/use-hotkey-label";
import { useCoarsePointer } from "@/components/layout/use-coarse-pointer";
import { Input } from "@/components/ui/input";
import { EMOJI_COLUMNS, EMOJI_COLUMNS_COARSE, EMOJI_SEARCH_RESULTS } from "@/constants/chat";
import { HOTKEYS } from "@/constants/hotkeys";
import { isComposing } from "@/lib/composer";
import { arrowTarget, emojiByGroup, emojiOptions, searchEmoji } from "@/lib/emoji";
import { emojiQueries } from "@/lib/queries/emoji";
import { useLocale, useMessages } from "@/messages";
import { EmojiButtons } from "./emoji-buttons";
import { EmojiVariants } from "./emoji-variants";
import { SkinToneMenu } from "./skin-tone-menu";
import { useEmojiSkinTone } from "./use-emoji-skin-tone";
import { useSkinVariants } from "./use-skin-variants";

interface EmojiGridProps {
  onPick: (emoji: string) => void;
  // The search field takes focus on opening; on a touch screen that would open the on-screen keyboard over the grid.
  focusSearch: boolean;
}

// The emoji to choose from: at the top the search across names and keywords and the preferred skin tone, below it all
// of them by group, each in that tone. The arrow keys move through the grid; only one emoji is in the Tab order. A long
// press, a right click or the keyboard shortcut offers the other skin tones of an emoji.
export function EmojiGrid({ onPick, focusSearch }: EmojiGridProps) {
  const texts = useMessages().emoji;
  const columns = useCoarsePointer() ? EMOJI_COLUMNS_COARSE : EMOJI_COLUMNS;
  const locale = useLocale();
  const { data: entries } = useSuspenseQuery(emojiQueries.all(locale));
  const { tone, choose, pending } = useEmojiSkinTone();
  const variants = useSkinVariants(entries);
  const [search, setSearch] = useState("");
  const gridRef = useRef<HTMLDivElement>(null);
  const headingId = useId();
  const tonedHintId = useId();
  const tonesKeys = useHotkeyLabel("emoji.skinTones", true);
  useHotkey(HOTKEYS["emoji.skinTones"], (event) => {
    // A key that is held down opens the tones once.
    if (!event.repeat) {
      variants.open(document.activeElement);
    }
  });
  const sections = useMemo(
    () =>
      emojiByGroup(entries).map((section) => ({ group: section.group, options: emojiOptions(section.entries, tone) })),
    [entries, tone],
  );
  const found = useMemo(
    () => emojiOptions(searchEmoji(entries, search, EMOJI_SEARCH_RESULTS), tone),
    [entries, search, tone],
  );
  const searching = search.trim() !== "";
  const first = searching ? found[0] : sections[0]?.options[0];

  const options = () => Array.from(gridRef.current?.querySelectorAll<HTMLButtonElement>("button[data-emoji]") ?? []);

  const move = (event: KeyboardEvent<HTMLButtonElement>) => {
    const all = options();
    const target = arrowTarget(event, all.indexOf(event.currentTarget), all.length, columns);
    if (target !== null) {
      event.preventDefault();
      all[target]?.focus();
    }
  };

  return (
    <div className="flex flex-col" data-testid="emoji-grid">
      <div className="flex items-center gap-2 border-b border-border p-2">
        <Input
          type="search"
          value={search}
          autoFocus={focusSearch}
          autoComplete="off"
          aria-label={texts.search}
          placeholder={texts.search}
          onChange={(event) => setSearch(event.target.value)}
          onKeyDown={(event) => {
            // During a composition (IME), Enter confirms its selection and does not choose an emoji.
            if (isComposing(event.nativeEvent)) {
              return;
            }
            // A key with a modifier may be a keyboard shortcut, such as the one for the skin tones of the emoji that
            // has focus: it neither picks nor moves.
            const modified = event.altKey || event.ctrlKey || event.metaKey;
            if (event.key === "Enter") {
              event.preventDefault();
              // Enter takes the first match; without a search it does not choose anything by accident.
              if (searching && first !== undefined && !modified) {
                onPick(first.emoji);
              }
            } else if (event.key === "ArrowDown" && !modified) {
              event.preventDefault();
              options()[0]?.focus();
            }
          }}
          data-testid="emoji-search"
        />
        <SkinToneMenu tone={tone} pending={pending} onChoose={choose} />
      </div>
      <p id={tonedHintId} className="sr-only">
        {tonesKeys === null ? texts.skinTone.hint : texts.skinTone.hintWithKeys({ keys: tonesKeys })}
      </p>
      <div
        ref={gridRef}
        className="flex max-h-72 flex-col gap-3 overflow-y-auto p-2"
        {...variants.handlers}
        data-testid="emoji-options"
      >
        {searching ? (
          found.length === 0 ? (
            <p role="status" className="p-4 text-center text-label text-muted" data-testid="emoji-none">
              {texts.none}
            </p>
          ) : (
            <EmojiButtons
              options={found}
              columns={columns}
              tabStop={first?.id ?? null}
              onPick={onPick}
              onKeyDown={move}
              tonedHintId={tonedHintId}
            />
          )
        ) : (
          sections.map((section) => (
            <section
              key={section.group}
              aria-labelledby={`${headingId}-${section.group}`}
              className="flex flex-col gap-1"
            >
              <h3 id={`${headingId}-${section.group}`} className="px-1 text-caption text-muted">
                {texts.groups[`group${section.group}`]}
              </h3>
              <EmojiButtons
                options={section.options}
                columns={columns}
                tabStop={first?.id ?? null}
                onPick={onPick}
                onKeyDown={move}
                tonedHintId={tonedHintId}
              />
            </section>
          ))
        )}
      </div>
      <EmojiVariants offer={variants.offer} onPick={onPick} onClose={variants.close} />
    </div>
  );
}
