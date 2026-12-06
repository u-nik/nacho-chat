import type { components } from "./api/schema";
import { isChannel } from "./conversations.ts";
import type { MentionPick } from "./mentions.ts";
import { pickText } from "./mentions.ts";

type Schemas = components["schemas"];

// Ein Eintrag einer Auswahlliste des Eingabefelds (`@`, `#`, `:`, `/`).
export type Suggestion =
  | { kind: "member"; id: string; name: string; avatarUrl: string | null }
  // Alle Mitglieder der Konversation (`channel`) oder die, die gerade da sind (`here`).
  | { kind: "broadcast"; scope: "channel" | "here" }
  | { kind: "channel"; id: string; name: string; private: boolean }
  | { kind: "emoji"; emoji: string; label: string }
  | { kind: "command"; name: string; usage: string; description: string };

// Woran die Liste einen Eintrag wiedererkennt.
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

// `@channel` und `@here`, soweit das Getippte zu ihnen passt.
export function broadcastSuggestions(query: string): Suggestion[] {
  const wanted = query.toLowerCase();
  return SCOPES.filter((scope) => scope.startsWith(wanted)).map((scope) => ({ kind: "broadcast", scope }));
}

// Die Treffer von eben, solange die Antwort zum jetzt Getippten aussteht: Es bleibt, wessen Name das Getippte enthält (so sucht auch der Server). Sonst setzte Enter einen Namen ein, der mit dem Getippten nichts zu tun hat.
export function stillMatching<T extends { name: string }>(members: readonly T[], query: string): T[] {
  const wanted = query.toLowerCase();
  return members.filter((member) => member.name.toLowerCase().includes(wanted));
}

// Mitglieder, die sich erwähnen lassen: Wer deaktiviert oder entfernt ist, liest nichts mehr.
export function memberSuggestions(
  members: readonly Pick<Schemas["Member"], "id" | "name" | "status" | "avatarUrl">[],
): Suggestion[] {
  return members
    .filter((member) => member.status === "active" && member.name !== "")
    .map((member) => ({ kind: "member", id: member.id, name: member.name, avatarUrl: member.avatarUrl }));
}

type Channel = Pick<Schemas["Conversation"], "id" | "name" | "kind" | "archivedAt">;

// Channels, deren Name das Getippte enthält: zuerst die eigenen, dann weitere öffentliche. Archivierte und Direktnachrichten bleiben draußen.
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
  // Was mit dem Getippten beginnt, steht vor dem, was es nur enthält.
  const starts = (suggestion: Suggestion) =>
    suggestion.kind === "channel" && suggestion.name.toLowerCase().startsWith(wanted) ? 0 : 1;
  return all.sort((left, right) => starts(left) - starts(right)).slice(0, limit);
}

// Die Commands, deren Name mit dem Getippten beginnt.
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
  // Was an die Stelle des Getippten tritt.
  text: string;
  // Die Kennung hinter einem eingesetzten Namen; null, wo der Text für sich steht.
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

// Geht in der Liste um `step` weiter und am Ende wieder von vorn; null bei leerer Liste.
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
