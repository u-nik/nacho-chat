import { LIMITS } from "../constants/limits.ts";
import type { components } from "./api/schema";
import { type ConversationSections, mentionTotal, unreadTotal } from "./conversations.ts";
import { lengthOf } from "./text.ts";

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
// An emoji, also one of several code points (a flag, a family, one with a skin tone, a keycap): it starts with a
// pictograph shown as an emoji, not as text (©, ®, ™ are text unless followed by U+FE0F; ✌ takes a skin tone without
// it), with a flag's letter, or with a keycap's digit. A pictograph the browser's Unicode has not assigned yet is a
// newer emoji than it knows; one it has assigned without emoji presentation (★, ♪) is text, unless U+FE0F follows it
// as it may follow ©.
const PICTOGRAPH =
  /^(?:\p{Emoji_Presentation}|\p{Extended_Pictographic}[\uFE0F\p{Emoji_Modifier}]|(?=\p{Cn})\p{Extended_Pictographic}|\p{Regional_Indicator}|[#*0-9]\uFE0F?\u20E3)/u;
const LEADING_SPACE = /^\p{White_Space}+/u;

type ChannelGroup = components["schemas"]["ChannelGroup"];
type ChannelGroupList = components["schemas"]["ChannelGroupList"];
type Conversation = components["schemas"]["Conversation"];
type SidebarSection = components["schemas"]["SidebarSection"];
type SidebarSectionName = components["schemas"]["SidebarSectionName"];

// A group as the sidebar shows it: its channels and direct messages in the person's order, and what a collapsed group
// sums up of them.
export interface GroupView {
  group: ChannelGroup;
  conversations: Conversation[];
  // By the rules of the Space rail: a muted conversation counts only its mentions.
  unread: number;
  mentions: number;
}

// The person's groups, and next to them the favorites and what is in no group, in the order it came.
export interface GroupedConversations extends ConversationSections {
  groups: GroupView[];
}

// The conversations of the sidebar with the person's groups (specification 3.24): the groups first, in their order, each
// with its conversations in theirs, then the channels and the direct messages in no group. A group names only
// conversations the person belongs to; one that is in neither list (left, not loaded yet, or shown in "Favorites") is
// left out, and a conversation shows in one group at most.
export function groupConversations(
  groups: readonly ChannelGroup[],
  { favorites, channels, directs }: ConversationSections,
): GroupedConversations {
  const byId = new Map([...channels, ...directs].map((conversation) => [conversation.id, conversation]));
  const placed = new Set<string>();
  const views = groups.map((group) => {
    const conversations = group.conversationIds.flatMap((id) => {
      const conversation = byId.get(id);
      if (conversation === undefined || placed.has(id)) {
        return [];
      }
      placed.add(id);
      return [conversation];
    });
    return { group, conversations, unread: unreadTotal(conversations), mentions: mentionTotal(conversations) };
  });
  const inNone = (conversation: Conversation) => !placed.has(conversation.id);
  return { favorites, groups: views, channels: channels.filter(inNone), directs: directs.filter(inNone) };
}

// Whether the person has collapsed "Favorites", "Channels" or "Direct messages" (specification 3.24). null: the server
// does not name the section, as one of the previous release does not; then it is open and stays so.
export function sectionState(
  sections: readonly SidebarSection[] | undefined,
  name: SidebarSectionName,
): boolean | null {
  return sections?.find((entry) => entry.section === name)?.collapsed ?? null;
}

// The sections with one of them collapsed or expanded, the others as they were.
export function withSection(
  sections: readonly SidebarSection[] | undefined,
  name: SidebarSectionName,
  collapsed: boolean,
): SidebarSection[] {
  const others = (sections ?? []).filter((entry) => entry.section !== name);
  return [...others, { section: name, collapsed }];
}

// The order in which the shortcuts move through the sidebar: as it is shown. The conversations of a collapsed group or
// section are skipped, unless the step goes only to what is unread, or the person stands in one of them.
export function sidebarOrder(
  grouped: GroupedConversations,
  currentId: string | null,
  unreadOnly: boolean,
  sections: readonly SidebarSection[] | undefined,
): Conversation[] {
  const shown = (conversations: readonly Conversation[], collapsed: boolean) =>
    collapsed && !unreadOnly ? conversations.filter((conversation) => conversation.id === currentId) : conversations;
  const inGroups = grouped.groups.flatMap((view) => shown(view.conversations, view.group.collapsed));
  const inSection = (name: SidebarSectionName) => shown(grouped[name], sectionState(sections, name) === true);
  return [...inSection("favorites"), ...inGroups, ...inSection("channels"), ...inSection("directs")];
}

// The group a conversation is in; null for none.
export function groupOf(groups: readonly ChannelGroup[], conversationId: string): ChannelGroup | null {
  return groups.find((group) => group.conversationIds.includes(conversationId)) ?? null;
}

function insertAt<T>(items: readonly T[], item: T, position: number | undefined): T[] {
  const at = position === undefined ? items.length : Math.min(Math.max(position, 0), items.length);
  return [...items.slice(0, at), item, ...items.slice(at)];
}

// The groups after a conversation went into one, as the server does it (putChannelGroupChannel): out of every group, then
// into this one at `position`, counted without it, or at its end.
export function placeConversation(
  groups: readonly ChannelGroup[],
  conversationId: string,
  groupId: string,
  position?: number,
): ChannelGroup[] {
  return groups.map((group) => {
    const rest = group.conversationIds.filter((id) => id !== conversationId);
    return group.id === groupId
      ? { ...group, conversationIds: insertAt(rest, conversationId, position) }
      : { ...group, conversationIds: rest };
  });
}

// The groups after a conversation left its group (deleteChannelGroupChannel).
export function releaseConversation(groups: readonly ChannelGroup[], conversationId: string): ChannelGroup[] {
  return groups.map((group) => ({
    ...group,
    conversationIds: group.conversationIds.filter((id) => id !== conversationId),
  }));
}

// A list after one of its entries moved to `position`, counted without it.
export function moveEntry<T extends { id: string }>(entries: readonly T[], id: string, position: number): T[] {
  const moved = entries.find((entry) => entry.id === id);
  if (moved === undefined) {
    return [...entries];
  }
  return insertAt(
    entries.filter((entry) => entry.id !== id),
    moved,
    position,
  );
}

// The groups after one moved to `position` among them (updateChannelGroup).
export function moveGroup(groups: readonly ChannelGroup[], groupId: string, position: number): ChannelGroup[] {
  return moveEntry(groups, groupId, position);
}

// Where an entry dropped at `insertion` (a gap of the list as shown, 0 before the first entry) goes, counted as the
// server counts: in the list without the dragged entry.
export function dropPosition(ids: readonly string[], draggedId: string, insertion: number): number {
  const from = ids.indexOf(draggedId);
  return from >= 0 && from < insertion ? insertion - 1 : insertion;
}

// The place in the whole group for a conversation that goes to `position` among those shown there, both counted without
// it. A group also holds what "Favorites" shows meanwhile: the dropped one goes right before the shown conversation below
// the gap, or to the group's end.
export function placeInGroup(
  group: Pick<ChannelGroup, "conversationIds">,
  shownIds: readonly string[],
  conversationId: string,
  position: number,
): number {
  const others = group.conversationIds.filter((id) => id !== conversationId);
  const next = shownIds.filter((id) => id !== conversationId)[position];
  return next === undefined ? others.length : others.indexOf(next);
}

// Where the insertion line of a list that takes a dropped entry shows at the entry at `index` of `count`: above it
// for the gap before it, below the last one for the gap at the end.
export function dropMark(insertion: number | null, index: number, count: number): "before" | "after" | undefined {
  if (insertion === index) {
    return "before";
  }
  return insertion === count && index === count - 1 ? "after" : undefined;
}

// The name with an emoji at its start, the way the designs show a group ("🚀 Release"): one that is already there gives
// way to it, the rest of the name stays.
export function withLeadingEmoji(name: string, emoji: string): string {
  const first = graphemes.segment(name)[Symbol.iterator]().next();
  const rest =
    first.done === true || !PICTOGRAPH.test(first.value.segment) ? name : name.slice(first.value.segment.length);
  const words = rest.replace(LEADING_SPACE, "");
  return words === "" ? emoji : `${emoji} ${words}`;
}

// A group's name as the server checks it (createChannelGroup): 1 to 80 characters. Expects it without whitespace at the
// edges (trimSpace); whether the server can display it, only the server says.
export function channelGroupNameProblem(name: string): "required" | "too_long" | null {
  if (name === "") {
    return "required";
  }
  return lengthOf(name) > LIMITS.channelGroupNameLength ? "too_long" : null;
}

// What a person changes about their groups and sections, as the routes of specification 3.24 take it.
export type ChannelGroupChange =
  | { kind: "create"; name: string; conversationId?: string }
  | { kind: "update"; groupId: string; name?: string; collapsed?: boolean; position?: number }
  | { kind: "delete"; groupId: string }
  | { kind: "place"; conversationId: string; groupId: string; position?: number }
  | { kind: "release"; conversationId: string; groupId: string }
  | { kind: "section"; section: SidebarSectionName; collapsed: boolean };

// The groups as a change leaves them, before the server answers. A new group waits for its ID (withCreatedGroup).
export function expectedGroups(groups: readonly ChannelGroup[], change: ChannelGroupChange): ChannelGroup[] {
  switch (change.kind) {
    case "create":
    case "section":
      return [...groups];
    case "update": {
      const { groupId, name, collapsed, position } = change;
      const changed = groups.map((group) =>
        group.id === groupId
          ? { ...group, ...(name === undefined ? {} : { name }), ...(collapsed === undefined ? {} : { collapsed }) }
          : group,
      );
      return position === undefined ? changed : moveGroup(changed, groupId, position);
    }
    case "delete":
      return groups.filter((group) => group.id !== change.groupId);
    case "place":
      return placeConversation(groups, change.conversationId, change.groupId, change.position);
    case "release":
      return releaseConversation(groups, change.conversationId);
  }
}

// The list as a change leaves it, before the server answers: its groups, and its sections.
export function expectedList(list: ChannelGroupList, change: ChannelGroupChange): ChannelGroupList {
  return change.kind === "section"
    ? { ...list, sections: withSection(list.sections, change.section, change.collapsed) }
    : { ...list, items: expectedGroups(list.items, change) };
}

// The groups with the one the server has just created, at their end: the conversation it took along left its group for
// it.
export function withCreatedGroup(groups: readonly ChannelGroup[], created: ChannelGroup): ChannelGroup[] {
  const others = groups
    .filter((group) => group.id !== created.id)
    .map((group) => ({
      ...group,
      conversationIds: group.conversationIds.filter((id) => !created.conversationIds.includes(id)),
    }));
  return [...others, created];
}
