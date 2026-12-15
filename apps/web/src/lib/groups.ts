import { LIMITS } from "../constants/limits.ts";
import type { Group, GroupDraft, GroupList, Schema } from "../types/index.ts";
import { channelNameProblem } from "./channels.ts";
import { splitMentions } from "./mentions.ts";
import { lengthOf, storedText, trimSpace } from "./text.ts";
import { nameProblem } from "./validation.ts";

// User groups (specification 3.21): a handle that a message mentions, a name, a description and members.

export const EMPTY_GROUP_DRAFT: GroupDraft = { handle: "", name: "", description: "" };

export function groupDraft(group: Group): GroupDraft {
  return { handle: group.handle, name: group.name, description: group.description };
}

// `@channel` and `@here` address everybody: a group of that handle would read like them.
const RESERVED_HANDLES: readonly string[] = ["channel", "here"];

// A handle follows the rules of a channel name (the typing aid as well) and is none of the reserved words; only the
// server knows whether it is taken. Expects it without whitespace at the edges.
export function groupHandleProblem(handle: string): "required" | "too_long" | "invalid" | "reserved" | null {
  return (
    channelNameProblem(handle, LIMITS.groupHandleLength) ?? (RESERVED_HANDLES.includes(handle) ? "reserved" : null)
  );
}

// The name is required, like a Space's; expects it without whitespace at the edges.
export function groupNameProblem(name: string): "required" | "too_long" | null {
  return nameProblem(name);
}

export function groupDescriptionProblem(description: string): "too_long" | null {
  return lengthOf(storedText(description)) > LIMITS.groupDescriptionLength ? "too_long" : null;
}

// Whether the draft can go to the server as it is; the server checks the rest.
export function groupDraftProblems(draft: GroupDraft): {
  handle: ReturnType<typeof groupHandleProblem>;
  name: ReturnType<typeof groupNameProblem>;
  description: ReturnType<typeof groupDescriptionProblem>;
} {
  return {
    handle: groupHandleProblem(trimSpace(draft.handle)),
    name: groupNameProblem(trimSpace(draft.name)),
    description: groupDescriptionProblem(draft.description),
  };
}

// What "Create group" sends: the description only if it contains something.
export function groupCreate(draft: GroupDraft): Schema<"GroupCreate"> {
  const description = storedText(draft.description);
  return {
    handle: trimSpace(draft.handle),
    name: trimSpace(draft.name),
    ...(description === "" ? {} : { description }),
  };
}

// Only what has changed goes to the server: this keeps what others saved in other fields in the meantime.
export function groupUpdate(changes: Partial<GroupDraft>): Schema<"GroupUpdate"> {
  return {
    ...(changes.handle === undefined ? {} : { handle: trimSpace(changes.handle) }),
    ...(changes.name === undefined ? {} : { name: trimSpace(changes.name) }),
    ...(changes.description === undefined ? {} : { description: storedText(changes.description) }),
  };
}

// The order of the server (by handle, digits as numbers, docs/specification.md 5.6).
const HANDLE_ORDER = new Intl.Collator("und", { numeric: true });

function byHandle(left: Group, right: Group): number {
  return HANDLE_ORDER.compare(left.handle, right.handle) || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0);
}

// The list with the group as the server now has it: a new one takes its place by handle, a changed one moves there.
export function withGroup(list: GroupList | undefined, group: Group): GroupList | undefined {
  if (list === undefined) {
    return list;
  }
  const items = [...list.items.filter((entry) => entry.id !== group.id), group].sort(byHandle);
  return { ...list, items };
}

export function withoutGroup(list: GroupList | undefined, groupId: string): GroupList | undefined {
  return list === undefined ? list : { ...list, items: list.items.filter((entry) => entry.id !== groupId) };
}

// A group's member count after the person added or removed someone; the next fetch brings the server's.
export function withMemberCount(list: GroupList | undefined, groupId: string, delta: number): GroupList | undefined {
  if (list === undefined) {
    return list;
  }
  return {
    ...list,
    items: list.items.map((entry) =>
      entry.id === groupId ? { ...entry, memberCount: Math.max(entry.memberCount + delta, 0) } : entry,
    ),
  };
}

// The groups a message tells about. In a conversation with guests an event names no group although its text does: it
// is the same for everybody there, and a guest sees no group (specification 5.8). The groups then come from the text,
// each once; a guest's own token names none, because the server lets a guest mention no group (3.3).
export function groupsToldBy(message: {
  body: string;
  groupMentions: readonly { id: string }[];
  author: { guest?: boolean };
}): readonly { id: string }[] {
  if (message.groupMentions.length > 0 || message.author.guest === true) {
    return message.groupMentions;
  }
  const ids = new Set<string>();
  for (const part of splitMentions(message.body)) {
    if (part.kind === "group") {
      ids.add(part.id);
    }
  }
  return [...ids].map((id) => ({ id }));
}

// Whether a new message mentions the person through one of its groups, as far as the groups of the Space are known:
// null if the list is not loaded, an event has marked it as outdated (`outdated`) or it lacks one of them (it is older
// than the group). Whom a group mention reaches is decided by the server at the moment of sending; the person's
// membership as the list has it now is the same as long as no event is pending.
export function mentionedThroughGroups(
  groups: GroupList | undefined,
  mentioned: readonly { id: string }[],
  outdated = false,
): boolean | null {
  if (mentioned.length === 0) {
    return false;
  }
  if (groups === undefined || outdated) {
    return null;
  }
  const known = mentioned.map((group) => groups.items.find((entry) => entry.id === group.id));
  if (known.some((group) => group?.belongs === true)) {
    return true;
  }
  return known.includes(undefined) ? null : false;
}
