import { type CodeRange, codeRanges } from "./markdown-syntax.ts";

type CodeOf = (text: string) => readonly CodeRange[];

// Mentions and references to channels are IDs in the text of a message (specification 3.9): `<@memberId>`,
// `<@channel>`, `<@here>`, `<#conversationId>`. Names are displayed and typed; this file translates in both directions.

const ID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const TOKEN = new RegExp(`<@(${ID}|channel|here)>|<#(${ID})>`, "g");
const WORD = /[\p{L}\p{N}_]/u;

export type MentionPart =
  | { kind: "text"; text: string }
  | { kind: "member"; id: string }
  // All members of the conversation (`channel`) or those who are present right now (`here`).
  | { kind: "all"; scope: "channel" | "here" }
  | { kind: "conversation"; id: string };

// Splits a text into what stays text and the IDs in it.
export function splitMentions(text: string): MentionPart[] {
  const parts: MentionPart[] = [];
  let end = 0;
  for (const match of text.matchAll(TOKEN)) {
    if (match.index > end) {
      parts.push({ kind: "text", text: text.slice(end, match.index) });
    }
    const [token, member, conversation] = match;
    if (conversation !== undefined) {
      parts.push({ kind: "conversation", id: conversation });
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

// The ID as it appears in the text.
export function mentionToken(part: Exclude<MentionPart, { kind: "text" }>): string {
  switch (part.kind) {
    case "member":
      return `<@${part.id}>`;
    case "all":
      return `<@${part.scope}>`;
    case "conversation":
      return `<#${part.id}>`;
  }
}

// What the person inserted into the composer from a suggestion list: behind the name in the text is this ID.
export interface MentionPick {
  kind: "member" | "channel";
  id: string;
  name: string;
}

function sign(pick: Pick<MentionPick, "kind">): string {
  return pick.kind === "member" ? "@" : "#";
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

// Turns the composer's text into the one the server stores: names from the selection become IDs. `broadcast`: the
// person may use `@channel` and `@here` here; otherwise both stay text. If two selected people have the same name
// (after editing a message that names both), the first one applies. In code, everything stays as typed: the history
// shows no names for IDs there.
export function encodeMentions(text: string, picks: readonly MentionPick[], broadcast: boolean): string {
  // The longest name first: `@Anna Schmidt` is not `@Anna` followed by a word.
  const known = [...picks].sort((left, right) => right.name.length - left.name.length);
  // What would become an ID at this position, and how much text it replaces.
  const tokenAt = (index: number): { token: string; length: number } | null => {
    const pick = known.find((entry) => standsAt(text, index, pickText(entry)));
    if (pick !== undefined) {
      return { token: pick.kind === "member" ? `<@${pick.id}>` : `<#${pick.id}>`, length: pickText(pick).length };
    }
    const scope = broadcast
      ? (["channel", "here"] as const).find((word) => standsAt(text, index, `@${word}`))
      : undefined;
    return scope === undefined ? null : { token: `<@${scope}>`, length: scope.length + 1 };
  };
  // Whether the position is in code. The text is parsed only when it matters: the composer asks on every keystroke, and
  // usually nothing there would become an ID. The positions come from front to back, and so do the ranges.
  let code: readonly CodeRange[] | null = null;
  let next = 0;
  const inCode = (index: number): boolean => {
    code ??= codeRanges(text);
    while (next < code.length && (code[next]?.[1] ?? 0) <= index) {
      next += 1;
    }
    const range = code[next];
    return range !== undefined && range[0] <= index;
  };
  let encoded = "";
  let end = 0;
  for (const { index } of text.matchAll(SIGN)) {
    // A character in the name that was just replaced starts nothing.
    const found = index < end ? null : tokenAt(index);
    if (found !== null && !inCode(index)) {
      encoded += text.slice(end, index) + found.token;
      end = index + found.length;
    }
  }
  return encoded + text.slice(end);
}

export interface DecodedText {
  text: string;
  picks: MentionPick[];
}

// Turns a stored text into the one in the composer. An ID whose name is not known stays as it is and goes out again
// like that; likewise one in code. `codeOf` says where code is; for a summary that sends nothing back, what is known
// without waiting is enough (knownCodeRanges).
export function decodeMentions(
  body: string,
  members: readonly { id: string; name: string }[],
  channelName: (id: string) => string | null,
  codeOf: CodeOf = codeRanges,
): DecodedText {
  const picks: MentionPick[] = [];
  const pick = (entry: MentionPick): string => {
    if (!picks.some((known) => known.kind === entry.kind && known.id === entry.id)) {
      picks.push(entry);
    }
    return pickText(entry);
  };
  const decoded = (part: MentionPart): string => {
    switch (part.kind) {
      case "text":
        return part.text;
      case "all":
        return `@${part.scope}`;
      case "member": {
        const member = members.find((entry) => entry.id === part.id);
        return member === undefined || member.name === ""
          ? `<@${part.id}>`
          : pick({ kind: "member", id: member.id, name: member.name });
      }
      case "conversation": {
        const name = channelName(part.id);
        return name === null ? `<#${part.id}>` : pick({ kind: "channel", id: part.id, name });
      }
    }
  };
  // Without an ID, the text stays as it is, and nobody needs to parse it.
  if (!body.includes("<@") && !body.includes("<#")) {
    return { text: body, picks };
  }
  const text = pieces(body, codeOf)
    .map((piece) => (piece.code ? piece.text : splitMentions(piece.text).map(decoded).join("")))
    .join("");
  return { text, picks };
}

// What counts from the selection is what is in the text: whoever deletes a name mentions nobody.
export function usedPicks(text: string, picks: readonly MentionPick[]): MentionPick[] {
  return picks.filter((pick) => {
    const word = pickText(pick);
    for (let index = text.indexOf(word); index >= 0; index = text.indexOf(word, index + 1)) {
      if (standsAt(text, index, word)) {
        return true;
      }
    }
    return false;
  });
}

// Remembers a selection. Under one name, the most recent applies: whoever deletes a name and picks another person with
// exactly the same name means the second one.
export function withPick(picks: readonly MentionPick[], pick: MentionPick): MentionPick[] {
  const word = pickText(pick);
  return [...picks.filter((known) => pickText(known) !== word), pick];
}

// What is being typed at the caret and opens a suggestion list.
export interface Trigger {
  kind: "member" | "channel" | "emoji" | "command";
  // The text after the character, which the list searches for.
  query: string;
  // Where the character is and where the caret is: the selection replaces what lies in between.
  start: number;
  end: number;
}

const TRIGGER_SIGNS: Record<string, Trigger["kind"]> = { "@": "member", "#": "channel", ":": "emoji" };
const QUERY_MAX = 40;
// An emoji search starts only at two characters: a colon followed by a letter is usually text (`Note: a`, `:D`).
const EMOJI_QUERY_MIN = 2;

// Reads backwards from the caret: `@`, `#` or `:` at the start of a word with what was typed after it; a `/` only as
// the first character of the field, as long as no whitespace follows yet.
export function triggerAt(text: string, caret: number): Trigger | null {
  const head = text.slice(0, caret);
  if (head.startsWith("/") && !head.startsWith("//") && !/\s/u.test(head)) {
    return { kind: "command", query: head.slice(1), start: 0, end: caret };
  }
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
    return { kind, query, start: index, end: caret };
  }
  return null;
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

// The text with which a command goes out. It carries IDs only where the arguments name members and channels (`mentions`
// in the server's list); the text of `/topic` stays as typed. The server judges a command that the list does not know.
export function commandText(
  typed: string,
  encoded: string,
  commands: readonly { name: string; mentions: boolean }[],
): string {
  const name = commandName(typed);
  const known = commands.find((command) => command.name.toLowerCase() === name);
  return known?.mentions === false ? typed : encoded;
}
