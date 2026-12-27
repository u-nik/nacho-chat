import type { components } from "./api/schema";
import { isChannel } from "./conversations.ts";
import { matchingCustomEmoji } from "./custom-emoji.ts";
import { type EmojiEntry, inSkinTone, searchEmoji } from "./emoji.ts";
import { externalSpaceOf } from "./members.ts";
import type { MentionPick } from "./mentions.ts";
import { BROADCAST, pickText } from "./mentions.ts";

type Schemas = components["schemas"];
type EmojiSkinTone = Schemas["EmojiSkinTone"];

// An entry in one of the composer's suggestion lists (`@`, `#`, `:`, `/`).
export type Suggestion =
  | {
      kind: "member";
      id: string;
      name: string;
      avatarUrl: string | null;
      bot: boolean;
      guest: boolean;
      // The Space of somebody of another Space (3.27); null for everybody of this one.
      externalSpace: string | null;
      // The status they gave themselves (3.13); null without one.
      customStatus: Schemas["CustomStatus"] | null;
    }
  // A group of the Space (3.21): typed and shown by its handle.
  | { kind: "group"; id: string; handle: string; name: string; memberCount: number }
  // All members of the conversation (`channel`) or those who are present right now (`here`).
  | { kind: "broadcast"; scope: "channel" | "here" }
  | { kind: "channel"; id: string; name: string; private: boolean }
  | { kind: "emoji"; emoji: string; label: string }
  // An emoji of the Space (3.28), typed and inserted by its name between colons.
  | { kind: "customEmoji"; id: string; name: string; imageUrl: string; animationUrl: string | null }
  // A command of the Space (3.10) names the bot it answers as; a built-in one none. `choices`: it offers what goes behind
  // its name.
  | { kind: "command"; name: string; usage: string; description: string; bot: string | null; choices: boolean }
  // One of them, typed and inserted by its value.
  | { kind: "choice"; value: string; label: string };

// What the list recognizes an entry by.
export function suggestionKey(suggestion: Suggestion): string {
  switch (suggestion.kind) {
    case "member":
    case "group":
    case "channel":
      return `${suggestion.kind}:${suggestion.id}`;
    case "broadcast":
      return `broadcast:${suggestion.scope}`;
    case "emoji":
      return `emoji:${suggestion.emoji}`;
    case "customEmoji":
      return `customEmoji:${suggestion.id}`;
    case "command":
      return `command:${suggestion.name}`;
    case "choice":
      return `choice:${suggestion.value}`;
  }
}

const SPECIAL = /[.*+?^${}()|[\]\\]/g;

// The text of an entry around the first place where what was typed occurs in it, case-insensitively: the list sets
// `match` in bold. Without such a place `match` is empty and the text is all `before`.
export function markMatch(text: string, query: string): { before: string; match: string; after: string } {
  const found = query === "" ? null : new RegExp(query.replace(SPECIAL, "\\$&"), "iu").exec(text);
  if (found === null) {
    return { before: text, match: "", after: "" };
  }
  const end = found.index + found[0].length;
  return { before: text.slice(0, found.index), match: found[0], after: text.slice(end) };
}

// `@channel` and `@here`, as far as what was typed matches them.
export function broadcastSuggestions(query: string): Suggestion[] {
  const wanted = query.toLowerCase();
  return BROADCAST.filter((scope) => scope.startsWith(wanted)).map((scope) => ({ kind: "broadcast", scope }));
}

// The previous matches while the response for what is typed now is pending: whoever's name contains what was typed
// stays (the server searches the same way). Otherwise Enter would insert a name unrelated to what was typed.
export function stillMatching<T extends { name: string }>(members: readonly T[], query: string): T[] {
  const wanted = query.toLowerCase();
  return members.filter((member) => member.name.toLowerCase().includes(wanted));
}

// Members who can be mentioned: whoever is deactivated or removed no longer reads anything. A guest is marked as one.
export function memberSuggestions(
  members: readonly (Pick<Schemas["Member"], "id" | "name" | "status" | "avatarUrl" | "role"> &
    Partial<Pick<Schemas["Member"], "kind" | "externalSpace" | "customStatus">>)[],
): Suggestion[] {
  return members
    .filter((member) => member.status === "active" && member.name !== "")
    .map((member) => ({
      kind: "member",
      id: member.id,
      name: member.name,
      avatarUrl: member.avatarUrl,
      bot: member.kind === "bot",
      guest: member.role === "guest",
      externalSpace: externalSpaceOf(member),
      customStatus: member.customStatus ?? null,
    }));
}

type Group = Pick<Schemas["Group"], "id" | "handle" | "name" | "memberCount">;

// Groups whose handle or name contains what was typed, case-insensitively; a handle that starts with it comes first.
// `mayMention` says which of them the person may mention in this conversation (a large one needs the right for
// `@channel`).
export function groupSuggestions(
  groups: readonly Group[],
  query: string,
  mayMention: (group: Group) => boolean,
): Suggestion[] {
  const wanted = query.toLowerCase();
  const found = groups.filter(
    (group) =>
      mayMention(group) && (group.handle.toLowerCase().includes(wanted) || group.name.toLowerCase().includes(wanted)),
  );
  const starts = (group: Group) => (group.handle.toLowerCase().startsWith(wanted) ? 0 : 1);
  return [...found]
    .sort((left, right) => starts(left) - starts(right) || left.handle.localeCompare(right.handle))
    .map((group) => ({
      kind: "group",
      id: group.id,
      handle: group.handle,
      name: group.name,
      memberCount: group.memberCount,
    }));
}

