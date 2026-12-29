import { NAME_MAX_LENGTH } from "../constants/limits.ts";
import type { components } from "./api/schema";

type Member = components["schemas"]["Member"];
type Permission = components["schemas"]["Permission"];

// A member's name as displayed; for a deleted account it is empty, and the fallback text appears instead.
export function memberLabel(member: Pick<Member, "name">, fallback: string): string {
  return member.name === "" ? fallback : member.name;
}

// The Space a member of the kind `external` belongs to (docs/specification.md 3.27), shown next to their name wherever
// they appear; null for everybody of this Space. An empty name (a server that left it out) is still another Space.
export function externalSpaceOf(member: {
  kind?: Member["kind"] | undefined;
  externalSpace?: string | null | undefined;
}): string | null {
  return member.kind === "external" ? (member.externalSpace ?? "") : null;
}

// A page of the member list without the bots of the Space, which "Integrations" lists (docs/specification.md 3.22). The
// list asks the server for it (`bots`); a pod of the previous release does not know that and names them all the same.
export function withoutBots<Page extends { items: Pick<Member, "kind">[] }>(page: Page): Page {
  return page.items.some((member) => member.kind === "bot")
    ? { ...page, items: page.items.filter((member) => member.kind !== "bot") }
    : page;
}

// What a member search asks the server: at most as many characters as a name can have (the server accepts no more). A
// longer text, such as a pasted paragraph, would not find anyone anyway.
export function nameQuery(text: string): string {
  return Array.from(text.trim()).slice(0, NAME_MAX_LENGTH).join("");
}

// What the cache shows of a member wherever it names them.
export type MemberLook = Pick<Member, "id" | "name" | "displayName" | "avatarUrl" | "spaceAvatar" | "customStatus"> &
  Partial<Pick<Member, "role">>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// A `Member` or `MemberRef` of this member: by its ID, with a name and a picture. Accounts, Spaces and conversations
// carry other IDs.
function isEntryOf(value: Record<string, unknown>, memberId: string): boolean {
  return value.id === memberId && typeof value.name === "string" && "avatarUrl" in value;
}

// Whether two statuses (`customStatus`, possibly none) look the same.
export function sameCustomStatus(left: unknown, right: unknown): boolean {
  return JSON.stringify(left ?? null) === JSON.stringify(right ?? null);
}

// Whether data from the cache shows the member anywhere: as author, participant, mention, in a list.
export function showsMember(value: unknown, memberId: string): boolean {
  if (Array.isArray(value)) {
    return value.some((item) => showsMember(item, memberId));
  }
  if (!isRecord(value)) {
    return false;
  }
  return isEntryOf(value, memberId) || Object.values(value).some((item) => showsMember(item, memberId));
}

// Data from the cache with the member's name, picture and status as they are now, wherever it shows the member. What does not
// change stays the same object, and so does all of it if nothing changes: nothing renders anew for it.
export function withMember(value: unknown, member: MemberLook): unknown {
  if (Array.isArray(value)) {
    const items = value.map((item) => withMember(item, member));
    return items.some((item, index) => item !== value[index]) ? items : value;
  }
  if (!isRecord(value)) {
    return value;
  }
  let changed: Record<string, unknown> | null = null;
  if (isEntryOf(value, member.id)) {
    // Only `Member` has a display name and says whose picture it is; a `MemberRef` gets neither.
    const look: Record<string, unknown> = { name: member.name, avatarUrl: member.avatarUrl };
    if ("displayName" in value) {
      look.displayName = member.displayName;
    }
    if ("spaceAvatar" in value) {
      look.spaceAvatar = member.spaceAvatar;
    }
    // A `MemberRef` carries the mark of a guest, which goes with the role (docs/specification.md 3.3).
    if ("guest" in value && member.role !== undefined) {
      look.guest = member.role === "guest";
    }
    // An answer brings the status as an object of its own each time.
    if (!sameCustomStatus(value.customStatus, member.customStatus)) {
      look.customStatus = member.customStatus;
    }
    if (Object.entries(look).some(([field, shown]) => value[field] !== shown)) {
      changed = { ...value, ...look };
    }
  }
  for (const [field, item] of Object.entries(value)) {
    const next = withMember(item, member);
    if (next !== item) {
      changed ??= { ...value };
      changed[field] = next;
    }
  }
  return changed ?? value;
}

// A confirmation before somebody goes: its text, followed by what that means for private channels, if anything. Without
// a number (a server that does not count yet) or with none to report, the text stays as it is.
export function withConsequence(
  text: string,
  count: number | undefined,
  consequence: (values: { count: number }) => string,
): string {
  return count === undefined || count <= 0 ? text : `${text} ${consequence({ count })}`;
}

// Whether the offer to revoke the invitations of somebody who is removed starts out checked: whoever managed the Space or
// its members invited on its behalf, and their links may be anywhere. `allowed`: what their role allows, null where that
// is not known.
export function revokesInvitationsAtFirst(allowed: readonly Permission[] | null): boolean {
  return allowed?.some((permission) => permission === "space.manage" || permission === "members.manage") ?? false;
}
