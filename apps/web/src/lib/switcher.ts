import type { components } from "./api/schema";
import { isMuted, reportedCount } from "./conversations.ts";

type Schemas = components["schemas"];
type Conversation = Schemas["Conversation"];

// Ein Ziel des Schnellwechslers.
export type SwitcherItem =
  // Eine eigene Konversation: ein Channel oder eine Direktnachricht. `unread` ist, was sie meldet; `mentionsOnly`: Sie ist stumm, und die Zahl nennt nur, worin die Person erwähnt ist.
  | {
      kind: "conversation";
      id: string;
      name: string;
      conversationKind: Conversation["kind"];
      unread: number;
      mentionsOnly: boolean;
    }
  // Ein öffentlicher Channel, dem die Person nicht angehört.
  | { kind: "channel"; id: string; name: string }
  // Ein Mitglied: Die Direktnachricht mit ihm öffnet oder entsteht.
  | { kind: "member"; id: string; name: string; avatarUrl: string | null }
  | { kind: "space"; id: string; slug: string; name: string; icon: string; iconUrl: string | null };

export function switcherKey(item: SwitcherItem): string {
  return `${item.kind}:${item.id}`;
}

export interface SwitcherSources {
  // Die eigenen Konversationen des gezeigten Space und wie sie heißen.
  conversations: readonly Conversation[];
  nameOf: (conversation: Conversation) => string;
  // Was der Server zum Getippten gefunden hat: öffentliche Channels und Mitglieder des Space.
  channels: readonly Pick<Conversation, "id" | "name" | "kind" | "archivedAt">[];
  members: readonly Pick<Schemas["Member"], "id" | "name" | "status" | "avatarUrl">[];
  spaces: readonly Pick<Schemas["Space"], "id" | "slug" | "name" | "icon" | "iconUrl" | "deletion">[];
  // Der gezeigte Space und das eigene Mitglied darin; null außerhalb eines Space.
  activeSpaceId: string | null;
  ownMemberId: string | null;
}

export interface SwitcherGroups {
  conversations: SwitcherItem[];
  people: SwitcherItem[];
  channels: SwitcherItem[];
  spaces: SwitcherItem[];
}

// Was mit dem Getippten beginnt, steht vor dem, was es nur enthält; null: passt nicht.
function rank(name: string, wanted: string): number | null {
  const lower = name.toLowerCase();
  if (lower.startsWith(wanted)) {
    return 0;
  }
  return lower.includes(wanted) ? 1 : null;
}

function ranked<Item extends { name: string }>(items: readonly Item[], wanted: string, locale: string): Item[] {
  const collator = new Intl.Collator(locale, { numeric: true, sensitivity: "base" });
  return items
    .flatMap((item) => {
      const order = rank(item.name, wanted);
      return order === null ? [] : [{ item, order }];
    })
    .sort((left, right) => left.order - right.order || collator.compare(left.item.name, right.item.name))
    .map((entry) => entry.item);
}

// Die Ziele zu dem, was im Schnellwechsler getippt ist, je Gruppe höchstens `limit`. Ohne Eingabe: die eigenen Konversationen, Ungelesenes zuerst, und die anderen Spaces. Channels und Personen sucht der Server; sie erscheinen erst mit einer Eingabe.
export function switcherGroups(sources: SwitcherSources, query: string, locale: string, limit: number): SwitcherGroups {
  const wanted = query.trim().toLowerCase();
  const own = sources.conversations.map((conversation): SwitcherItem & { kind: "conversation" } => ({
    kind: "conversation",
    id: conversation.id,
    name: sources.nameOf(conversation),
    conversationKind: conversation.kind,
    unread: reportedCount(conversation),
    mentionsOnly: isMuted(conversation),
  }));
  const conversations = ranked(own, wanted, locale);
  if (wanted === "") {
    // Die Reihenfolge nach Namen bleibt; Ungelesenes rückt davor.
    conversations.sort((left, right) => Number(right.unread > 0) - Number(left.unread > 0));
  }
  const joined = new Set(sources.conversations.map((conversation) => conversation.id));
  // Wer schon eine Direktnachricht zu zweit hat, steht mit ihr bei den Konversationen.
  const direct = new Set(
    sources.conversations
      .filter((conversation) => conversation.kind === "dm")
      .flatMap((conversation) => conversation.participants.map((participant) => participant.id)),
  );
  const people =
    wanted === ""
      ? []
      : sources.members.filter(
          (member) =>
            member.status === "active" &&
            member.name !== "" &&
            member.id !== sources.ownMemberId &&
            !direct.has(member.id),
        );
  const channels =
    wanted === ""
      ? []
      : sources.channels.filter(
          (channel) => channel.kind === "public" && channel.archivedAt === null && !joined.has(channel.id),
        );
  const spaces = sources.spaces.filter((space) => space.id !== sources.activeSpaceId && space.deletion == null);
  return {
    conversations: conversations.slice(0, limit),
    people: ranked(people, wanted, locale)
      .slice(0, limit)
      .map((member) => ({ kind: "member", id: member.id, name: member.name, avatarUrl: member.avatarUrl })),
    channels: ranked(channels, wanted, locale)
      .slice(0, limit)
      .map((channel) => ({ kind: "channel", id: channel.id, name: channel.name })),
    spaces: ranked(spaces, wanted, locale)
      .slice(0, limit)
      .map((space) => ({
        kind: "space",
        id: space.id,
        slug: space.slug,
        name: space.name,
        icon: space.icon,
        iconUrl: space.iconUrl,
      })),
  };
}
