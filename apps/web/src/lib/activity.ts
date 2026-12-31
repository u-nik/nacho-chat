import type { InfiniteData } from "@tanstack/react-query";
import type { components } from "./api/schema";
import { newerMessage } from "./messages.ts";

type Schemas = components["schemas"];
type ActivityEntry = Schemas["ActivityEntry"];
type ActivityKind = Schemas["ActivityKind"];
type ActivityList = Schemas["ActivityList"];
type Message = Schemas["Message"];

// The tabs of the "Activity" view, as its address names them.
export const ACTIVITY_TABS = ["all", "mentions", "threads", "reactions"] as const;
export type ActivityTab = (typeof ACTIVITY_TABS)[number];

export interface ActivityFilter {
  tab: ActivityTab;
  // Only what the person has not read; reactions have no read state.
  unread: boolean;
}

// What the server is asked for. "All" names no kind, so that one that is added later shows there.
const KINDS: Record<ActivityTab, readonly ActivityKind[]> = {
  all: [],
  mentions: ["mention"],
  threads: ["thread"],
  reactions: ["reaction"],
};

// The filter of a tab. "Reactions" shows them all: "Unread only" would leave nothing there.
export function activityFilter(tab: ActivityTab, unread: boolean): ActivityFilter {
  return { tab, unread: unread && tab !== "reactions" };
}

export function activityQuery({ tab, unread }: ActivityFilter): { kind?: ActivityKind[]; unread?: true } {
  const kind = KINDS[tab];
  return { ...(kind.length === 0 ? {} : { kind: [...kind] }), ...(unread ? { unread: true } : {}) };
}

// Whether reactions are among what the filter shows: only then has the person seen them.
export function showsReactions({ tab, unread }: ActivityFilter): boolean {
  return !unread && (tab === "all" || tab === "reactions");
}

// The entries of all pages, each message once: it concerns the person for one reason.
export function activityEntries(list: InfiniteData<ActivityList>): ActivityEntry[] {
  const seen = new Set<string>();
  return list.pages
    .flatMap((page) => page.items)
    .filter((entry) => {
      const known = seen.has(entry.message.id);
      seen.add(entry.message.id);
      return !known;
    });
}

// Up to where the person had seen their activity when the list was read (ActivityList.visitedAt).
export function visitedAt(list: InfiniteData<ActivityList>): string | null {
  return list.pages[0]?.visitedAt ?? null;
}

// The time up to which the list has something the person has not seen before; null if there is nothing.
export function visitDue(list: InfiniteData<ActivityList>): string | null {
  const newest = list.pages[0]?.items[0]?.at;
  return newest !== undefined && isLater(newest, visitedAt(list)) ? newest : null;
}

// Whether a reaction came after the person's last visit. Whatever has a read state goes by that instead.
export function isNewReaction(entry: Pick<ActivityEntry, "kind" | "at">, visited: string | null): boolean {
  return entry.kind === "reaction" && isLater(entry.at, visited);
}

// Both come from the same server, which writes up to six digits of a second and leaves out zeros at the end: the text
// decides only where the milliseconds are the same.
export function isLater(at: string, than: string | null): boolean {
  if (than === null) {
    return true;
  }
  const difference = Date.parse(at) - Date.parse(than);
  return difference === 0 ? fraction(at) > fraction(than) : difference > 0;
}

function fraction(at: string): string {
  return (/\.(\d+)/.exec(at)?.[1] ?? "").padEnd(9, "0");
}

// The person has seen the activity up to `at`, in every page. It never goes back: the answers to two visits may arrive in
// the other order.
export function withVisit(
  list: InfiniteData<ActivityList> | undefined,
  at: string,
): InfiniteData<ActivityList> | undefined {
  return list === undefined
    ? list
    : { ...list, pages: list.pages.map((page) => (isLater(at, page.visitedAt) ? { ...page, visitedAt: at } : page)) };
}

// A message that changed, in the entry that lists it; with a deleted one its entry goes. Who reacted to it comes by
// loading again. A list without it stays as it is.
export function withActivityMessage(
  list: InfiniteData<ActivityList> | undefined,
  message: Message,
): InfiniteData<ActivityList> | undefined {
  if (list === undefined || !list.pages.some((page) => page.items.some((entry) => entry.message.id === message.id))) {
    return list;
  }
  return {
    ...list,
    pages: list.pages.map((page) => ({
      ...page,
      items: page.items.flatMap((entry) => {
        if (entry.message.id !== message.id) {
          return [entry];
        }
        const next = newerMessage(entry.message, message);
        return next.deletedAt === null ? [{ ...entry, message: next }] : [];
      }),
    })),
  };
}

// Whether a message that changed was edited or deleted since `before`, as far as the client knew it; only that takes a
// mention away. The event of a reaction may bring an edit whose own event comes later. Of a message the client does not
// know, the last edit may be long past: a reply in its thread brings the message as well, and so does a reaction to it
// or an acknowledgement (`counted`), and none of them edits it.
export function wasAltered(message: Message, before: Message | null, counted: boolean): boolean {
  if (before !== null) {
    return before.editedAt !== message.editedAt || before.deletedAt !== message.deletedAt;
  }
  if (counted) {
    return false;
  }
  if (message.deletedAt !== null) {
    return true;
  }
  const repliedAt = message.thread?.lastReplyAt;
  return message.editedAt !== null && (repliedAt == null || isLater(message.editedAt, repliedAt));
}

// Where an arrow key leads in a list of `length` rows from the one at `index`; null for another key and beyond either end.
export function rowAfterKey(key: string, index: number, length: number): number | null {
  switch (key) {
    case "ArrowDown":
      return index + 1 < length ? index + 1 : null;
    case "ArrowUp":
      return index > 0 ? index - 1 : null;
    case "Home":
      return length > 0 ? 0 : null;
    case "End":
      return length > 0 ? length - 1 : null;
    default:
      return null;
  }
}
