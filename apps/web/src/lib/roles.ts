import { LIMITS } from "../constants/limits.ts";
import { BUILT_IN_ROLES, GUEST_SWITCHES, MEMBER_SWITCHES, PERMISSIONS } from "../constants/roles.ts";
import type { CustomRole, Permission, RoleDraft, Schema, SpaceRole, SpaceRoleList } from "../types/index.ts";
import { can, ownPermissions, permissionsOfBuiltIn, type RoleSettings, type Standing } from "./permissions.ts";
import { applyChanges, changedFields } from "./record-form.ts";
import { lengthOf, trimSpace } from "./text.ts";

type Role = Schema<"Role">;
type Member = Schema<"Member">;

// Roles (docs/specification.md 3.3): what the role of somebody else allows, who gives which, and the roles the Space
// makes for itself. The checks mirror the server's (apps/server/internal/authz/roles.go) and are never stricter.

// The role somebody has: one of the four every Space has, or with `member` one of the Space.
export interface HeldRole {
  role: Role;
  customRole?: CustomRole | null;
}

// A role as one value, for lists, selections and the address: the name of a built-in one, or the ID of one of the Space.
export function roleKey(held: HeldRole): string {
  return held.customRole?.id ?? held.role;
}

// Whether a list narrowed to a role shows this member, among those the server answers with. To the server, whoever has a
// role of the Space is a `member` with a name for it (openapi.yaml, listMembers), and so are bots and people of another
// Space, whom nobody gives a role: they are not among those the role counts.
export function hasRole(member: HeldRole & Pick<MemberTarget, "kind">, key: string): boolean {
  return roleKey(member) === key && (member.kind ?? "person") === "person";
}

export function builtInRole(key: string): Role | null {
  return BUILT_IN_ROLES.find((role) => role === key) ?? null;
}

// What a role allows; null for one of the Space that is not among those loaded.
export function permissionsOf(
  held: HeldRole,
  settings: RoleSettings,
  roles: readonly SpaceRole[] | undefined,
): readonly Permission[] | null {
  const own = held.customRole;
  if (own == null) {
    return permissionsOfBuiltIn(held.role, settings);
  }
  return roles?.find((role) => role.id === own.id)?.permissions ?? null;
}

// Nobody gives, takes or manages what is beyond their own: whatever a role allows more than `member`, the person must
// have themselves. An owner has everything.
function covers(space: Standing, held: HeldRole, roles: readonly SpaceRole[] | undefined): boolean {
  if (space.membership.role === "owner") {
    return true;
  }
  const everyMember = permissionsOfBuiltIn("member", space.settings);
  const allowed = permissionsOf(held, space.settings, roles);
  return allowed?.every((permission) => everyMember.includes(permission) || can(space, permission)) ?? false;
}

// Give a role, deactivate, remove: whoever manages members, as far as their own permissions reach; an owner only by
// owners.
export function canManageMember(space: Standing, target: HeldRole, roles: readonly SpaceRole[] | undefined): boolean {
  if (target.role === "owner") {
    return space.membership.role === "owner";
  }
  return can(space, "members.manage") && covers(space, target, roles);
}

// Why the person cannot give a role: only owners appoint owners, a guest is made and unmade by who also manages guests,
// or the role allows more than they may themselves.
export type RoleLock = "owners" | "guests" | "beyond";

export interface RoleChoice extends HeldRole {
  key: string;
  // null: the person can give it. The role the member has carries none.
  lock: RoleLock | null;
}

function roleLock(
  space: Standing,
  current: HeldRole,
  next: HeldRole,
  roles: readonly SpaceRole[] | undefined,
): RoleLock | null {
  if (next.role === "owner") {
    return space.membership.role === "owner" ? null : "owners";
  }
  if ((current.role === "guest") !== (next.role === "guest") && !can(space, "guests.manage")) {
    return "guests";
  }
  return covers(space, next, roles) ? null : "beyond";
}

// The roles for a member, the built-in ones first. A guest becomes a member and nothing else at first, and only a
// member becomes a guest; what the member can never have is not among them, what the person may not give is locked.
// Empty: the role cannot be changed.
export function roleChoices(space: Standing, target: HeldRole, roles: readonly SpaceRole[] | undefined): RoleChoice[] {
  if (!canManageMember(space, target, roles)) {
    return [];
  }
  const builtIn: HeldRole[] = BUILT_IN_ROLES.filter((role) =>
    target.role === "guest" ? role === "member" || role === "guest" : role !== "guest" || target.role === "member",
  ).map((role) => ({ role }));
  const own: HeldRole[] =
    target.role === "guest" ? [] : (roles ?? []).map(({ id, name }) => ({ role: "member", customRole: { id, name } }));
  const current = roleKey(target);
  return [...builtIn, ...own].map((next) => {
    const key = roleKey(next);
    return { ...next, key, lock: key === current ? null : roleLock(space, target, next, roles) };
  });
}

