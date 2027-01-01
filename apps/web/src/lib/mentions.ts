import { customEmojiPlaces, type EmojiNamed, type EmojiPlace, emojiStandsAlone, emojiText } from "./custom-emoji.ts";
import type { CodeOf, CodeRange } from "./markdown-syntax.ts";

// Mentions and references to channels are IDs in the text of a message (specification 3.9): `<@memberId>`,
// `<@channel>`, `<@here>`, `<@&groupId>` (3.21), `<#conversationId>`, and so is an emoji of the Space, `<:emojiId>`
// (3.28). Names are displayed and typed (a group by its handle, an emoji as `:name:`); this file translates in both
// directions, the emoji on their way out in custom-emoji.ts.

const ID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const TOKEN = new RegExp(`<@(${ID}|channel|here)>|<@&(${ID})>|<#(${ID})>|<:(${ID})>`, "g");
const WORD = /[\p{L}\p{N}_]/u;

export type MentionPart =
  | { kind: "text"; text: string }
  | { kind: "member"; id: string }
  // All members of the conversation (`channel`) or those who are present right now (`here`).
  | { kind: "all"; scope: "channel" | "here" }
  | { kind: "group"; id: string }
  | { kind: "conversation"; id: string }
  // An emoji of the Space (3.28).
  | { kind: "emoji"; id: string };

// Splits a text into what stays text and the IDs in it.
export function splitMentions(text: string): MentionPart[] {
  const parts: MentionPart[] = [];
  let end = 0;
  for (const match of text.matchAll(TOKEN)) {
    if (match.index > end) {
      parts.push({ kind: "text", text: text.slice(end, match.index) });
    }
    const [token, member, group, conversation, emoji] = match;
    if (emoji !== undefined) {
      parts.push({ kind: "emoji", id: emoji });
    } else if (conversation !== undefined) {
      parts.push({ kind: "conversation", id: conversation });
    } else if (group !== undefined) {
      parts.push({ kind: "group", id: group });
    } else if (member === "channel" || member === "here") {
      parts.push({ kind: "all", scope: member });
    } else if (member !== undefined) {
      parts.push({ kind: "member", id: member });
    }
    end = match.index + token.length;
  }
  if (end < text.length) {
    parts.push({ kind: "text", text: text.slice(end) });
  }
  return parts;
}

// The channels a text refers to, each once and sorted: every row of the text that asks for them asks the same.
export function referencedChannels(text: string): string[] {
  const ids = new Set<string>();
  for (const part of splitMentions(text)) {
    if (part.kind === "conversation") {
      ids.add(part.id);
    }
  }
  return [...ids].sort();
}

// What is looked up of the channels a text refers to: whatever the person's list does not know, in groups of at most
// `size`. A text thus asks once for all of them (specification 3.9); only a text with more references than a page holds
// asks more than once.
export function channelLookups(referenced: readonly string[], listed: ReadonlySet<string>, size: number): string[][] {
  const unknown = referenced.filter((id) => !listed.has(id));
  const groups: string[][] = [];
  for (let start = 0; start < unknown.length; start += size) {
    groups.push(unknown.slice(start, start + size));
  }
  return groups;
}

// The ID as it appears in the text.
export function mentionToken(part: Exclude<MentionPart, { kind: "text" }>): string {
  switch (part.kind) {
    case "member":
      return `<@${part.id}>`;
    case "all":
      return `<@${part.scope}>`;
    case "group":
      return `<@&${part.id}>`;
    case "conversation":
      return `<#${part.id}>`;
    case "emoji":
      return `<:${part.id}>`;
  }
}

// What the person inserted into the composer from a suggestion list: behind the name in the text is this ID. For a
// group, `name` is its handle.
export interface MentionPick {
  kind: "member" | "channel" | "group";
  id: string;
  name: string;
}

function sign(pick: Pick<MentionPick, "kind">): string {
  return pick.kind === "channel" ? "#" : "@";
}

// The ID that stands in the stored text for what was picked.
function pickToken(pick: MentionPick): string {
  switch (pick.kind) {
    case "member":
      return `<@${pick.id}>`;
    case "group":
      return `<@&${pick.id}>`;
    case "channel":
      return `<#${pick.id}>`;
  }
}

// The text that a selection inserts into the composer.
export function pickText(pick: MentionPick): string {
  return sign(pick) + pick.name;
}

