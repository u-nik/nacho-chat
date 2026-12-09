import type { EmojiSkinTone } from "../types/index.ts";

// The settings in the order of Unicode, the neutral one first: the position is how the emoji data numbers the tones
// (1 to 5).
export const SKIN_TONES = [
  "none",
  "light",
  "medium_light",
  "medium",
  "medium_dark",
  "dark",
] as const satisfies readonly EmojiSkinTone[];

// The emoji that shows a tone in the picker's header: a raised hand.
export const SKIN_TONE_SAMPLES: Record<EmojiSkinTone, string> = {
  none: "✋",
  light: "✋🏻",
  medium_light: "✋🏼",
  medium: "✋🏽",
  medium_dark: "✋🏾",
  dark: "✋🏿",
};

// The setting an account carries. A pod of an earlier release does not name it, and a newer server may know more than
// this client: both count as the neutral one.
export function skinToneOf(account: { emojiSkinTone?: string }): EmojiSkinTone {
  return SKIN_TONES.find((tone) => tone === account.emojiSkinTone) ?? "none";
}

// A variant of an emoji in a skin tone, as the emoji data lists it.
export interface EmojiSkinRecord {
  emoji: string;
  label: string;
  // 1 to 5 from the lightest to the darkest; a list where the people shown differ.
  tone?: number | readonly number[];
  version: number;
}

// An entry of the emoji data (emojibase-data), as far as the picker needs it.
export interface EmojiRecord {
  emoji: string;
  label: string;
  tags?: readonly string[];
  // The group according to Unicode; missing for characters that are not an emoji on their own (regional indicators).
  group?: number;
  order?: number;
  // The emoji version the character came with.
  version: number;
  skins?: readonly EmojiSkinRecord[];
}

// An emoji as it is shown and inserted: on its own or in a skin tone.
export interface EmojiVariant {
  emoji: string;
  label: string;
}

export interface EmojiSkin extends EmojiVariant {
  tone: number | readonly number[];
}

export interface EmojiEntry extends EmojiVariant {
  group: EmojiGroup;
  // Name and keywords in lowercase, which the search goes by.
  terms: readonly string[];
  // The variants in skin tones, in Unicode order; empty for an emoji that has none.
  skins: readonly EmojiSkin[];
}

// The picker's groups in their order; group 2 are building blocks (skin tones, hair) that show nothing on their own.
export const EMOJI_GROUPS = [0, 1, 3, 4, 5, 6, 7, 8, 9] as const;
export type EmojiGroup = (typeof EMOJI_GROUPS)[number];

// The server recognizes an emoji by its structure and by the character classes of its Unicode version
// (apps/server/internal/validate). Whatever is newer, the server would reject, and most devices cannot show it yet
// anyway.
export const EMOJI_MAX_VERSION = 17;

function isGroup(group: number | undefined): group is EmojiGroup {
  return EMOJI_GROUPS.some((candidate) => candidate === group);
}

// What can be picked, in Unicode order, each with its variants in skin tones.
export function pickableEmoji(records: readonly EmojiRecord[]): EmojiEntry[] {
  const entries: (EmojiEntry & { order: number })[] = [];
  for (const record of records) {
    if (!isGroup(record.group) || record.version > EMOJI_MAX_VERSION) {
      continue;
    }
    entries.push({
      emoji: record.emoji,
      label: record.label,
      group: record.group,
      terms: [record.label, ...(record.tags ?? [])].map((term) => term.toLocaleLowerCase()),
      skins: (record.skins ?? []).flatMap(({ emoji, label, tone, version }) =>
        tone === undefined || version > EMOJI_MAX_VERSION ? [] : [{ emoji, label, tone }],
      ),
      order: record.order ?? Number.MAX_SAFE_INTEGER,
    });
  }
  return entries
    .sort((left, right) => left.order - right.order)
    .map(({ emoji, label, group, terms, skins }) => ({ emoji, label, group, terms, skins }));
}

// The emoji in the preferred skin tone: the variant in which everybody shown has it. An emoji without skin tones, or
// without this one, stays as it is.
export function inSkinTone(entry: EmojiEntry, tone: EmojiSkinTone): EmojiVariant {
  const number = SKIN_TONES.indexOf(tone);
  return (number > 0 ? entry.skins.find((skin) => skin.tone === number) : undefined) ?? entry;
}

// An emoji as the picker offers it.
export interface EmojiOption extends EmojiVariant {
  // What the picker recognizes the option by, whichever skin tone it shows: the emoji without one.
  id: string;
  // Whether a long press or a right click offers skin tones.
  toned: boolean;
}

// The emoji in the preferred skin tone, as the picker offers them.
export function emojiOptions(entries: readonly EmojiEntry[], tone: EmojiSkinTone): EmojiOption[] {
  return entries.map((entry) => {
    const { emoji, label } = inSkinTone(entry, tone);
    return { id: entry.emoji, emoji, label, toned: entry.skins.length > 0 };
  });
}

// What a long press or a right click on an emoji offers: the emoji itself and each of its skin tones.
export function skinVariants(entry: EmojiEntry): EmojiOption[] {
  return [entry, ...entry.skins].map(({ emoji, label }) => ({ id: emoji, emoji, label, toned: false }));
}

interface ArrowPress {
  key: string;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
}

// Where an arrow key leads from position `at` in a grid of `count` buttons with this many per row; null if the key is
// no arrow key or leads out of the grid. An arrow with Alt, Ctrl or the Command key is left alone: it may be a keyboard
// shortcut, such as a custom binding for the skin tones of the emoji that has focus.
export function arrowTarget(press: ArrowPress, at: number, count: number, columns: number): number | null {
  const steps: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -columns, ArrowDown: columns };
  const step = steps[press.key];
  if (step === undefined || at < 0 || press.altKey || press.ctrlKey || press.metaKey) {
    return null;
  }
  const target = at + step;
  return target >= 0 && target < count ? target : null;
}

// How well an emoji matches a word: the name starts with it, a keyword starts with it, it occurs somewhere; null: not
// at all.
function rank(entry: EmojiEntry, word: string): number | null {
  let best: number | null = null;
  entry.terms.forEach((term, index) => {
    const at = term.indexOf(word);
    if (at < 0) {
      return;
    }
    const score = at === 0 ? (index === 0 ? 0 : 1) : 2;
    best = best === null ? score : Math.min(best, score);
  });
  return best;
}

// The emoji that every word of the input matches, best first; none without input.
export function searchEmoji(entries: readonly EmojiEntry[], query: string, limit: number): EmojiEntry[] {
  const words = query.toLocaleLowerCase().split(/\s+/u).filter(Boolean);
  if (words.length === 0) {
    return [];
  }
  const found: { entry: EmojiEntry; score: number; index: number }[] = [];
  entries.forEach((entry, index) => {
    let score = 0;
    for (const word of words) {
      const ranked = rank(entry, word);
      if (ranked === null) {
        return;
      }
      score += ranked;
    }
    found.push({ entry, score, index });
  });
  return found
    .sort((left, right) => left.score - right.score || left.index - right.index)
    .slice(0, limit)
    .map((hit) => hit.entry);
}

export function emojiByGroup(entries: readonly EmojiEntry[]): { group: EmojiGroup; entries: EmojiEntry[] }[] {
  return EMOJI_GROUPS.map((group) => ({ group, entries: entries.filter((entry) => entry.group === group) })).filter(
    (section) => section.entries.length > 0,
  );
}