// What the server takes to give a role.
export function roleChange(next: HeldRole): Pick<Schema<"MemberUpdate">, "role" | "roleId"> {
  return next.customRole == null ? { role: next.role } : { roleId: next.customRole.id };
}

// Whether the person would be allowed less with another role than now. Whoever gives up their own rights cannot give
// them back to themselves; the UI therefore asks for confirmation first.
export function isDemotion(space: Standing, next: HeldRole, roles: readonly SpaceRole[] | undefined): boolean {
  if (space.membership.role === "owner") {
    return next.role !== "owner";
  }
  const allowed = permissionsOf(next, space.settings, roles);
  return ownPermissions(space).some((permission) => allowed?.includes(permission) !== true);
}

// A member as the member list asks about it. A pod of an earlier release does not name the kind: a person.
export interface MemberTarget extends HeldRole {
  id: string;
  status: Member["status"];
  kind?: Member["kind"];
}

export interface MemberActions {
  // Empty: the role cannot be changed.
  roles: RoleChoice[];
  setStatus: boolean;
  remove: boolean;
  // Only on one's own entry: display name for this Space, and leaving.
  rename: boolean;
  leave: boolean;
}

// Only the server knows whether the last owner is affected (`last_owner`): the list arrives page by page.
export function memberActions(
  space: Standing,
  target: MemberTarget,
  roles: readonly SpaceRole[] | undefined,
): MemberActions {
  const self = space.membership.memberId === target.id;
  // A bot is managed under "Integrations", by whoever may manage bots; the member list only shows it. Somebody of
  // another Space (3.27) comes and goes with that Space's copy of a shared channel: nobody here changes them.
  if (target.status === "removed" || target.kind === "bot" || target.kind === "external") {
    return { roles: [], setStatus: false, remove: false, rename: false, leave: false };
  }
  const manages = canManageMember(space, target, roles);
  return {
    roles: roleChoices(space, target, roles),
    setStatus: manages && !self,
    remove: manages && !self,
    rename: self,
    leave: self,
  };
}

export function hasMemberActions(actions: MemberActions): boolean {
  return actions.roles.length > 0 || actions.setStatus || actions.remove || actions.rename || actions.leave;
}

// How many people have a role, deactivated ones included; null for one that is not in the list.
export function memberCountOf(list: SpaceRoleList, key: string): number | null {
  const found = list.builtIn.find((entry) => entry.role === key) ?? list.items.find((entry) => entry.id === key);
  return found?.memberCount ?? null;
}

// Every permission as a switch, on for those allowed.
export function permissionSwitches(allowed: readonly Permission[]): Record<Permission, boolean> {
  return Object.fromEntries(PERMISSIONS.map((permission) => [permission, allowed.includes(permission)])) as Record<
    Permission,
    boolean
  >;
}

// The fields of the editor: name, description and the permissions side by side.
export function roleDraft(role: Pick<SpaceRole, "name" | "description" | "permissions">): RoleDraft {
  return { name: role.name, description: role.description, ...permissionSwitches(role.permissions) };
}

// The permissions that are switched on, in the order of the editor.
export function chosenPermissions(draft: Record<Permission, boolean>): Permission[] {
  return PERMISSIONS.filter((permission) => draft[permission]);
}

// The name is required and as long as the server takes it; expects it without whitespace at the edges. Whether it is
// taken, and whether it is that of a role every Space has, only the server knows.
export function roleNameProblem(name: string): "required" | "too_long" | null {
  if (name === "") {
    return "required";
  }
  return lengthOf(name) > LIMITS.roleNameLength ? "too_long" : null;
}

export function roleDescriptionProblem(description: string): "too_long" | null {
  return lengthOf(trimSpace(description)) > LIMITS.roleDescriptionLength ? "too_long" : null;
}

// The role a new one begins as a copy of: the one asked for, as long as there is one and it is not that of guests, whom a
// role of the Space is never given; otherwise `member`.
export function sourceRole(list: SpaceRoleList, key: string | undefined): string {
  const known = key !== undefined && key !== "guest" && memberCountOf(list, key) !== null;
  return known ? key : "member";
}

// What a role in the list allows, by its key; nothing for one that is not in it.
export function listedPermissions(list: SpaceRoleList, key: string): readonly Permission[] {
  const found = list.builtIn.find((entry) => entry.role === key) ?? list.items.find((entry) => entry.id === key);
  return found?.permissions ?? [];
}

