// Ein Eintrag der Emoji-Daten (emojibase-data), soweit die Auswahl ihn braucht.
export interface EmojiRecord {
  emoji: string;
  label: string;
  tags?: readonly string[];
  // Die Gruppe nach Unicode; fehlt bei Zeichen, die für sich kein Emoji sind (regionale Indikatoren).
  group?: number;
  order?: number;
  // Die Emoji-Version, mit der das Zeichen kam.
  version: number;
}

export interface EmojiEntry {
  emoji: string;
  label: string;
  group: EmojiGroup;
  // Name und Stichwörter in Kleinbuchstaben, wonach die Suche geht.
  terms: readonly string[];
}

// Die Gruppen der Auswahl in ihrer Reihenfolge; Gruppe 2 sind Bausteine (Hautfarben, Haare), die für sich nichts zeigen.
export const EMOJI_GROUPS = [0, 1, 3, 4, 5, 6, 7, 8, 9] as const;
export type EmojiGroup = (typeof EMOJI_GROUPS)[number];

// Der Server erkennt ein Emoji an seinem Aufbau und an den Zeichenklassen seines Unicode-Stands (apps/server/internal/validate). Was neuer ist, lehnte er ab und zeigen die meisten Geräte ohnehin noch nicht.
export const EMOJI_MAX_VERSION = 17;

function isGroup(group: number | undefined): group is EmojiGroup {
  return EMOJI_GROUPS.some((candidate) => candidate === group);
}

// Was sich auswählen lässt, in der Reihenfolge von Unicode. Varianten der Hautfarbe bietet die Auswahl nicht an.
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

// Wie gut ein Emoji zu einem Wort passt: der Name beginnt damit, ein Stichwort beginnt damit, irgendwo kommt es vor; null: gar nicht.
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

// Die Emoji, zu denen jedes Wort der Eingabe passt, die besten zuerst; ohne Eingabe keine.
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
