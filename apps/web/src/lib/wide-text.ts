// Browsers store a text in one byte per character, or in two if one of them is outside Latin-1, and compile a regular
// expression for each of the two on its own. For the rules of a language that takes longer than highlighting a block
// (src/lib/highlight-worker.ts), so it matters how a block is stored.
const WIDE = /[\u0100-\uffff]/;

// Whether a text needs two bytes per character.
export function isWide(text: string): boolean {
  return WIDE.test(text);
}

// The same text in one byte per character, if its characters allow it. A piece cut out of a message keeps the two bytes
// of the whole, such as a block after a sentence with an emoji. `JSON` would do as well, but not in an older WebKit.
export function narrowed(text: string): string {
  return isWide(text) ? text : String.fromCharCode(...Array.from(text, (character) => character.charCodeAt(0)));
}
