import type { components } from "./api/schema";
import { isMuted, reportedCount, withBot } from "./conversations.ts";
import { externalSpaceOf } from "./members.ts";
import { isInUse } from "./spaces.ts";

type Schemas = components["schemas"];
type Conversation = Schemas["Conversation"];

// A destination of the quick switcher.
export type SwitcherItem =
  // One of the person's own conversations: a channel or a direct message. `unread` is what it reports; `mentionsOnly`:
  // it is muted, and the number counts only where the person is mentioned.
  | {
      kind: "conversation";
      id: string;
      name: string;
      conversationKind: Conversation["kind"];
      unread: number;
      mentionsOnly: boolean;
      // A direct message with a bot (3.22).
      bot: boolean;
    }
  // A public channel the person does not belong to.
  | { kind: "channel"; id: string; name: string }
  // A member: the direct message with them opens or is created. `bot`: the member is a bot (3.22); `externalSpace`:
  // the Space of somebody of another Space (3.27), null for everybody of this one.
  | { kind: "member"; id: string; name: string; avatarUrl: string | null; bot: boolean; externalSpace: string | null }
  | { kind: "space"; id: string; slug: string; name: string; icon: string; iconUrl: string | null };

export function switcherKey(item: SwitcherItem): string {
  return `${item.kind}:${item.id}`;
}

export interface SwitcherSources {
  // The person's own conversations in the shown Space and what they are called.
  conversations: readonly Conversation[];
  nameOf: (conversation: Conversation) => string;
  // What the server found for what was typed: public channels and members of the Space.
  channels: readonly Pick<Conversation, "id" | "name" | "kind" | "archivedAt">[];
  members: readonly (Pick<Schemas["Member"], "id" | "name" | "status" | "avatarUrl"> &
    Partial<Pick<Schemas["Member"], "kind" | "externalSpace">>)[];
  spaces: readonly Pick<Schemas["Space"], "id" | "slug" | "name" | "icon" | "iconUrl" | "deletion" | "suspension">[];
  // The shown Space and the person's own member in it; null outside a Space.
  activeSpaceId: string | null;
  ownMemberId: string | null;
}

export interface SwitcherGroups {
  conversations: SwitcherItem[];
  people: SwitcherItem[];
  channels: SwitcherItem[];
  spaces: SwitcherItem[];
}

// What starts with what was typed comes before what only contains it; null: no match.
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

// The destinations for what is typed in the quick switcher, at most `limit` per group. Without input: the person's own
// conversations, unread ones first, and the other Spaces. The server searches channels and people; they appear only
// once something is typed.
export function switcherGroups(sources: SwitcherSources, query: string, locale: string, limit: number): SwitcherGroups {
  const wanted = query.trim().toLowerCase();
  const own = sources.conversations.map((conversation): SwitcherItem & { kind: "conversation" } => ({
    kind: "conversation",
    id: conversation.id,
    name: sources.nameOf(conversation),
    conversationKind: conversation.kind,
    unread: reportedCount(conversation),
    mentionsOnly: isMuted(conversation),
    bot: sources.ownMemberId !== null && withBot(conversation, sources.ownMemberId),
  }));
  const conversations = ranked(own, wanted, locale);
  if (wanted === "") {
    // The order by name stays; unread conversations move ahead.
    conversations.sort((left, right) => Number(right.unread > 0) - Number(left.unread > 0));
  }
  const joined = new Set(sources.conversations.map((conversation) => conversation.id));
  // Whoever already has a one-to-one direct message is listed with it among the conversations.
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
  const spaces = sources.spaces.filter((space) => space.id !== sources.activeSpaceId && isInUse(space));
  return {
    conversations: conversations.slice(0, limit),
    people: ranked(people, wanted, locale)
      .slice(0, limit)
      .map((member) => ({
        kind: "member",
        id: member.id,
        name: member.name,
        avatarUrl: member.avatarUrl,
        bot: member.kind === "bot",
        externalSpace: externalSpaceOf(member),
      })),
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
