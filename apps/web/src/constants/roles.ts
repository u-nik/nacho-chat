import type { components } from "../lib/api/schema";

type Permission = components["schemas"]["Permission"];
type Role = components["schemas"]["Role"];
type SwitchKey = keyof components["schemas"]["SpaceSettings"];

// The four roles every Space has, in the order of lists and selections.
export const BUILT_IN_ROLES = ["owner", "admin", "member", "guest"] as const satisfies readonly Role[];

// What a role may allow, by what it concerns, in the order of the editor. Every permission of the API description is in
// exactly one group (tests/unit/roles.test.mjs).
export const PERMISSION_GROUPS = {
  space: ["space.manage", "members.manage", "members.invite", "guests.manage", "audit.read"],
  channels: ["channels.create", "channels.manage", "channels.share"],
  messages: ["channels.mention_all", "messages.moderate"],
  groups: ["groups.create", "groups.manage", "emoji.add", "emoji.manage"],
  integrations: ["integrations.manage"],
} as const satisfies Record<string, readonly Permission[]>;

export type PermissionGroup = keyof typeof PERMISSION_GROUPS;

export const PERMISSIONS: readonly Permission[] = Object.values(PERMISSION_GROUPS).flat();

// What the settings of the Space decide for the built-in role `member`: the permission and the setting that holds it.
export const MEMBER_SWITCHES = {
  "members.invite": "membersMayInvite",
  "channels.create": "membersMayCreateChannels",
  "channels.mention_all": "membersMayMentionChannel",
  "groups.create": "membersMayManageGroups",
  "emoji.add": "membersMayAddEmoji",
  "integrations.manage": "membersMayManageBots",
} as const satisfies Partial<Record<Permission, SwitchKey>>;

// The same for `guest`.
export const GUEST_SWITCHES = {
  "channels.mention_all": "guestsMayMentionChannel",
} as const satisfies Partial<Record<Permission, SwitchKey>>;

// What only owners may, whatever a role allows (docs/specification.md 3.3): the editor names it, so that nobody looks
// for it among the permissions.
export const OWNER_ONLY = [
  "deleteSpace",
  "exportSpace",
  "importWorkspace",
  "retention",
  "cleanUpPrivateChannels",
  "openToApplications",
  "drawFormulas",
  "appointOwners",
  "editRoles",
] as const;
export type OwnerOnly = (typeof OWNER_ONLY)[number];
