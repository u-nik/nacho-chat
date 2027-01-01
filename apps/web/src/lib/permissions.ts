import { LIMITS } from "../constants/limits.ts";
import { PERMISSIONS } from "../constants/roles.ts";
import type { components } from "./api/schema";
import { isChannel } from "./conversations.ts";

type Role = components["schemas"]["Role"];
type Permission = components["schemas"]["Permission"];
type ConversationKind = components["schemas"]["ConversationKind"];

// The permissions table from the specification (3.3). The UI shows what it allows; the server enforces it. What a role
// may allow is asked of the person's permissions, never of the name of their role: `can`. Only what no role allows,
// because it is the owners' alone, and what makes a guest a guest go by the role.

// The settings that say what members and guests may.
export type RoleSettings = Partial<
  Pick<
    components["schemas"]["SpaceSettings"],
    | "membersMayInvite"
    | "membersMayCreateChannels"
    | "membersMayMentionChannel"
    | "guestsMayMentionChannel"
    | "membersMayManageGroups"
    | "membersMayAddEmoji"
    | "membersMayManageBots"
  >
>;

// Who somebody is in a Space: a `Space` of the account's list is one.
export interface Standing {
  membership: Pick<components["schemas"]["SpaceMembership"], "memberId" | "role" | "permissions">;
  settings: RoleSettings;
}

// What the settings leave to the role `member`. A pod of an earlier release may not name a switch: adding emoji is on
// by default, everything else off.
function ofMembers(settings: RoleSettings): Permission[] {
  const allowed: Partial<Record<Permission, boolean>> = {
    "members.invite": settings.membersMayInvite === true,
    "channels.create": settings.membersMayCreateChannels === true,
    "channels.mention_all": settings.membersMayMentionChannel === true,
    "groups.create": settings.membersMayManageGroups === true,
    "emoji.add": settings.membersMayAddEmoji !== false,
    "integrations.manage": settings.membersMayManageBots === true,
  };
  return PERMISSIONS.filter((permission) => allowed[permission] === true);
}

// What a role every Space has allows in one with these settings, as the server works it out
// (apps/server/internal/authz/permissions.go).
export function permissionsOfBuiltIn(role: Role, settings: RoleSettings): Permission[] {
  switch (role) {
    case "owner":
      return [...PERMISSIONS];
    case "admin":
      return PERMISSIONS.filter((permission) => permission !== "audit.read");
    case "member":
      return ofMembers(settings);
    case "guest":
      // The switch for guests widens the one for members and does nothing without it.
      return settings.guestsMayMentionChannel === true
        ? ofMembers(settings).filter((permission) => permission === "channels.mention_all")
        : [];
    default:
      return [];
  }
}

// What the person may in the Space beyond what everybody in it may. A pod of an earlier release does not say; it knows
// only the four roles every Space has, and those say it as well.
export function ownPermissions({ membership, settings }: Standing): Permission[] {
  return membership.permissions ?? permissionsOfBuiltIn(membership.role, settings);
}

export function can(space: Standing, permission: Permission): boolean {
  return ownPermissions(space).includes(permission);
}

// Creating Spaces (3.17): the installation may leave it to its platform admins, and the account says whether its session
// may. An api pod of the previous release does not say; then it may, as before.
export function canCreateSpaces(account: { canCreateSpaces?: boolean }): boolean {
  return account.canCreateSpaces !== false;
}

export function canDeleteSpace(role: Role): boolean {
  return role === "owner";
}

export function canExportSpace(role: Role): boolean {
  return role === "owner";
}

// Importing a Slack workspace (3.34) brings in whole channels and shows the addresses of people who are not here.
export function canImportWorkspace(role: Role): boolean {
  return role === "owner";
}

// Opening the Space to connected applications (3.30), or closing it: what everybody writes there then goes to providers
// that members choose, and the owners answer for the Space.
export function canOpenToApplications(role: Role): boolean {
  return role === "owner";
}

// Allowing messages that delete themselves (3.7), or ruling them out: a company that has to keep its messages decides it
// through its owners.
export function canAllowSelfDeleting(role: Role): boolean {
  return role === "owner";
}