// The draft of a new role that begins with what another one allows, `next` instead of `before`: the switches the person
// has changed stay as they are.
export function withPermissionsOf(
  draft: RoleDraft,
  before: readonly Permission[],
  next: readonly Permission[],
): RoleDraft {
  const { name, description } = draft;
  const changes = changedFields({ name, description, ...permissionSwitches(before) }, draft);
  return applyChanges({ name, description, ...permissionSwitches(next) }, changes);
}

export function roleCreate(draft: RoleDraft): Schema<"SpaceRoleCreate"> {
  const description = trimSpace(draft.description);
  return {
    name: trimSpace(draft.name),
    permissions: chosenPermissions(draft),
    ...(description === "" ? {} : { description }),
  };
}

// Only what has changed goes to the server. The permissions go as a whole list: one that this client does not know (a
// server of a later release) stays with the role.
export function roleUpdate(changes: Partial<RoleDraft>, role: SpaceRole): Schema<"SpaceRoleUpdate"> {
  const switched = PERMISSIONS.some((permission) => changes[permission] !== undefined);
  const draft = { ...permissionSwitches(role.permissions), ...changes } as Record<Permission, boolean>;
  const unknown = role.permissions.filter((permission) => !PERMISSIONS.includes(permission));
  return {
    ...(changes.name === undefined ? {} : { name: trimSpace(changes.name) }),
    ...(changes.description === undefined ? {} : { description: trimSpace(changes.description) }),
    ...(switched ? { permissions: [...chosenPermissions(draft), ...unknown] } : {}),
  };
}

// The built-in roles of which the settings of the Space decide a part; the others are fixed.
const SWITCHES = { member: MEMBER_SWITCHES, guest: GUEST_SWITCHES } as const;
export type SwitchedRole = keyof typeof SWITCHES;
export type SwitchDraft = Partial<Record<Permission, boolean>>;

export function isSwitched(role: Role): role is SwitchedRole {
  return role in SWITCHES;
}

// The switches of `member` or `guest`, by permission. The one of guests is the setting itself: it keeps its value while
// members may not either, and guests may not then.
export function switchDraft(role: SwitchedRole, settings: RoleSettings): SwitchDraft {
  if (role === "guest") {
    return { "channels.mention_all": settings.guestsMayMentionChannel === true };
  }
  const allowed = permissionsOfBuiltIn(role, settings);
  return Object.fromEntries(
    PERMISSIONS.filter((permission) => permission in MEMBER_SWITCHES).map((permission) => [
      permission,
      allowed.includes(permission),
    ]),
  );
}

// Only what has changed goes to the server, as settings of the Space.
export function switchesUpdate(role: SwitchedRole, changes: SwitchDraft): Schema<"SpaceUpdate"> {
  const keys: Partial<Record<Permission, keyof RoleSettings>> = SWITCHES[role];
  const settings: Schema<"SpaceSettingsUpdate"> = {};
  for (const permission of PERMISSIONS) {
    const key = keys[permission];
    const value = changes[permission];
    if (key !== undefined && value !== undefined) {
      settings[key] = value;
    }
  }
  return { settings };
}

// How many people lose something when these switches of a role go off. What members may no longer, guests may not either
// (permissionsOfBuiltIn).
export function affectedBySwitches(
  role: SwitchedRole,
  taken: readonly Permission[],
  settings: RoleSettings,
  list: SpaceRoleList,
): number {
  const guestsToo =
    role === "member" && settings.guestsMayMentionChannel === true && taken.includes("channels.mention_all");
  return (memberCountOf(list, role) ?? 0) + (guestsToo ? (memberCountOf(list, "guest") ?? 0) : 0);
}

// The permissions a change takes away, in the order of the editor.
export function takenPermissions(changes: Partial<Record<Permission, boolean>>): Permission[] {
  return PERMISSIONS.filter((permission) => changes[permission] === false);
}

// The order of the server: by name regardless of case, digits as numbers (docs/specification.md 5.6).
const NAME_ORDER = new Intl.Collator("und", { numeric: true, sensitivity: "accent" });

function byName(left: SpaceRole, right: SpaceRole): number {
  return NAME_ORDER.compare(left.name, right.name) || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0);
}

// The list with the role as the server now has it: a new one takes its place by name, a renamed one moves there.
export function withRole(list: SpaceRoleList | undefined, role: SpaceRole): SpaceRoleList | undefined {
  if (list === undefined) {
    return list;
  }
  return { ...list, items: [...list.items.filter((entry) => entry.id !== role.id), role].sort(byName) };
}

export function withoutRole(list: SpaceRoleList | undefined, roleId: string): SpaceRoleList | undefined {
  return list === undefined ? list : { ...list, items: list.items.filter((entry) => entry.id !== roleId) };
}
