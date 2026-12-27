import { LIMITS } from "../constants/limits.ts";
import { lengthOf } from "./text.ts";

// Keywords (specification 3.14): the words whose use in a message notifies the person. What a word is and which text of
// a message counts, the server decides the same way (apps/server/internal/chat/keywords.go); both are tested with the
// cases in testdata/keywords.json there. Where the words are in a message, keywordMarker in markdown.ts looks.

// Letters and digits with the marks that belong to them, so that an umlaut typed as two characters stays in its word.
const WORD = /[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu;

// An address that is in the text itself: a link without markup, as GitHub's Markdown recognizes it, and an email
// address. Each starts where nothing of it can come before, which keeps the search linear.
const ADDRESS =
  /(?<![A-Za-z])https?:\/\/[\p{L}\p{N}_-][^\s<]*|(?<![^\s\p{P}\p{S}])www\.[\p{L}\p{N}_-][^\s<]*|(?<![\p{L}\p{N}._%+-])[\p{L}\p{N}._%+-]+@[\p{L}\p{N}_-]+(?:\.[\p{L}\p{N}_-]+)+/giu;

export interface SpokenWord {
  // In the form in which words are compared.
  said: string;
  start: number;
  end: number;
}

// Composed, and without regard to case letter by letter, as the server does it: "Σ", "σ" and "ς" are one letter, "İ" is
// an "i" and nothing more, and "ß" stays apart from "ss".
function compared(word: string): string {
  return [...word.normalize("NFC")].map(folded).join("");
}

// The way over the upper case finds the letters that share one ("ς" and "σ"). Of all letters, only "ı" would end as
// another one, the "i", because both have the upper case "I".
function folded(letter: string): string {
  if (letter === "ı") {
    return letter;
  }
  const lower = [...letter.toLowerCase()][0] ?? letter;
  const upper = lower.toUpperCase();
  const again = upper.toLowerCase();
  return [...upper].length === 1 && [...again].length === 1 ? again : lower;
}

function wordsBetween(text: string, start: number, end: number): SpokenWord[] {
  return [...text.slice(start, end).matchAll(WORD)].map((found) => ({
    said: compared(found[0]),
    start: start + found.index,
    end: start + found.index + found[0].length,
  }));
}

// The words of a piece of text in rows: an address ends one, the words after it begin the next.
export function wordRows(text: string): SpokenWord[][] {
  const rows: SpokenWord[][] = [];
  let at = 0;
  for (const address of text.matchAll(ADDRESS)) {
    rows.push(wordsBetween(text, at, address.index));
    at = address.index + address[0].length;
  }
  rows.push(wordsBetween(text, at, text.length));
  return rows;
}

// What a message is compared with: the words of each keyword, joined by a space.
export type KeywordSet = ReadonlySet<string>;

export const NO_KEYWORDS: KeywordSet = new Set();

export function keywordSet(keywords: readonly string[]): KeywordSet {
  return keywords.length === 0 ? NO_KEYWORDS : new Set(keywords.map(normalized).filter((keyword) => keyword !== ""));
}

function normalized(keyword: string): string {
  return wordsBetween(keyword, 0, keyword.length)
    .map((word) => word.said)
    .join(" ");
}

// Which words of a row belong to a keyword: from the first to the last of each place where one is.
export function keywordPlaces(row: readonly SpokenWord[], keywords: KeywordSet): { from: number; to: number }[] {
  const places: { from: number; to: number }[] = [];
  for (let from = 0; from < row.length; from += 1) {
    // The longest first: "release notes" covers "release".
    for (let to = Math.min(row.length, from + LIMITS.keywordWords) - 1; to >= from; to -= 1) {
      const phrase = row.slice(from, to + 1).map((word) => word.said);
      if (keywords.has(phrase.join(" "))) {
        places.push({ from, to });
        break;
      }
    }
  }
  return places;
}

// The field of the form: one keyword per line. A comma parts them as well: people list words that way, and within a
// keyword it would say nothing, because only words are compared.
export function keywordsAsText(keywords: readonly string[]): string {
  return keywords.join("\n");
}

const SEPARATOR = /[\n\r,]/;
const SPACE = /\p{White_Space}+/gu;

function entriesOf(text: string): string[] {
  return text
    .split(SEPARATOR)
    .map((entry) => entry.replace(SPACE, " ").trim())
    .filter((entry) => entry !== "");
}

// Which rule a keyword breaks: the server's (LIMITS), told apart further than its error codes do.
export type KeywordProblem = "too_short" | "too_long" | "no_word" | "too_many_words" | "refused";

export interface KeywordEntries {
  // What is saved: of entries that match the same, the first.
  keywords: string[];
  // The entries that break a rule, each as it was typed.
  problems: { entry: string; problem: KeywordProblem }[];
  tooMany: boolean;
}

function problemOf(entry: string, words: string): KeywordProblem | null {
  const length = lengthOf(entry);
  // Some letters are two characters in the form in which words are compared.
  if (length > LIMITS.keywordLength || lengthOf(words) > LIMITS.keywordLength) {
    return "too_long";
  }
  if (words === "") {
    return "no_word";
  }
  // "C++" is compared as "c", which any single "c" would be.
  if (length < LIMITS.keywordMinLength || lengthOf(words) < LIMITS.keywordMinLength) {
    return "too_short";
  }
  return words.split(" ").length > LIMITS.keywordWords ? "too_many_words" : null;
}

// What the field holds, entry by entry.
export function readKeywords(text: string): KeywordEntries {
  const keywords = new Map<string, string>();
  const problems: KeywordEntries["problems"] = [];
  for (const entry of entriesOf(text)) {
    const words = normalized(entry);
    const problem = problemOf(entry, words);
    if (problem !== null) {
      problems.push({ entry, problem });
    } else if (!keywords.has(words)) {
      keywords.set(words, entry);
    }
  }
  return {
    keywords: [...keywords.values()],
    problems,
    tooMany: keywords.size > LIMITS.keywordsPerMember,
  };
}

const REFUSED_ENTRY = /^keywords\[(\d+)\]$/;

// The entries the server refused although they pass here (a newer or older release has other limits); null if its error
// is not about them.
export function refusedKeywords(
  errors: readonly { field: string; code: string }[],
  sent: readonly string[],
): KeywordEntries | null {
  const problems = errors.flatMap(({ field }): KeywordEntries["problems"] => {
    const entry = sent[Number(REFUSED_ENTRY.exec(field)?.[1])];
    return entry === undefined ? [] : [{ entry, problem: "refused" }];
  });
  const tooMany = errors.some(({ field, code }) => field === "keywords" && code === "too_long");
  return problems.length > 0 || tooMany ? { keywords: [], problems, tooMany } : null;
}
