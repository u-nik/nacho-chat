import type { components } from "./api/schema";
import { isChannel } from "./conversations.ts";
import { type EmojiEntry, inSkinTone, searchEmoji } from "./emoji.ts";
import type { MentionPick } from "./mentions.ts";
import { pickText } from "./mentions.ts";

type Schemas = components["schemas"];
type EmojiSkinTone = Schemas["EmojiSkinTone"];

// An entry in one of the composer's suggestion lists (`@`, `#`, `:`, `/`).
export type Suggestion =
  | { kind: "member"; id: string; name: string; avatarUrl: string | null }
  // All members of the conversation (`channel`) or those who are present right now (`here`).
  | { kind: "broadcast"; scope: "channel" | "here" }
  | { kind: "channel"; id: string; name: string; private: boolean }
  | { kind: "emoji"; emoji: string; label: string }
  | { kind: "command"; name: string; usage: string; description: string };

// What the list recognizes an entry by.
export function suggestionKey(suggestion: Suggestion): string {
  switch (suggestion.kind) {
    case "member":
    case "channel":
      return `${suggestion.kind}:${suggestion.id}`;
    case "broadcast":
      return `broadcast:${suggestion.scope}`;
    case "emoji":
      return `emoji:${suggestion.emoji}`;
    case "command":
      return `command:${suggestion.name}`;
  }
}

const SCOPES = ["channel", "here"] as const;

// `@channel` and `@here`, as far as what was typed matches them.
export function broadcastSuggestions(query: string): Suggestion[] {
  const wanted = query.toLowerCase();
  return SCOPES.filter((scope) => scope.startsWith(wanted)).map((scope) => ({ kind: "broadcast", scope }));
}

// The previous matches while the response for what is typed now is pending: whoever's name contains what was typed
// stays (the server searches the same way). Otherwise Enter would insert a name unrelated to what was typed.
export function stillMatching<T extends { name: string }>(members: readonly T[], query: string): T[] {
  const wanted = query.toLowerCase();
  return members.filter((member) => member.name.toLowerCase().includes(wanted));
}

// Members who can be mentioned: whoever is deactivated or removed no longer reads anything.
export function memberSuggestions(
  members: readonly Pick<Schemas["Member"], "id" | "name" | "status" | "avatarUrl">[],
): Suggestion[] {
  return members
    .filter((member) => member.status === "active" && member.name !== "")
    .map((member) => ({ kind: "member", id: member.id, name: member.name, avatarUrl: member.avatarUrl }));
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
    }));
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
    case "broadcast":
      return { text: `@${suggestion.scope}`, pick: null };
    case "emoji":
      return { text: suggestion.emoji, pick: null };
    case "command":
      return { text: `/${suggestion.name}`, pick: null };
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
