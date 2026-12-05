const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;
// Leerraum, wie ihn der Server am Rand eines Werts entfernt (Unicode White_Space); `trim()` weicht bei U+0085 und U+FEFF ab.
const EDGE_SPACE = /^\p{White_Space}+|\p{White_Space}+$/gu;

export function trimSpace(value: string): string {
  return value.replace(EDGE_SPACE, "");
}

// Längen zählen wie im Server in Zeichen (Codepoints), nicht in den Einheiten von `length`.
export function lengthOf(value: string): number {
  return [...value].length;
}

function firstLetter(word: string): string {
  for (const { segment } of graphemes.segment(word)) {
    if (LETTER_OR_DIGIT.test(segment)) {
      return segment;
    }
  }
  return "";
}

// Anfangsbuchstaben des ersten und letzten Worts; leer, wenn der Name keinen Buchstaben enthält.
export function initials(name: string): string {
  const words = name.split(/\s+/).filter((word) => LETTER_OR_DIGIT.test(word));
  const first = words[0];
  if (first === undefined) {
    return "";
  }
  const last = words.length > 1 ? words[words.length - 1] : undefined;
  return (firstLetter(first) + (last === undefined ? "" : firstLetter(last))).toLocaleUpperCase();
}
