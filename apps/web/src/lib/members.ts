import { NAME_MAX_LENGTH } from "../constants/limits.ts";
import type { components } from "./api/schema";

type Member = components["schemas"]["Member"];

// A member's name as displayed; for a deleted account it is empty, and the fallback text appears instead.
export function memberLabel(member: Pick<Member, "name">, fallback: string): string {
  return member.name === "" ? fallback : member.name;
}

// What a member search asks the server: at most as many characters as a name can have (the server accepts no more). A
// longer text, such as a pasted paragraph, would not find anyone anyway.
export function nameQuery(text: string): string {
  return Array.from(text.trim()).slice(0, NAME_MAX_LENGTH).join("");
}

// What the cache shows of a member wherever it names them: the name, the display name in the Space and the picture, and
// whether that is one of their own in the Space.
export type MemberLook = Pick<Member, "id" | "name" | "displayName" | "avatarUrl" | "spaceAvatar">;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// A `Member` or `MemberRef` of this member: by its ID, with a name and a picture. Accounts, Spaces and conversations
// carry other IDs.
function isEntryOf(value: Record<string, unknown>, memberId: string): boolean {
  return value.id === memberId && typeof value.name === "string" && "avatarUrl" in value;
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

// Data from the cache with the member's name and picture as they are now, wherever it shows the member. What does not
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
