// Letters of a formula in another style: MathML in browsers knows only upright and slanted, so `\mathbb{R}` and
// `\mathcal{L}` become the characters Unicode has for them ("Mathematical Alphanumeric Symbols").

interface Alphabet {
  // The first of the 26 letters, of the ten digits and of the Greek letters, where the alphabet has them.
  upper: number;
  lower: number;
  digits?: number;
  greekUpper?: number;
  greekLower?: number;
  // Letters that Unicode had before the others and that are missing in the row.
  apart?: Readonly<Record<string, string>>;
}

const ALPHABETS: Readonly<Record<string, Alphabet>> = {
  bold: { upper: 0x1d400, lower: 0x1d41a, digits: 0x1d7ce, greekUpper: 0x1d6a8, greekLower: 0x1d6c2 },
  italic: { upper: 0x1d434, lower: 0x1d44e, greekUpper: 0x1d6e2, greekLower: 0x1d6fc, apart: { h: "ℎ" } },
  "bold-italic": { upper: 0x1d468, lower: 0x1d482, greekUpper: 0x1d71c, greekLower: 0x1d736 },
  script: {
    upper: 0x1d49c,
    lower: 0x1d4b6,
    apart: { B: "ℬ", E: "ℰ", F: "ℱ", H: "ℋ", I: "ℐ", L: "ℒ", M: "ℳ", R: "ℛ", e: "ℯ", g: "ℊ", o: "ℴ" },
  },
  fraktur: { upper: 0x1d504, lower: 0x1d51e, apart: { C: "ℭ", H: "ℌ", I: "ℑ", R: "ℜ", Z: "ℨ" } },
  "double-struck": {
    upper: 0x1d538,
    lower: 0x1d552,
    digits: 0x1d7d8,
    apart: { C: "ℂ", H: "ℍ", N: "ℕ", P: "ℙ", Q: "ℚ", R: "ℝ", Z: "ℤ" },
  },
  "sans-serif": { upper: 0x1d5a0, lower: 0x1d5ba, digits: 0x1d7e2 },
  "bold-sans-serif": {
    upper: 0x1d5d4,
    lower: 0x1d5ee,
    digits: 0x1d7ec,
    greekUpper: 0x1d756,
    greekLower: 0x1d770,
  },
  "sans-serif-italic": { upper: 0x1d608, lower: 0x1d622 },
  "sans-serif-bold-italic": { upper: 0x1d63c, lower: 0x1d656, greekUpper: 0x1d790, greekLower: 0x1d7aa },
  monospace: { upper: 0x1d670, lower: 0x1d68a, digits: 0x1d7f6 },
};

function styledLetter(letter: string, alphabet: Alphabet): string {
  const apart = alphabet.apart?.[letter];
  if (apart !== undefined) {
    return apart;
  }
  const code = letter.codePointAt(0) ?? 0;
  const within = (first: string, last: string, row: number | undefined): string | null =>
    row !== undefined && letter >= first && letter <= last
      ? String.fromCodePoint(row + code - (first.codePointAt(0) ?? 0))
      : null;
  return (
    within("A", "Z", alphabet.upper) ??
    within("a", "z", alphabet.lower) ??
    within("0", "9", alphabet.digits) ??
    within("Α", "Ω", alphabet.greekUpper) ??
    within("α", "ω", alphabet.greekLower) ??
    letter
  );
}

// The text in the style that MathML calls `variant`; whatever that style has no character for stays as it is.
export function styledLetters(text: string, variant: string): string {
  const alphabet = ALPHABETS[variant];
  return alphabet === undefined ? text : Array.from(text, (letter) => styledLetter(letter, alphabet)).join("");
}
