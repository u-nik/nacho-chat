import { LIMITS } from "../constants/limits.ts";
import type { components } from "./api/schema";
import { reportedUnread } from "./conversations.ts";
import { lengthOf } from "./text.ts";

type ChannelGroup = components["schemas"]["ChannelGroup"];
type Conversation = components["schemas"]["Conversation"];

// A group as the sidebar shows it: its channels in the person's order, and what a collapsed group sums up of them.
export interface GroupView {
  group: ChannelGroup;
  channels: Conversation[];
  // By the rules of the Space rail: a muted channel counts only its mentions.
  unread: number;
  mentions: number;
}

export interface GroupedChannels {
  groups: GroupView[];
  // The channels in no group, in the order they came.
  channels: Conversation[];
}

// The channels of the sidebar with the person's groups (specification 3.24): the groups first, in their order, each
// with its channels in theirs, then the channels in no group. A group names only channels the person belongs to; one
// the list does not know (left, or not loaded yet) is left out, and a channel shows in one group at most.
export function groupChannels(groups: readonly ChannelGroup[], channels: readonly Conversation[]): GroupedChannels {
  const byId = new Map(channels.map((channel) => [channel.id, channel]));
  const placed = new Set<string>();
  const views = groups.map((group) => {
    const members = group.conversationIds.flatMap((id) => {
      const channel = byId.get(id);
      if (channel === undefined || placed.has(id)) {
        return [];
      }
      placed.add(id);
      return [channel];
    });
    return {
      group,
      channels: members,
      unread: members.reduce((sum, channel) => sum + reportedUnread(channel), 0),
      mentions: members.reduce((sum, channel) => sum + (channel.membership?.mentionCount ?? 0), 0),
    };
  });
  return { groups: views, channels: channels.filter((channel) => !placed.has(channel.id)) };
}

// The order in which the shortcuts move through the sidebar: as it is shown. The channels of a collapsed group are
// skipped, unless the step goes only to what is unread, or the person stands in one of them.
export function sidebarOrder(
  grouped: GroupedChannels,
  directs: readonly Conversation[],
  currentId: string | null,
  unreadOnly: boolean,
): Conversation[] {
  const inGroups = grouped.groups.flatMap((view) =>
    view.group.collapsed && !unreadOnly ? view.channels.filter((channel) => channel.id === currentId) : view.channels,
  );
  return [...inGroups, ...grouped.channels, ...directs];
}

// The group a channel is in; null for none.
export function groupOf(groups: readonly ChannelGroup[], conversationId: string): ChannelGroup | null {
  return groups.find((group) => group.conversationIds.includes(conversationId)) ?? null;
}

function insertAt<T>(items: readonly T[], item: T, position: number | undefined): T[] {
  const at = position === undefined ? items.length : Math.min(Math.max(position, 0), items.length);
  return [...items.slice(0, at), item, ...items.slice(at)];
}

// The groups after a channel went into one, as the server does it (putChannelGroupChannel): out of every group, then
// into this one at `position`, counted without it, or at its end.
export function placeChannel(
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

// The groups after a channel left its group (deleteChannelGroupChannel).
export function releaseChannel(groups: readonly ChannelGroup[], conversationId: string): ChannelGroup[] {
  return groups.map((group) => ({
    ...group,
    conversationIds: group.conversationIds.filter((id) => id !== conversationId),
  }));
}

// The groups after one moved to `position` among them (updateChannelGroup).
export function moveGroup(groups: readonly ChannelGroup[], groupId: string, position: number): ChannelGroup[] {
  const moved = groups.find((group) => group.id === groupId);
  if (moved === undefined) {
    return [...groups];
  }
  return insertAt(
    groups.filter((group) => group.id !== groupId),
    moved,
    position,
  );
}

// Where a channel dropped at `insertion` (a gap of the list as shown, 0 before the first entry) goes, counted as the
// server counts: in the list without the dragged channel.
export function dropPosition(ids: readonly string[], draggedId: string, insertion: number): number {
  const from = ids.indexOf(draggedId);
  return from >= 0 && from < insertion ? insertion - 1 : insertion;
}

// Where the insertion line of a list that takes a dropped channel shows at the entry at `index` of `count`: above it
// for the gap before it, below the last one for the gap at the end.
export function dropMark(insertion: number | null, index: number, count: number): "before" | "after" | undefined {
  if (insertion === index) {
    return "before";
  }
  return insertion === count && index === count - 1 ? "after" : undefined;
}

// A group's name as the server checks it (createChannelGroup): 1 to 80 characters. Expects it without whitespace at the
// edges (trimSpace); whether the server can display it, only the server says.
export function channelGroupNameProblem(name: string): "required" | "too_long" | null {
  if (name === "") {
    return "required";
  }
  return lengthOf(name) > LIMITS.channelGroupNameLength ? "too_long" : null;
}

// What a person changes about their groups, as the routes of specification 3.24 take it.
export type ChannelGroupChange =
  | { kind: "create"; name: string; conversationId?: string }
  | { kind: "update"; groupId: string; name?: string; collapsed?: boolean; position?: number }
  | { kind: "delete"; groupId: string }
  | { kind: "place"; conversationId: string; groupId: string; position?: number }
  | { kind: "release"; conversationId: string; groupId: string };

// The groups as a change leaves them, before the server answers. A new group waits for its ID (withCreatedGroup).
export function expectedGroups(groups: readonly ChannelGroup[], change: ChannelGroupChange): ChannelGroup[] {
  switch (change.kind) {
    case "create":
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
      return placeChannel(groups, change.conversationId, change.groupId, change.position);
    case "release":
      return releaseChannel(groups, change.conversationId);
  }
}

// The groups with the one the server has just created, at their end: the channel it took along left its group for it.
export function withCreatedGroup(groups: readonly ChannelGroup[], created: ChannelGroup): ChannelGroup[] {
  const others = groups
    .filter((group) => group.id !== created.id)
    .map((group) => ({
      ...group,
      conversationIds: group.conversationIds.filter((id) => !created.conversationIds.includes(id)),
    }));
  return [...others, created];
}
