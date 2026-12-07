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
}

export interface EmojiEntry {
  emoji: string;
  label: string;
  group: EmojiGroup;
  // Name and keywords in lowercase, which the search goes by.
  terms: readonly string[];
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

// What can be picked, in Unicode order. The picker does not offer skin tone variants.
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
      order: record.order ?? Number.MAX_SAFE_INTEGER,
    });
  }
  return entries
    .sort((left, right) => left.order - right.order)
    .map(({ emoji, label, group, terms }) => ({ emoji, label, group, terms }));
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