// Having the formulas in messages drawn (3.7): everybody who sees one loads what draws it, which is large.
export function canAllowFormulas(role: Role): boolean {
  return role === "owner";
}

// After how many days the Space, or a channel of it, deletes messages (3.35): nobody can take that back, and the owners
// answer for what a company has to keep or to delete.
export function canSetRetention(role: Role): boolean {
  return role === "owner";
}

// Making, changing and deleting the roles of the Space (3.3): whoever could would give themselves everything.
export function canEditRoles(role: Role): boolean {
  return role === "owner";
}

// The domains whose addresses may join the Space (3.36): owners decide who comes in without being invited.
export function canManageDomains(role: Role): boolean {
  return role === "owner";
}

// Inviting at all: people as members, or guests into channels. Inviting a guest also names the channels the guest gets
// to see, which is why it is a permission of its own.
export function canInvite(space: Standing): boolean {
  return can(space, "members.invite") || can(space, "guests.manage");
}

// A guest sees only the conversations they belong to and whoever shares one of them: no channel directory (and so no
// joining on their own), not every member, no event for the whole Space, and nothing the Space has built for itself:
// its user groups, its own slash commands and its workflows (3.3).
export function seesWholeSpace(role: Role): boolean {
  return role !== "guest";
}

// `@channel` and `@here`: in a channel a permission; in a direct message, including one with several people, every
// person in it.
export function canMentionChannel(space: Standing, kind: ConversationKind): boolean {
  return !isChannel({ kind }) || can(space, "channels.mention_all");
}

// Mentioning a group: in a channel, one with more active members than `groupMentionFreeMembers` is a broadcast and needs
// the permission for `@channel`; below that and in a direct message, anybody may.
export function canMentionGroup(space: Standing, kind: ConversationKind, memberCount: number): boolean {
  return memberCount <= LIMITS.groupMentionFreeMembers || canMentionChannel(space, kind);
}

// Messages (apps/server/internal/authz): only the author edits them; whoever moderates may also delete them. The member
// belongs to the conversation.
export function canEditMessage(space: Standing, authorId: string): boolean {
  return space.membership.memberId === authorId;
}

export function canDeleteMessage(space: Standing, authorId: string): boolean {
  return space.membership.memberId === authorId || can(space, "messages.moderate");
}

// A file goes from a sent message the way the message itself goes: whoever may delete it removes the file.
export function canRemoveFile(space: Standing, authorId: string): boolean {
  return canDeleteMessage(space, authorId);
}

// Channels (apps/server/internal/authz). Rename and make private: whoever manages channels, and the member who created
// the channel. A channel without a creator belongs only to those who manage channels.
export function canRenameChannel(space: Standing, createdBy: string | null): boolean {
  const { memberId, role } = space.membership;
  return can(space, "channels.manage") || (role === "member" && createdBy !== null && createdBy === memberId);
}

// Topic and description: whoever belongs to the channel except guests, and whoever manages channels.
export function canDescribeChannel(space: Standing, inChannel: boolean): boolean {
  return (inChannel && space.membership.role !== "guest") || can(space, "channels.manage");
}

// Add someone else: the channel's members, and for a public channel also whoever manages channels. Managing channels
// does not open a private one. A guest adds nobody, and only whoever manages guests adds a guest (`guest`): it widens
// what the guest sees.
export function canAddToChannel(space: Standing, inChannel: boolean, isPublic: boolean, guest = false): boolean {
  if (space.membership.role === "guest") {
    return false;
  }
  if (guest) {
    return can(space, "guests.manage") && (inChannel || isPublic);
  }
  return inChannel || (isPublic && can(space, "channels.manage"));
}

// Groups (3.21): whoever manages groups changes every one; whoever may only create them, those they created.
export function canManageGroup(space: Standing, createdBy: string): boolean {
  return can(space, "groups.manage") || (can(space, "groups.create") && createdBy === space.membership.memberId);
}

// The emoji of the Space (3.28): whoever added one removes it, also without being allowed to add another, and so does
// whoever manages the emoji; a guest removes none.
export function canRemoveEmoji(space: Standing, createdBy: string): boolean {
  const { memberId, role } = space.membership;
  return can(space, "emoji.manage") || (role === "member" && createdBy === memberId);
}
