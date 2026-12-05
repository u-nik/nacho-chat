const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;
// Bildzeichen, Flaggen (zwei Regionalzeichen) und Tastenkappen (Ziffer mit U+20E3).
const EMOJI = /\p{Extended_Pictographic}|\p{Regional_Indicator}|⃣/u;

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

// Genau ein sichtbares Zeichen, und das ist ein Emoji: auch zusammengesetzte wie 👩‍💻 oder 🇩🇪.
export function isSingleEmoji(value: string): boolean {
  const segments = [...graphemes.segment(value)];
  const only = segments[0];
  return segments.length === 1 && only !== undefined && EMOJI.test(only.segment);
}