// The `@` list: members first, then groups, then `@channel` and `@here`, at most `max` entries. Groups keep up to
// `groupMax` of the places, so that the members of a large Space do not push them out.
export function mentionSuggestions(
  members: readonly Suggestion[],
  groups: readonly Suggestion[],
  broadcast: readonly Suggestion[],
  max: number,
  groupMax: number,
): Suggestion[] {
  const kept = groups.slice(0, groupMax);
  return [...members.slice(0, max - kept.length), ...kept, ...broadcast].slice(0, max);
}

type Channel = Pick<Schemas["Conversation"], "id" | "name" | "kind" | "archivedAt">;

// Channels whose name contains what was typed: the person's own first, then other public ones. Archived channels and
// direct messages stay out.
export function channelSuggestions(
  own: readonly Channel[],
  browsed: readonly Channel[],
  query: string,
  limit: number,
): Suggestion[] {
  const wanted = query.toLowerCase();
  const found = new Map<string, Suggestion>();
  for (const channel of [...own, ...browsed]) {
    if (!isChannel(channel) || channel.archivedAt !== null || found.has(channel.id)) {
      continue;
    }
    if (channel.name.toLowerCase().includes(wanted)) {
      found.set(channel.id, {
        kind: "channel",
        id: channel.id,
        name: channel.name,
        private: channel.kind === "private",
      });
    }
  }
  const all = [...found.values()];
  // What starts with what was typed comes before what only contains it.
  const starts = (suggestion: Suggestion) =>
    suggestion.kind === "channel" && suggestion.name.toLowerCase().startsWith(wanted) ? 0 : 1;
  return all.sort((left, right) => starts(left) - starts(right)).slice(0, limit);
}

// The emoji that match the keyword after the colon, each in the skin tone the account prefers; the list names them
// without it.
export function emojiSuggestions(
  entries: readonly EmojiEntry[],
  query: string,
  tone: EmojiSkinTone,
  limit: number,
): Suggestion[] {
  return searchEmoji(entries, query, limit).map((entry) => ({
    kind: "emoji",
    emoji: inSkinTone(entry, tone).emoji,
    label: entry.label,
  }));
}

// The `:` list: the emoji of the Space whose name contains what was typed first, then those of Unicode, at most `max`
// entries. The Space's keep up to `spaceMax` of the places, so that Unicode's stay in view as well.
export function withSpaceEmoji(
  spaceEmoji: readonly Schemas["CustomEmojiRef"][],
  unicode: readonly Suggestion[],
  query: string,
  max: number,
  spaceMax: number,
): Suggestion[] {
  const own = matchingCustomEmoji(spaceEmoji, query, spaceMax).map(
    (emoji): Suggestion => ({
      kind: "customEmoji",
      id: emoji.id,
      name: emoji.name,
      imageUrl: emoji.imageUrl,
      animationUrl: emoji.animationUrl ?? null,
    }),
  );
  return [...own, ...unicode].slice(0, max);
}

// The commands whose name starts with what was typed.
export function commandSuggestions(commands: readonly Schemas["Command"][], query: string): Suggestion[] {
  const wanted = query.toLowerCase();
  return commands
    .filter((command) => command.name.toLowerCase().startsWith(wanted))
    .map((command) => ({
      kind: "command",
      name: command.name,
      usage: command.usage,
      description: command.description,
      bot: command.bot?.name ?? null,
      choices: (command.choices ?? []).length > 0,
    }));
}

// What a command offers as its argument, as far as it starts with what was typed. What it means does not count: a time
// of one's own, 9:00, must not turn into "until tomorrow, 9:00" on Enter.
export function choiceSuggestions(
  commands: readonly Pick<Schemas["Command"], "name" | "choices">[],
  name: string | undefined,
  query: string,
): Suggestion[] {
  const wanted = query.toLowerCase();
  const choices = commands.find((command) => command.name.toLowerCase() === name)?.choices ?? [];
  return choices
    .filter(({ value }) => value.toLowerCase().startsWith(wanted))
    .map(({ value, label }) => ({ kind: "choice", value, label }));
}

export interface SuggestionInsert {
  // What replaces what was typed.
  text: string;
  // The ID behind an inserted name; null where the text stands on its own.
  pick: MentionPick | null;
}

export function insertOf(suggestion: Suggestion): SuggestionInsert {
  switch (suggestion.kind) {
    case "member": {
      const pick: MentionPick = { kind: "member", id: suggestion.id, name: suggestion.name };
      return { text: pickText(pick), pick };
    }
    case "channel": {
      const pick: MentionPick = { kind: "channel", id: suggestion.id, name: suggestion.name };
      return { text: pickText(pick), pick };
    }
    case "group": {
      const pick: MentionPick = { kind: "group", id: suggestion.id, name: suggestion.handle };
      return { text: pickText(pick), pick };
    }
    case "broadcast":
      return { text: `@${suggestion.scope}`, pick: null };
    case "emoji":
      return { text: suggestion.emoji, pick: null };
    case "customEmoji":
      return { text: `:${suggestion.name}:`, pick: null };
    case "command":
      return { text: `/${suggestion.name}`, pick: null };
    case "choice":
      return { text: suggestion.value, pick: null };
  }
}

// Moves `step` entries through the list and wraps around at the end; null for an empty list.
export function steppedKey(keys: readonly string[], current: string | null, step: 1 | -1): string | null {
  if (keys.length === 0) {
    return null;
  }
  const at = current === null ? -1 : keys.indexOf(current);
  if (at < 0) {
    return keys[step === 1 ? 0 : keys.length - 1] ?? null;
  }
  return keys[(at + step + keys.length) % keys.length] ?? null;
}