function isWord(char: string | undefined): boolean {
  return char !== undefined && WORD.test(char);
}

// Whether exactly this word is at this position: no letter before it (an email address is not a mention) and none after
// it (`@Anna` is not contained in `@Annabel`).
function standsAt(text: string, index: number, word: string): boolean {
  return text.startsWith(word, index) && !isWord(text[index - 1]) && !isWord(text[index + word.length]);
}

// The text in pieces, alternating text and code.
function pieces(text: string, codeOf: CodeOf): { code: boolean; text: string }[] {
  const parts: { code: boolean; text: string }[] = [];
  let end = 0;
  for (const [start, stop] of codeOf(text)) {
    parts.push({ code: false, text: text.slice(end, start) }, { code: true, text: text.slice(start, stop) });
    end = stop;
  }
  parts.push({ code: false, text: text.slice(end) });
  return parts.filter((part) => part.text !== "");
}

const SIGN = /[@#]/g;

// The words after `@` that address everyone: all members of the conversation, or those present right now.
export const BROADCAST = ["channel", "here"] as const;

// A name in a field that stands for a member or a channel: where its sign (`@`, `#`) is and whom it means. The field
// keeps the position while the text around it changes, so that two people of the same name stay two people.
export interface MentionRange extends MentionPick {
  at: number;
}

// What a field holds besides its text.
export interface FieldMentions {
  ranges: MentionRange[];
  // Whom the field has named so far, the most recently removed, copied or picked first: a name that comes back in one
  // piece (pasted, dropped, undone) means the first of them with that name again.
  known: MentionPick[];
}

export const NO_MENTIONS: FieldMentions = { ranges: [], known: [] };

function rangeEnd(range: MentionRange): number {
  return range.at + pickText(range).length;
}

function samePick(left: MentionPick, right: MentionPick): boolean {
  return left.kind === right.kind && left.id === right.id && left.name === right.name;
}

// The known picks with these in front, in their order.
function touched(known: readonly MentionPick[], picks: readonly MentionPick[]): MentionPick[] {
  const front: MentionPick[] = [];
  for (const { kind, id, name } of picks) {
    if (!front.some((entry) => samePick(entry, { kind, id, name }))) {
      front.push({ kind, id, name });
    }
  }
  return [...front, ...known.filter((entry) => !front.some((pick) => samePick(pick, entry)))];
}

// Where the names of these picks stand in the text, each wholly between `from` and `to`: at every sign the longest name
// that stands there, and of the same name the first in the list.
export function placePicks(text: string, picks: readonly MentionPick[], from = 0, to = text.length): MentionRange[] {
  // A stable sort keeps the order of the list among names of the same length.
  const known = [...picks].sort((left, right) => pickText(right).length - pickText(left).length);
  const ranges: MentionRange[] = [];
  let end = from;
  for (const { index } of text.slice(from, to).matchAll(SIGN)) {
    const at = from + index;
    const pick =
      at < end
        ? undefined
        : known.find((entry) => at + pickText(entry).length <= to && standsAt(text, at, pickText(entry)));
    if (pick !== undefined) {
      ranges.push({ kind: pick.kind, id: pick.id, name: pick.name, at });
      end = at + pickText(pick).length;
    }
  }
  return ranges;
}

// What a change of the text replaced: from `start`, `removed` characters of the old text by `inserted` of the new one.
export interface TextChange {
  start: number;
  removed: number;
  inserted: number;
}

function commonPrefix(left: string, right: string, limit: number): number {
  let length = 0;
  while (length < limit && left[length] === right[length]) {
    length += 1;
  }
  return length;
}

// Typing, deleting and pasting leave the caret behind what they inserted, and the text after it is as before: that
// tells which of two equal characters changed. A change that does not fit (undo elsewhere) is read from both ends.
export function changeOf(before: string, after: string, caret: number | null): TextChange {
  const shift = after.length - before.length;
  if (
    caret !== null &&
    caret <= after.length &&
    caret - shift >= 0 &&
    after.slice(caret) === before.slice(caret - shift)
  ) {
    const start = commonPrefix(before, after, Math.min(caret, caret - shift));
    return { start, removed: caret - shift - start, inserted: caret - start };
  }
  const shorter = Math.min(before.length, after.length);
  const start = commonPrefix(before, after, shorter);
  let end = 0;
  while (end < shorter - start && before[before.length - 1 - end] === after[after.length - 1 - end]) {
    end += 1;
  }
  return { start, removed: before.length - start - end, inserted: after.length - start - end };
}

// The ranges after a change: those before it stay, those after it move along, and a range whose text it touched is
// dropped.
function moved(ranges: readonly MentionRange[], change: TextChange): { kept: MentionRange[]; dropped: MentionRange[] } {
  const shift = change.inserted - change.removed;
  const kept: MentionRange[] = [];
  const dropped: MentionRange[] = [];
  for (const range of ranges) {
    if (rangeEnd(range) <= change.start) {
      kept.push(range);
    } else if (range.at >= change.start + change.removed) {
      kept.push({ ...range, at: range.at + shift });
    } else {
      dropped.push(range);
    }
  }
  return { kept, dropped };
}

function byPosition(left: MentionRange, right: MentionRange): number {
  return left.at - right.at;
}

// Follows a change of the field's text; `caret` is where the caret is afterwards. An empty field forgets everything.
export function trackMentions(
  mentions: FieldMentions,
  before: string,
  after: string,
  caret: number | null,
): FieldMentions {
  if (after === "") {
    return NO_MENTIONS;
  }
  if (after === before) {
    return mentions;
  }
  const change = changeOf(before, after, caret);
  const { kept, dropped } = moved(mentions.ranges, change);
  const known = touched(mentions.known, dropped);
  // A single character never brings a name back: a name that was only typed mentions nobody.
  const back = change.inserted > 1 ? placePicks(after, known, change.start, change.start + change.inserted) : [];
  return { ranges: [...kept, ...back].sort(byPosition), known };
}

// Puts what was picked from a list in place of what was typed (`insertAt`); a name means whom it was picked for. What is
// put in may begin with a space that keeps the name apart from the word before it.
export function insertMention(
  mentions: FieldMentions,
  text: string,
  range: Pick<Trigger, "start" | "end">,
  inserted: string,
  pick: MentionPick | null,
): Insertion & { mentions: FieldMentions } {
  const insertion = insertAt(text, range, inserted);
  const removed = range.end - range.start;
  const { kept, dropped } = moved(mentions.ranges, {
    start: range.start,
    removed,
    inserted: insertion.text.length - text.length + removed,
  });
  const at = range.start + inserted.length - inserted.trimStart().length;
  const picked = pick === null ? [] : [{ kind: pick.kind, id: pick.id, name: pick.name, at }];
  return {
    ...insertion,
    mentions: {
      ranges: [...kept, ...picked].sort(byPosition),
      known: touched(touched(mentions.known, dropped), picked),
    },
  };
}

// The field's names as the rich-text field reports them with its text: it knows whom each one means. As in the text
// field, whom a change removed or added comes first among the known (the added before the removed): a name pasted
// again means them.
export function replacedMentions(mentions: FieldMentions, ranges: readonly MentionRange[]): FieldMentions {
  if (ranges.length === 0 && mentions.ranges.length === 0) {
    return mentions;
  }
  const count = (list: readonly MentionRange[], pick: MentionPick): number =>
    list.filter((range) => samePick(range, pick)).length;
  const dropped = mentions.ranges.filter((range) => count(ranges, range) < count(mentions.ranges, range));
  const added = ranges.filter((range) => count(ranges, range) > count(mentions.ranges, range));
  return { ranges: [...ranges], known: touched(touched(mentions.known, dropped), added) };
}

// Whom the copied part of the field names comes first among the known: pasted, the names mean them again.
export function copiedMentions(mentions: FieldMentions, start: number, end: number): FieldMentions {
  const copied = mentions.ranges.filter((range) => range.at >= start && rangeEnd(range) <= end);
  return copied.length === 0 ? mentions : { ...mentions, known: touched(mentions.known, copied) };
}

// What goes out in place of a name in the field's text.
interface Replacement {
  at: number;
  // How much of the text it replaces.
  length: number;
  token: string;
}

function replaced(text: string, replacements: readonly Replacement[]): string {
  let result = "";
  let end = 0;
  for (const { at, length, token } of replacements) {
    result += text.slice(end, at) + token;
    end = at + length;
  }
  return result + text.slice(end);
}

// The names in the field's text that go out as an ID, from front to back: every name whose range is intact, and
// `@channel` and `@here` where the person may use them (`broadcast`). In code, everything stays as typed: the history
// shows no names for IDs there.
function mentionPlaces(
  text: string,
  ranges: readonly MentionRange[],
  broadcast: boolean,
  codeOf: CodeOf,
): Replacement[] {
  const at = new Map(ranges.map((range) => [range.at, range]));
  // What would become an ID at this position, and how much text it replaces.
  const tokenAt = (index: number): Replacement | null => {
    const range = at.get(index);
    if (range !== undefined && standsAt(text, index, pickText(range))) {
      return { at: index, token: pickToken(range), length: pickText(range).length };
    }
    const scope = broadcast ? BROADCAST.find((word) => standsAt(text, index, `@${word}`)) : undefined;
    return scope === undefined ? null : { at: index, token: `<@${scope}>`, length: scope.length + 1 };
  };
  // Whether the position is in code. The text is parsed only when it matters: the composer asks on every keystroke, and
  // usually nothing there would become an ID. The positions come from front to back, and so do the ranges.
  let code: readonly CodeRange[] | null = null;
  let next = 0;
  const inCode = (index: number): boolean => {
    code ??= codeOf(text);
    while (next < code.length && (code[next]?.[1] ?? 0) <= index) {
      next += 1;
    }
    const range = code[next];
    return range !== undefined && range[0] <= index;
  };
  const places: Replacement[] = [];
  let end = 0;
  for (const { index } of text.matchAll(SIGN)) {
    // A character in the name that was just replaced starts nothing.
    const found = index < end ? null : tokenAt(index);
    if (found !== null && !inCode(index)) {
      places.push(found);
      end = index + found.length;
    }
  }
  return places;
}

// Turns the field's text into the one the server stores: every name whose range is intact becomes the ID behind it.
// `broadcast`: the person may use `@channel` and `@here` here; otherwise both stay text. `codeOf` says where code is.
export function encodeMentions(
  text: string,
  ranges: readonly MentionRange[],
  broadcast: boolean,
  codeOf: CodeOf,
): string {
  return replaced(text, mentionPlaces(text, ranges, broadcast, codeOf));
}

// Where in the field's text the name of an emoji goes out as that emoji: the places encodeCustomEmoji finds once the
// names of people and channels are IDs (right behind `@Anna`, an emoji stands on its own; right behind a word it does
// not), counted in the field's text.
export function emojiPlaces(
  text: string,
  ranges: readonly MentionRange[],
  broadcast: boolean,
  emoji: readonly EmojiNamed[],
  codeOf: CodeOf,
): EmojiPlace[] {
  if (emoji.length === 0 || !text.includes(":")) {
    return [];
  }
  const names = mentionPlaces(text, ranges, broadcast, codeOf);
  // How much longer the text got up to the place, by the names before it.
  let shift = 0;
  let next = 0;
  return customEmojiPlaces(replaced(text, names), emoji, codeOf).map((place) => {
    for (let name = names[next]; name !== undefined && name.at + shift < place.at; name = names[next]) {
      shift += name.token.length - name.length;
      next += 1;
    }
    return { ...place, at: place.at - shift };
  });
}

// The members a stored text mentions, with the names the field showed for them: until the server confirms a message,
// only the client knows them.
export function mentionedMembers(body: string, ranges: readonly MentionRange[]): { id: string; name: string }[] {
  const named: { id: string; name: string }[] = [];
  for (const part of splitMentions(body)) {
    const range =
      part.kind === "member" ? ranges.find((entry) => entry.kind === "member" && entry.id === part.id) : undefined;
    if (range !== undefined && !named.some((entry) => entry.id === range.id)) {
      named.push({ id: range.id, name: range.name });
    }
  }
  return named;
}

// The groups a stored text mentions, with the handles the field showed for them, as mentionedMembers does for members.
export function mentionedGroups(body: string, ranges: readonly MentionRange[]): { id: string; handle: string }[] {
  const named: { id: string; handle: string }[] = [];
  for (const part of splitMentions(body)) {
    const range =
      part.kind === "group" ? ranges.find((entry) => entry.kind === "group" && entry.id === part.id) : undefined;
    if (range !== undefined && !named.some((entry) => entry.id === range.id)) {
      named.push({ id: range.id, handle: range.name });
    }
  }
  return named;
}

export interface DecodedText {
  text: string;
  // Every name in the text that stands for an ID, in order: the same name twice is two ranges, even for two people.
  ranges: MentionRange[];
}

// Turns a stored text into the one in the composer. An ID whose name is not known stays as it is and goes out again
// like that; likewise one in code. `codeOf` says where code is; for a summary that sends nothing back, what is known
// without waiting is enough (knownCodeReader). `groups` are the groups the message mentions, with their handle, `emoji`
// the emoji of the Space it shows, which become `:name:`.
export function decodeMentions(
  body: string,
  members: readonly { id: string; name: string }[],
  channelName: (id: string) => string | null,
  codeOf: CodeOf,
  groups: readonly { id: string; handle: string }[] = [],
  emoji: readonly { id: string; name: string }[] = [],
): DecodedText {
  // Without an ID, the text stays as it is, and nobody needs to parse it.
  if (!body.includes("<@") && !body.includes("<#") && !body.includes("<:")) {
    return { text: body, ranges: [] };
  }
  let text = "";
  const ranges: MentionRange[] = [];
  const name = (pick: MentionPick) => {
    ranges.push({ ...pick, at: text.length });
    text += pickText(pick);
  };
  for (const piece of pieces(body, codeOf)) {
    if (piece.code) {
      text += piece.text;
      continue;
    }
    for (const part of splitMentions(piece.text)) {
      switch (part.kind) {
        case "text":
          text += part.text;
          break;
        case "all":
          text += `@${part.scope}`;
          break;
        case "group": {
          const group = groups.find((entry) => entry.id === part.id);
          if (group === undefined) {
            text += `<@&${part.id}>`;
          } else {
            name({ kind: "group", id: group.id, name: group.handle });
          }
          break;
        }
        case "member": {
          const member = members.find((entry) => entry.id === part.id);
          if (member === undefined || member.name === "") {
            text += `<@${part.id}>`;
          } else {
            name({ kind: "member", id: member.id, name: member.name });
          }
          break;
        }
        case "conversation": {
          const channel = channelName(part.id);
          if (channel === null) {
            text += `<#${part.id}>`;
          } else {
            name({ kind: "channel", id: part.id, name: channel });
          }
          break;
        }
        case "emoji": {
          // A name stands for one emoji of the Space: it needs no range of its own. Where saving would leave the name
          // as text (behind a letter, in an address), the token stays.
          const known = emoji.find((entry) => entry.id === part.id);
          text += known === undefined || !emojiStandsAlone(text, text.length) ? `<:${part.id}>` : emojiText(known.name);
          break;
        }
      }
    }
  }
  return { text, ranges };
}

// What a field holds when it starts with a stored text.
export function decodedMentions(decoded: DecodedText): FieldMentions {
  return { ranges: decoded.ranges, known: touched([], decoded.ranges) };
}

// What is being typed at the caret and opens a suggestion list.
export interface Trigger {
  kind: "member" | "channel" | "emoji" | "command" | "choice";
  // The text after the character, which the list searches for.
  query: string;
  // Where the character is and where the caret is: the selection replaces what lies in between.
  start: number;
  end: number;
  // With `choice`: the command whose arguments the list offers.
  command?: string;
}

const TRIGGER_SIGNS: Record<string, Trigger["kind"]> = { "@": "member", "#": "channel", ":": "emoji" };
const QUERY_MAX = 40;
// An emoji search starts only at two characters: a colon followed by a letter is usually text (`Note: a`, `:D`).
const EMOJI_QUERY_MIN = 2;

// Reads backwards from the caret: `@`, `#` or `:` at the start of a word with what was typed after it; a `/` only as
// the first character of the field, as long as no whitespace follows yet, and only where a command can go (`commands`).
// Behind the name of a command, its first argument opens what the command offers for it (`choice`), if it is nothing of
// the others.
export function triggerAt(text: string, caret: number, commands = true): Trigger | null {
  const head = text.slice(0, caret);
  const command = commands && head.startsWith("/") && !head.startsWith("//");
  if (command && !/\s/u.test(head)) {
    return { kind: "command", query: head.slice(1), start: 0, end: caret };
  }
  return signAt(head, caret) ?? (command ? argumentAt(head, caret) : null);
}

function argumentAt(head: string, caret: number): Trigger | null {
  const found = /^\/(\S+) (\S*)$/u.exec(head);
  if (found?.[1] === undefined || found[2] === undefined) {
    return null;
  }
  const [, command, query] = found;
  return { kind: "choice", command: command.toLowerCase(), query, start: caret - query.length, end: caret };
}

function signAt(head: string, caret: number): Trigger | null {
  for (let index = caret - 1; index >= 0 && caret - index <= QUERY_MAX + 1; index -= 1) {
    const char = head[index];
    if (char === undefined || char === "\n") {
      return null;
    }
    const kind = TRIGGER_SIGNS[char];
    if (kind === undefined) {
      continue;
    }
    if (isWord(head[index - 1])) {
      // In the middle of a word: an email address, a time of day.
      return null;
    }
    const query = head.slice(index + 1);
    // A name may consist of two words, an emoji keyword and a channel may not. The search ends at a space: right after
    // the character and after a completed word, such as the name just inserted.
    const spaces = query.split(" ").length - 1;
    if (query.startsWith(" ") || query.endsWith(" ") || spaces > (kind === "member" ? 1 : 0) || /[^\S ]/u.test(query)) {
      return null;
    }
    if (kind === "emoji" && (query.length < EMOJI_QUERY_MIN || !/^[\p{L}\p{N}_+-]+$/u.test(query))) {
      return null;
    }
    // In an address the name of an emoji of the Space would stay text, and a Unicode emoji would break the link.
    if (kind === "emoji" && !emojiStandsAlone(head, index)) {
      return null;
    }
    return { kind, query, start: index, end: caret };
  }
  return null;
}

// Whether what is typed at the caret is settled already: a name chosen, or `@channel` and `@here` written out, with
// the caret in it or right behind it. No list opens there. Otherwise Enter would choose anew instead of sending or
// saving, such as at the end of a message opened for editing: possibly someone else of the same name, or someone whose
// name contains "here".
export function isSettled(text: string, ranges: readonly MentionRange[], trigger: Trigger): boolean {
  const word =
    trigger.kind === "member" ? BROADCAST.find((scope) => standsAt(text, trigger.start, `@${scope}`)) : undefined;
  if (word !== undefined && trigger.end <= trigger.start + 1 + word.length) {
    return true;
  }
  return ranges.some((range) => range.at === trigger.start && trigger.end <= rangeEnd(range));
}

// Puts the selection in place of what was typed, with a space after it; `caret` is where writing continues afterwards.
export function insertAt(text: string, trigger: Pick<Trigger, "start" | "end">, inserted: string): Insertion {
  const tail = text.slice(trigger.end);
  const gap = tail.startsWith(" ") ? "" : " ";
  const head = text.slice(0, trigger.start) + inserted + gap;
  return { text: head + tail, caret: head.length + (gap === "" ? 1 : 0) };
}

export interface Insertion {
  text: string;
  caret: number;
}

// A text that starts with `/` is a slash command; `//` introduces a text that is meant to start with `/` (specification
// 3.10).
export type Submission = { kind: "message"; body: string } | { kind: "command"; text: string };

export function submissionOf(body: string): Submission {
  if (body.startsWith("//")) {
    return { kind: "message", body: body.slice(1) };
  }
  return body.startsWith("/") ? { kind: "command", text: body } : { kind: "message", body };
}

// The name of the command a text starts with, as the server reads it: up to the first whitespace, case-insensitive.
export function commandName(text: string): string {
  return (/^\/(\S*)/u.exec(text)?.[1] ?? "").toLowerCase();
}

interface CommandNames {
  name: string;
  mentions: boolean;
}

// Whether a command goes out as typed, the names of emoji included: where its arguments name no members and channels
// (`mentions` in the server's list), like the text of `/topic`. The server judges a command that the list does not know.
export function goesOutAsTyped(typed: string, commands: readonly CommandNames[]): boolean {
  const name = commandName(typed);
  return commands.find((command) => command.name.toLowerCase() === name)?.mentions === false;
}

// The text with which a command goes out: with IDs, unless it goes out as typed.
export function commandText(typed: string, encoded: string, commands: readonly CommandNames[]): string {
  return goesOutAsTyped(typed, commands) ? typed : encoded;
}
