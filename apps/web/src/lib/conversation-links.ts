import { LIMITS } from "../constants/limits.ts";
import type { Schema } from "../types/schema.ts";
import { moveEntry } from "./channel-groups.ts";
import { webAddressProblem } from "./integration-address.ts";
import { withScheme } from "./markdown.ts";
import { lengthOf, trimSpace } from "./text.ts";

// The links below a conversation's header (specification 3.33). The checks mirror the server's and are never stricter.

type ConversationLink = Schema<"ConversationLink">;
type ConversationLinkList = Schema<"ConversationLinkList">;

// A type, not an interface: the record form needs its index signature.
export type LinkDraft = {
  title: string;
  url: string;
  // Empty for none.
  emoji: string;
};

export const EMPTY_LINK_DRAFT: LinkDraft = { title: "", url: "", emoji: "" };

export function linkDraft(link: ConversationLink): LinkDraft {
  return { title: link.title, url: link.url, emoji: link.emoji ?? "" };
}

// 1 to 80 characters, without whitespace at the edges.
export function linkTitleProblem(title: string): "required" | "too_long" | null {
  const value = trimSpace(title);
  if (value === "") {
    return "required";
  }
  return lengthOf(value) > LIMITS.linkTitleLength ? "too_long" : null;
}

// What is typed as an address leads to a page: http or https, also typed without the scheme; without credentials.
export function linkUrlProblem(url: string): "required" | "too_long" | "invalid" | null {
  return webAddressProblem(withScheme(url), LIMITS.linkUrlLength);
}

export function linkCreate(draft: LinkDraft): Schema<"ConversationLinkCreate"> {
  return {
    title: trimSpace(draft.title),
    url: withScheme(draft.url),
    ...(draft.emoji === "" ? {} : { emoji: draft.emoji }),
  };
}

// Only what the person changed goes to the server.
export function linkUpdate(changes: Partial<LinkDraft>): Schema<"ConversationLinkUpdate"> {
  return {
    ...(changes.title === undefined ? {} : { title: trimSpace(changes.title) }),
    ...(changes.url === undefined ? {} : { url: withScheme(changes.url) }),
    ...(changes.emoji === undefined ? {} : { emoji: changes.emoji }),
  };
}

// The list with a link the server has just saved: in its place, or at the end if it is new.
export function withLink(
  list: ConversationLinkList | null | undefined,
  saved: ConversationLink,
): ConversationLinkList | null | undefined {
  if (list === undefined || list === null) {
    return list;
  }
  const known = list.items.some((link) => link.id === saved.id);
  return {
    ...list,
    items: known ? list.items.map((link) => (link.id === saved.id ? saved : link)) : [...list.items, saved],
  };
}

export type LinkChange = { kind: "move"; linkId: string; position: number } | { kind: "remove"; linkId: string };

// The list as a change leaves it, before the server answers. The position counts without the moved link, as the server
// counts it (putConversationLinkPosition).
export function expectedLinks(list: ConversationLinkList, change: LinkChange): ConversationLinkList {
  return {
    ...list,
    items:
      change.kind === "move"
        ? moveEntry(list.items, change.linkId, change.position)
        : list.items.filter((link) => link.id !== change.linkId),
  };
}
