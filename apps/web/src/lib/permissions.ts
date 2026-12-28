import { LIMITS } from "../constants/limits.ts";
import type { components } from "./api/schema";
import { isChannel } from "./conversations.ts";

type Role = components["schemas"]["Role"];
type MemberStatus = components["schemas"]["MemberStatus"];

// The permissions table from the specification (3.3). The UI shows what it allows; the server enforces it.

// Creating Spaces (3.17): the installation may leave it to its platform admins, and the account says whether its session
// may. An api pod of the previous release does not say; then it may, as before.
export function canCreateSpaces(account: { canCreateSpaces?: boolean }): boolean {
  return account.canCreateSpaces !== false;
}

export function canEditSpaceSettings(role: Role): boolean {
  return role === "owner" || role === "admin";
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

// After how many days the Space, or a channel of it, deletes messages (3.35): nobody can take that back, and the owners
// answer for what a company has to keep or to delete.
export function canSetRetention(role: Role): boolean {
  return role === "owner";
}

// The domains whose addresses may join the Space (3.36): owners decide who comes in without being invited.
export function canManageDomains(role: Role): boolean {
  return role === "owner";
}

// The audit log is the owners', like the export that contains it as well.
export function canReadAuditLog(role: Role): boolean {
  return role === "owner";
}

export function canInvite(role: Role, settings: { membersMayInvite: boolean }): boolean {
  return role === "owner" || role === "admin" || (role === "member" && settings.membersMayInvite);
}

// Inviting someone as a guest also names the channels the guest gets to see: only whoever manages the Space.
export function canInviteGuests(role: Role): boolean {
  return role === "owner" || role === "admin";
}

// A guest sees only the conversations they belong to and whoever shares one of them: no channel directory (and so no
// joining on their own), not every member, no event for the whole Space, and nothing the Space has built for itself:
// its user groups, its own slash commands and its workflows (3.3).
export function seesWholeSpace(role: Role): boolean {
  return role !== "guest";
}

// Bots and their tokens (3.22): owners and admins, members only with the Space's setting. A pod of the previous release
// does not name the setting; then only owners and admins.
export function canManageBots(role: Role, settings: { membersMayManageBots?: boolean }): boolean {
  return role === "owner" || role === "admin" || (role === "member" && settings.membersMayManageBots === true);
}

// `@channel` and `@here`: owners and admins always, members only with the Space's setting, guests only if members may
// as well; in a direct message, including one with several people, every person in it.
export function canMentionChannel(
  role: Role,
  settings: { membersMayMentionChannel: boolean; guestsMayMentionChannel?: boolean },
  kind: components["schemas"]["ConversationKind"],
): boolean {
  if (!isChannel({ kind })) {
    return true;
  }
  switch (role) {
    case "owner":
    case "admin":
      return true;
    case "member":
      return settings.membersMayMentionChannel;
    case "guest":
      return settings.membersMayMentionChannel && settings.guestsMayMentionChannel === true;
  }
}

// Assign a role, deactivate, remove: owners for everyone, admins never for an owner.
export function canManageMember(actor: Role, target: Role): boolean {
  return actor === "owner" || (actor === "admin" && target !== "owner");
}

// Only owners may appoint or demote owners. A guest becomes a member and a member a guest, and nothing else: nobody is
// owner or admin while a guest.
export function assignableRoles(actor: Role, target: Role): Role[] {
  let roles: Role[];
  if (actor === "owner") {
    roles = ["owner", "admin", "member", "guest"];
  } else if (actor === "admin" && target !== "owner") {
    roles = ["admin", "member", "guest"];
  } else {
    return [];
  }
  if (target === "guest") {
    return roles.filter((role) => role === "member" || role === "guest");
  }
  return target === "member" ? roles : roles.filter((role) => role !== "guest");
}

const RANK: Record<Role, number> = { guest: -1, member: 0, admin: 1, owner: 2 };

// Whoever demotes their own role cannot give it back to themselves; the UI therefore asks for confirmation first.
export function isDemotion(from: Role, to: Role): boolean {
  return RANK[to] < RANK[from];
}

export interface MemberActor {
  memberId: string;
  role: Role;
}

export interface MemberTarget {
  id: string;
  role: Role;
  status: MemberStatus;
  // A pod of the previous release does not name it: a person.
  kind?: components["schemas"]["MemberKind"];
}

export interface MemberActions {
  // Empty: the role cannot be changed.
  roles: Role[];
  setStatus: boolean;
  remove: boolean;
  // Only on one's own entry: display name for this Space, and leaving.
  rename: boolean;
  leave: boolean;
}

// Only the server knows whether the last owner is affected (`last_owner`): the list arrives page by page.
export function memberActions(actor: MemberActor, target: MemberTarget): MemberActions {
  const self = actor.memberId === target.id;
  // A bot is managed under "Integrations", by whoever may manage bots; the member list leaves it out. Somebody of
  // another Space (3.27) comes and goes with that Space's copy of a shared channel: nobody here changes them.
  if (target.status === "removed" || target.kind === "bot" || target.kind === "external") {
    return { roles: [], setStatus: false, remove: false, rename: false, leave: false };
  }
  const manages = canManageMember(actor.role, target.role);
  return {
    roles: assignableRoles(actor.role, target.role),
    setStatus: manages && !self,
    remove: manages && !self,
    rename: self,
    leave: self,
  };
}

export function hasMemberActions(actions: MemberActions): boolean {
  return actions.roles.length > 0 || actions.setStatus || actions.remove || actions.rename || actions.leave;
}

// Messages (apps/server/internal/authz): only the author edits them; owners and admins may also delete them. The member
// belongs to the conversation.
export interface MessageActor {
  memberId: string;
  role: Role;
}

export function canEditMessage(actor: MessageActor, authorId: string): boolean {
  return actor.memberId === authorId;
}

export function canDeleteMessage(actor: MessageActor, authorId: string): boolean {
  return actor.memberId === authorId || actor.role === "owner" || actor.role === "admin";
}

// A file goes from a sent message the way the message itself goes: whoever may delete it removes the file.
export function canRemoveFile(actor: MessageActor, authorId: string): boolean {
  return canDeleteMessage(actor, authorId);
}

// Channels (apps/server/internal/authz): owners and admins may always create them, members only if the Space allows it.
export function canCreateChannel(role: Role, settings: { membersMayCreateChannels: boolean }): boolean {
  return role === "owner" || role === "admin" || (role === "member" && settings.membersMayCreateChannels);
}

// Archive, delete, make the default or main channel, and remove members.
export function canManageChannels(role: Role): boolean {
  return role === "owner" || role === "admin";
}

// Whoever may share a channel with another Space, accept such an invitation, choose who takes part in a copy and end a
// connection (docs/specification.md 3.27): owners and admins, as the server's ShareChannels says.
export function canShareChannels(role: Role): boolean {
  return role === "owner" || role === "admin";
}

export interface ChannelActor {
  memberId: string;
  role: Role;
}

// Rename and make private: whoever manages the Space, and the member who created the channel. A channel without a
// creator belongs only to those who manage the Space.
export function canRenameChannel(actor: ChannelActor, createdBy: string | null): boolean {
  return (
    canManageChannels(actor.role) || (actor.role === "member" && createdBy !== null && createdBy === actor.memberId)
  );
}

// Topic and description: whoever belongs to the channel except guests, and whoever manages the Space.
export function canDescribeChannel(role: Role, inChannel: boolean): boolean {
  return (inChannel && role !== "guest") || canManageChannels(role);
}

// Add someone else: the channel's members, and for a public channel also whoever manages the Space. Managing the Space
// does not open a private channel. A guest adds nobody, and only whoever manages the Space adds a guest (`guest`): it
// widens what the guest sees.
export function canAddToChannel(role: Role, inChannel: boolean, isPublic: boolean, guest = false): boolean {
  if (role === "guest") {
    return false;
  }
  if (guest) {
    return canManageChannels(role) && (inChannel || isPublic);
  }
  return inChannel || (isPublic && canManageChannels(role));
}

// Groups (3.21): owners and admins create and manage every group; members create groups, and manage the ones they
// created, only while the Space allows it.
export function canCreateGroup(role: Role, settings: { membersMayManageGroups: boolean }): boolean {
  return role === "owner" || role === "admin" || (role === "member" && settings.membersMayManageGroups);
}

export interface GroupActor {
  memberId: string;
  role: Role;
}

export function canManageGroup(
  actor: GroupActor,
  settings: { membersMayManageGroups: boolean },
  createdBy: string,
): boolean {
  return (
    actor.role === "owner" ||
    actor.role === "admin" ||
    (actor.role === "member" && settings.membersMayManageGroups && createdBy === actor.memberId)
  );
}

// The emoji of the Space (3.28): owners and admins add them, members too while the Space allows it (on by default, and
// a pod of the previous release does not say). Whoever added one removes it, whatever the setting, and so do owners and
// admins; a guest adds and removes none.
export function canAddEmoji(role: Role, settings: { membersMayAddEmoji?: boolean }): boolean {
  return role === "owner" || role === "admin" || (role === "member" && settings.membersMayAddEmoji !== false);
}

export function canRemoveEmoji(actor: GroupActor, createdBy: string): boolean {
  return actor.role === "owner" || actor.role === "admin" || (actor.role === "member" && createdBy === actor.memberId);
}

// Mentioning a group: in a channel, one with more active members than `groupMentionFreeMembers` is a broadcast and needs
// the right for `@channel`; below that and in a direct message, anybody may.
export function canMentionGroup(
  role: Role,
  settings: { membersMayMentionChannel: boolean },
  kind: components["schemas"]["ConversationKind"],
  memberCount: number,
): boolean {
  return memberCount <= LIMITS.groupMentionFreeMembers || canMentionChannel(role, settings, kind);
}
