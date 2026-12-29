import type { components } from "./api/schema";
import { type CodeRange, codeRanges } from "./markdown-syntax.ts";

type CustomEmojiList = components["schemas"]["CustomEmojiList"];
type CustomEmoji = components["schemas"]["CustomEmoji"];

type CodeOf = (text: string) => readonly CodeRange[];

// An emoji of the Space (specification 3.28) is a token in the stored text and a reaction: `<:emojiId>`. The composer
// shows and takes its name between colons, `:name:`; this file translates in both directions and holds the rules for a
// name, as the server checks it (`checkEmojiName` in apps/server/internal/spaces).

const ID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
// As the source of a pattern, for whoever looks for it among other things (large-emoji.ts).
export const CUSTOM_EMOJI_TOKEN = `<:(${ID})>`;
const TOKEN = new RegExp(`^${CUSTOM_EMOJI_TOKEN}$`);
const TOKENS = new RegExp(CUSTOM_EMOJI_TOKEN, "g");
// A name between colons, as far as it could be one: lowercase letters, digits, `-` and `_`.
const COLON_NAME = /:([a-z0-9_-]+)(?=:)/g;
const WORD = /[\p{L}\p{N}]/u;
const NAME_CHARS = /^[a-z0-9_-]+$/;
// The start of an address without a scheme, also as the rich-text field may spell it (write.ts: its dot escaped, its
// first letter as a character reference): a message links it all the same.
const WWW = /(?:^|[\W_])(?:w|&#(?:119|87);)ww\\?\./iu;

export const EMOJI_NAME_MIN_LENGTH = 2;

// Whether animated emoji move, on all of the person's devices (client setting, specification 3.28): unless the account
// keeps `false` there.
export const ANIMATED_EMOJI_SETTING = "animated-emoji";

export function playsAnimatedEmoji(value: unknown): boolean {
  return value !== false;
}

export interface EmojiNamed {
  id: string;
  name: string;
}

// An emoji with its pictures, as the Space's list and a message (Message.customEmoji) name it.
export type EmojiPicture = Pick<components["schemas"]["CustomEmojiRef"], "id" | "name" | "imageUrl" | "animationUrl">;

// Whether a name between colons that starts at `index` stands on its own: not right behind a letter or a digit (a time of
// day) or a slash, and not in an address, whose link it would break: a word with `://`, or with `www.` at its start or
// behind a sign.
export function emojiStandsAlone(text: string, index: number): boolean {
  const before = text[index - 1] ?? "";
  if (WORD.test(before) || before === "/") {
    return false;
  }
  // Back to the last whitespace, once: the composer asks on every keystroke, also behind a long line. An address with
  // `www.` ends only at the spaces of ASCII, as the message links it: a no-break space goes on with it.
  let start = index;
  while (start > 0 && !/[ \t\r\n]/u.test(text[start - 1] ?? "")) {
    start -= 1;
  }
  const word = text.slice(start, index);
  return !/:\/\/\S*$/u.test(word) && !WWW.test(word);
}

// Whether the name of an emoji inserted at `at` needs a space in front to stand on its own, as encodeCustomEmoji wants
// it.
export function needsSpaceBefore(text: string, at: number): boolean {
  return !emojiStandsAlone(text, at);
}

export function customEmojiToken(id: string): string {
  return `<:${id}>`;
}

// The emoji a reaction names, if it is the token of one; null for a Unicode emoji.
export function customEmojiIdOf(emoji: string): string | null {
  return TOKEN.exec(emoji)?.[1] ?? null;
}

// What a reaction is called for a screen reader and in a list: an emoji of the Space by its name, `:name:`; a Unicode
// emoji, and a token the message names no emoji for, as it is.
export function reactionLabel(emoji: string, customEmoji: readonly EmojiNamed[] = []): string {
  const id = customEmojiIdOf(emoji);
  const known = id === null ? undefined : customEmoji.find((entry) => entry.id === id);
  return known === undefined ? emoji : emojiText(known.name);
}

// The emoji a stored text names, each once, in order.
export function customEmojiIn(text: string): string[] {
  const ids: string[] = [];
  for (const match of text.matchAll(TOKENS)) {
    const id = match[1];
    if (id !== undefined && !ids.includes(id)) {
      ids.push(id);
    }
  }
  return ids;
}

// The emoji of the list a stored text uses: what a message shows until the server names them.
export function usedCustomEmoji<T extends EmojiNamed>(text: string, emoji: readonly T[]): T[] {
  return customEmojiIn(text).flatMap((id) => emoji.filter((entry) => entry.id === id));
}

// The name of an emoji in a text: it goes from `at` over its two colons.
export interface EmojiAt {
  at: number;
  name: string;
}

export interface EmojiPlace extends EmojiAt {
  id: string;
}

export function emojiText(name: string): string {
  return `:${name}:`;
}

// The names between colons that `counts` accepts, from front to back. The closing colon belongs to a name that counts;
// after any other word it may open the next name.
export function colonNames(text: string, counts: (name: string, at: number) => boolean): EmojiAt[] {
  const names: EmojiAt[] = [];
  const colonName = new RegExp(COLON_NAME);
  for (let match = colonName.exec(text); match !== null; match = colonName.exec(text)) {
    const name = match[1] ?? "";
    if (counts(name, match.index)) {
      names.push({ at: match.index, name });
      colonName.lastIndex = match.index + emojiText(name).length;
    }
  }
  return names;
}

// Where `:name:` goes out as the token of the Space's emoji of that name: where it stands on its own (emojiStandsAlone)
// and not in code, where what was typed goes out. A name no emoji has stays as typed. The rich-text field shows the
// picture in exactly these places (mentions.ts, `emojiPlaces`).
export function customEmojiPlaces(
  text: string,
  emoji: readonly EmojiNamed[],
  codeOf: CodeOf = codeRanges,
): EmojiPlace[] {
  if (emoji.length === 0 || !text.includes(":")) {
    return [];
  }
  const byName = new Map(emoji.map((entry) => [entry.name, entry.id]));
  let code: readonly CodeRange[] | null = null;
  const inCode = (index: number) => {
    code ??= codeOf(text);
    return code.some(([start, end]) => start <= index && index < end);
  };
  return colonNames(text, (name, at) => byName.has(name) && emojiStandsAlone(text, at) && !inCode(at)).map((place) => ({
    ...place,
    id: byName.get(place.name) ?? "",
  }));
}

// Turns `:name:` into the token of the Space's emoji of that name, where it goes out as one (`customEmojiPlaces`).
export function encodeCustomEmoji(text: string, emoji: readonly EmojiNamed[], codeOf: CodeOf = codeRanges): string {
  let encoded = "";
  let end = 0;
  for (const place of customEmojiPlaces(text, emoji, codeOf)) {
    encoded += text.slice(end, place.at) + customEmojiToken(place.id);
    end = place.at + emojiText(place.name).length;
  }
  return encoded + text.slice(end);
}

// What is wrong with the name of a new emoji, with the code of the server's field error; null if nothing is.
export function emojiNameProblem(
  name: string,
  maxLength: number,
): "required" | "invalid" | "too_short" | "too_long" | null {
  const length = [...name].length;
  if (length === 0) {
    return "required";
  }
  if (!NAME_CHARS.test(name)) {
    return "invalid";
  }
  if (length < EMOJI_NAME_MIN_LENGTH) {
    return "too_short";
  }
  return length > maxLength ? "too_long" : null;
}

// A name to start with, from the name of the file: what is left of it in the letters a name takes.
export function emojiNameFromFile(fileName: string, maxLength: number): string {
  const base = fileName.replace(/\.[^.]*$/u, "").toLowerCase();
  return base
    .replace(/[^a-z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, maxLength);
}

// The emoji of the Space whose name contains what was typed: a name that starts with it first, then by name.
export function matchingCustomEmoji<T extends EmojiNamed>(emoji: readonly T[], query: string, limit: number): T[] {
  const wanted = query.toLowerCase();
  const starts = (entry: T) => (entry.name.startsWith(wanted) ? 0 : 1);
  return emoji
    .filter((entry) => entry.name.includes(wanted))
    .sort((left, right) => starts(left) - starts(right) || left.name.localeCompare(right.name))
    .slice(0, limit);
}

// The list of the Space's emoji with a new one, by name as the server sorts them.
export function withCustomEmoji(list: CustomEmojiList | undefined, emoji: CustomEmoji): CustomEmojiList | undefined {
  if (list === undefined) {
    return list;
  }
  const items = [...list.items.filter((entry) => entry.id !== emoji.id), emoji].sort((left, right) =>
    left.name < right.name ? -1 : left.name > right.name ? 1 : 0,
  );
  return { ...list, items };
}

export function withoutCustomEmoji(list: CustomEmojiList | undefined, emojiId: string): CustomEmojiList | undefined {
  return list === undefined ? list : { ...list, items: list.items.filter((entry) => entry.id !== emojiId) };
}

export type EmojiTextPart<T> = { kind: "text"; text: string } | { kind: "emoji"; emoji: T };

// A text in pieces, where each token of an emoji the list holds is the emoji: the list holds the emoji its message
// shows. A token of no emoji of the list stays text, like in the message, and so does one in code (`codeOf`).
export function splitEmojiTokens<T extends EmojiNamed>(
  text: string,
  emoji: readonly T[],
  codeOf: CodeOf = codeRanges,
): EmojiTextPart<T>[] {
  const parts: EmojiTextPart<T>[] = [];
  let end = 0;
  let code: readonly CodeRange[] | null = null;
  for (const match of emoji.length === 0 ? [] : text.matchAll(TOKENS)) {
    const found = emoji.find((entry) => entry.id === match[1]);
    code ??= codeOf(text);
    if (found === undefined || code.some(([start, stop]) => start <= match.index && match.index < stop)) {
      continue;
    }
    if (match.index > end) {
      parts.push({ kind: "text", text: text.slice(end, match.index) });
    }
    parts.push({ kind: "emoji", emoji: found });
    end = match.index + match[0].length;
  }
  if (end < text.length) {
    parts.push({ kind: "text", text: text.slice(end) });
  }
  return parts;
}

// A text with the emoji of the list as `:name:`, for what reads a message out, such as the announcement of a new one.
export function withEmojiNames(text: string, emoji: readonly EmojiNamed[]): string {
  if (emoji.length === 0) {
    return text;
  }
  return text.replace(TOKENS, (token, id: string) => {
    const found = emoji.find((entry) => entry.id === id);
    return found === undefined ? token : emojiText(found.name);
  });
}

// One line of a text for a list (threads, pins): whitespace collapsed, cut after `limit` characters, where an emoji of
// the list counts as one and is never cut in half. As splitEmojiTokens, with `codeOf` for where code is.
export function emojiSummary<T extends EmojiNamed>(
  text: string,
  emoji: readonly T[],
  limit: number,
  codeOf: CodeOf = codeRanges,
): EmojiTextPart<T>[] {
  return summaryOf(splitEmojiTokens(text, emoji, codeOf), limit);
}

// The same for a text that is in pieces already (plain-text.ts).
export function summaryOf<T>(pieces: readonly EmojiTextPart<T>[], limit: number): EmojiTextPart<T>[] {
  const parts = pieces.map((part) =>
    part.kind === "text" ? { ...part, text: part.text.replace(/\s+/gu, " ") } : part,
  );
  const first = parts[0];
  if (first?.kind === "text") {
    parts[0] = { ...first, text: first.text.trimStart() };
  }
  const last = parts.at(-1);
  if (last?.kind === "text") {
    parts[parts.length - 1] = { ...last, text: last.text.trimEnd() };
  }
  const summary: EmojiTextPart<T>[] = [];
  let left = limit;
  for (const part of parts) {
    const size = part.kind === "text" ? [...part.text].length : 1;
    if (size > left) {
      const kept = part.kind === "text" ? [...part.text].slice(0, left).join("") : "";
      summary.push({ kind: "text", text: `${kept}…` });
      return summary;
    }
    if (part.kind === "text" && part.text === "") {
      continue;
    }
    summary.push(part);
    left -= size;
  }
  return summary;
}
