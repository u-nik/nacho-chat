const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;
// Whitespace as the server removes it at the edges of a value (Unicode White_Space); `trim()` differs for U+0085 and
// U+FEFF.
const EDGE_SPACE = /^\p{White_Space}+|\p{White_Space}+$/gu;

export function trimSpace(value: string): string {
  return value.replace(EDGE_SPACE, "");
}

const LINE_END = /\r\n?/g;
const TRAILING_SPACE = /\p{White_Space}+$/u;
const LEADING_BLANK_LINES = /^(?:\p{White_Space}*\n)+/u;

// Multi-line text as the server stores and counts it (apps/server/internal/validate, Text): line endings as a single
// line feed, without blank lines before it and without whitespace after it. The indentation of the first line stays.
export function storedText(value: string): string {
  return value.replace(LINE_END, "\n").replace(TRAILING_SPACE, "").replace(LEADING_BLANK_LINES, "");
}

// Lengths count in characters (code points) as in the server, not in the units of `length`.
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

// Initials of the first and last word, or of the first only; empty if the name contains no letter.
export function initials(name: string, count: 1 | 2 = 2): string {
  const words = name.split(/\s+/).filter((word) => LETTER_OR_DIGIT.test(word));
  const first = words[0];
  if (first === undefined) {
    return "";
  }
  const last = words.length > 1 && count === 2 ? words[words.length - 1] : undefined;
  return (firstLetter(first) + (last === undefined ? "" : firstLetter(last))).toLocaleUpperCase();
}
