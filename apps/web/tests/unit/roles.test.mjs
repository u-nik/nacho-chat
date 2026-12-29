import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { parse } from "yaml";
import {
  BUILT_IN_ROLES,
  GUEST_SWITCHES,
  MEMBER_SWITCHES,
  OWNER_ONLY,
  PERMISSION_GROUPS,
  PERMISSIONS,
} from "../../src/constants/roles.ts";
import { changedFields } from "../../src/lib/record-form.ts";
import {
  affectedBySwitches,
  builtInRole,
  canManageMember,
  chosenPermissions,
  hasMemberActions,
  isDemotion,
  isPlainMember,
  isSwitched,
  listedPermissions,
  memberActions,
  memberCountOf,
  permissionSwitches,
  permissionsOf,
  roleChange,
  roleChoices,
  roleCreate,
  roleDescriptionProblem,
  roleDraft,
  roleKey,
  roleNameProblem,
  roleUpdate,
  sourceRole,
  switchDraft,
  switchesUpdate,
  takenPermissions,
  withoutRole,
  withPermissionsOf,
  withRole,
} from "../../src/lib/roles.ts";
import { de as remainingDe } from "../../src/messages/de.ts";
import { en as remainingEn } from "../../src/messages/en.ts";
import { messages as movedDe } from "../../src/messages/generated/de.ts";
import { messages as movedEn } from "../../src/messages/generated/en.ts";
import { allowed, standing } from "./support/standing.mjs";

// The sections that have moved to JSON, and those that have not (issue 316).
const de = { ...remainingDe, ...movedDe };
const en = { ...remainingEn, ...movedEn };

const spec = parse(readFileSync(new URL("../../../server/openapi/openapi.yaml", import.meta.url), "utf8"));
const NAMES = [...spec.components.schemas.Permission.enum].sort();

const role = (id, name, permissions = [], extra = {}) => ({
  id,
  etag: '"1"',
  name,
  description: "",
  permissions,
  memberCount: 0,
  createdAt: "2026-12-20T10:00:00Z",
  ...extra,
});
const MODERATOR = role("r-mod", "Moderator", ["messages.moderate"], { memberCount: 3 });
const MANAGER = role("r-man", "Manager", ["members.manage", "members.invite"], { memberCount: 1 });
const ROLES = [MANAGER, MODERATOR];
const held = ({ id, name }) => ({ role: "member", customRole: { id, name } });
const LIST = {
  builtIn: [
    { role: "owner", permissions: [...PERMISSIONS], memberCount: 1 },
    { role: "admin", permissions: PERMISSIONS.filter((name) => name !== "audit.read"), memberCount: 2 },
    { role: "member", permissions: ["emoji.add"], memberCount: 20 },
    { role: "guest", permissions: [], memberCount: 4 },
  ],
  items: ROLES,
};
const lockOf = (choices) => Object.fromEntries(choices.map(({ key, lock }) => [key, lock]));

test("every permission is in exactly one group of the editor", () => {
  assert.deepEqual(Object.values(PERMISSION_GROUPS).flat().sort(), NAMES);
  assert.equal(PERMISSIONS.length, NAMES.length);
});

test("every permission, group and right of owners has its texts in both catalogs", () => {
  for (const [language, messages] of Object.entries({ de, en })) {
    assert.deepEqual(Object.keys(messages.permissions.texts).sort(), NAMES, language);
    for (const [name, { label, hint }] of Object.entries(messages.permissions.texts)) {
      assert.ok(label.length > 0 && hint.length > 0, `${language} ${name}`);
    }
    assert.deepEqual(Object.keys(messages.permissions.groups).sort(), Object.keys(PERMISSION_GROUPS).sort(), language);
    assert.deepEqual(Object.keys(messages.roleEditor.ownersOnly.items).sort(), [...OWNER_ONLY].sort(), language);
    // What they open up is said where they are switched on.
    for (const name of ["members.manage", "integrations.manage"]) {
      assert.ok(messages.permissions.texts[name].note.length > 0, `${language} ${name}`);
    }
  }
});

test("a role goes by the name of a built-in one or by its ID", () => {
  assert.equal(roleKey({ role: "admin" }), "admin");
  assert.equal(roleKey({ role: "member", customRole: null }), "member");
  assert.equal(roleKey(held(MODERATOR)), "r-mod");
  assert.deepEqual([...BUILT_IN_ROLES, "r-mod", "Owner"].map(builtInRole), [...BUILT_IN_ROLES, null, null]);
});

test("plain members are people without a role of the space, no bots and nobody of another space", () => {
  const held = { id: MODERATOR.id, name: MODERATOR.name };
  assert.equal(isPlainMember({ role: "member", kind: "person" }), true);
  // A pod of an earlier release does not name the kind.
  assert.equal(isPlainMember({ role: "member" }), true);
  assert.equal(isPlainMember({ role: "member", customRole: held, kind: "person" }), false);
  assert.equal(isPlainMember({ role: "guest", kind: "person" }), false);
  for (const kind of ["bot", "external", "imported"]) {
    assert.equal(isPlainMember({ role: "member", kind }), false, kind);
  }
});

test("what a role of the Space allows, its entry in the list says; one that is not there is unknown", () => {
  assert.deepEqual(permissionsOf(held(MODERATOR), { membersMayInvite: true }, ROLES), ["messages.moderate"]);
  assert.equal(permissionsOf({ role: "member", customRole: { id: "gone", name: "Gone" } }, {}, ROLES), null);
  assert.equal(permissionsOf(held(MODERATOR), {}, undefined), null);
  assert.deepEqual(permissionsOf({ role: "guest" }, {}, ROLES), []);
});

// apps/server/internal/authz: whoever manages members acts on a role that allows nothing they lack, beyond what every
// member may.
test("whoever manages members manages those whose role reaches no further than their own; an owner only owners", () => {
  const owner = standing("owner");
  const admin = standing("admin");
  const manager = allowed(["members.manage", "members.invite"]);
  for (const target of [...BUILT_IN_ROLES.map((name) => ({ role: name })), held(MODERATOR), held(MANAGER)]) {
    assert.equal(canManageMember(owner, target, ROLES), true, roleKey(target));
    assert.equal(canManageMember(admin, target, ROLES), target.role !== "owner", roleKey(target));
    assert.equal(canManageMember(standing("member", { membersMayInvite: true }), target, ROLES), false);
    assert.equal(canManageMember(standing("guest"), target, ROLES), false);
  }
  assert.equal(canManageMember(manager, { role: "member" }, ROLES), true);
  assert.equal(canManageMember(manager, held(MANAGER), ROLES), true);
  assert.equal(canManageMember(manager, held(MODERATOR), ROLES), false);
  assert.equal(canManageMember(manager, { role: "admin" }, ROLES), false);
  // What every member may, nobody has to have themselves.
  assert.equal(canManageMember(manager, { role: "member" }, ROLES), true);
  assert.equal(canManageMember(allowed(["members.manage"], { membersMayInvite: true }), held(MANAGER), ROLES), true);
  // A role that is not loaded, or allows what this client does not know, is not shown to be harmless.
  assert.equal(canManageMember(manager, held(MANAGER), undefined), false);
  assert.equal(canManageMember(owner, held(MANAGER), undefined), true);
  assert.equal(
    canManageMember(admin, held(role("r-new", "New", ["later.permission"])), [
      role("r-new", "New", ["later.permission"]),
    ]),
    false,
  );
});

test("the choice names every role there is, and says why one cannot be given", () => {
  assert.deepEqual(lockOf(roleChoices(standing("owner"), { role: "member" }, ROLES)), {
    owner: null,
    admin: null,
    member: null,
    guest: null,
    "r-man": null,
    "r-mod": null,
  });
  assert.deepEqual(lockOf(roleChoices(standing("admin"), { role: "member" }, ROLES)), {
    owner: "owners",
    admin: null,
    member: null,
    guest: null,
    "r-man": null,
    "r-mod": null,
  });
  // Without managing guests, nobody becomes one; what reaches further is locked.
  assert.deepEqual(lockOf(roleChoices(allowed(["members.manage", "members.invite"]), held(MANAGER), ROLES)), {
    owner: "owners",
    admin: "beyond",
    member: null,
    guest: "guests",
    "r-man": null,
    "r-mod": "beyond",
  });
  const choices = roleChoices(standing("owner"), { role: "member" }, ROLES);
  assert.deepEqual(roleChange(choices[1]), { role: "admin" });
  assert.deepEqual(roleChange(choices[5]), { roleId: "r-mod" });
});

test("a guest becomes a member and nothing else at first, and only a member becomes a guest", () => {
  assert.deepEqual(lockOf(roleChoices(standing("admin"), { role: "guest" }, ROLES)), { member: null, guest: null });
  for (const target of [{ role: "owner" }, { role: "admin" }]) {
    assert.ok(!("guest" in lockOf(roleChoices(standing("owner"), target, ROLES))), target.role);
  }
  assert.ok("guest" in lockOf(roleChoices(standing("owner"), held(MODERATOR), ROLES)));
  // Whoever manages members but no guests makes none and leaves those there are.
  assert.deepEqual(lockOf(roleChoices(allowed(["members.manage"]), { role: "guest" }, ROLES)), {
    member: "guests",
    guest: null,
  });
  assert.equal(lockOf(roleChoices(allowed(["members.manage"]), { role: "member" }, ROLES)).guest, "guests");
});

test("whoever cannot manage a member gives them no role", () => {
  assert.deepEqual(roleChoices(standing("admin"), { role: "owner" }, ROLES), []);
  assert.deepEqual(roleChoices(standing("member"), { role: "member" }, ROLES), []);
  assert.deepEqual(roleChoices(standing("guest"), { role: "guest" }, ROLES), []);
});

test("on another entry: role, status and removing; on the own one role, display name and leaving", () => {
  const admin = standing("admin");
  const other = memberActions(admin, { id: "m2", role: "member", status: "deactivated" }, ROLES);
  assert.deepEqual(
    { ...other, roles: other.roles.length },
    {
      roles: 6,
      setStatus: true,
      remove: true,
      rename: false,
      leave: false,
    },
  );
  const own = memberActions(standing("owner"), { id: "me", role: "owner", status: "active" }, ROLES);
  assert.deepEqual(
    { ...own, roles: own.roles.map(({ key }) => key) },
    {
      roles: ["owner", "admin", "member", "r-man", "r-mod"],
      setStatus: false,
      remove: false,
      rename: true,
      leave: true,
    },
  );
  for (const space of [standing("member"), standing("guest"), allowed(["messages.moderate"])]) {
    assert.deepEqual(memberActions(space, { id: "me", ...space.membership, status: "active" }, ROLES), {
      roles: [],
      setStatus: false,
      remove: false,
      rename: true,
      leave: true,
    });
    assert.equal(hasMemberActions(memberActions(space, { id: "m2", role: "member", status: "active" }, ROLES)), false);
  }
  assert.equal(hasMemberActions(memberActions(admin, { id: "m3", role: "owner", status: "active" }, ROLES)), false);
});

test("nothing is offered on a removed member, a bot or somebody of another space, not even to an owner", () => {
  const owner = standing("owner");
  const offered = (target) =>
    hasMemberActions(memberActions(owner, { role: "member", status: "active", ...target }, ROLES));
  assert.equal(offered({ id: "m2", kind: "person" }), true);
  assert.equal(offered({ id: "m2", status: "removed" }), false);
  assert.equal(offered({ id: "me", role: "owner", status: "removed" }), false);
  assert.equal(offered({ id: "b1", kind: "bot" }), false);
  assert.equal(offered({ id: "x1", kind: "external" }), false);
});

test("whoever gives up a permission with their own role is asked first", () => {
  assert.equal(isDemotion(standing("owner"), { role: "admin" }, ROLES), true);
  assert.equal(isDemotion(standing("owner"), held(MODERATOR), ROLES), true);
  assert.equal(isDemotion(standing("owner"), { role: "owner" }, ROLES), false);
  assert.equal(isDemotion(standing("admin"), held(MODERATOR), ROLES), true);
  assert.equal(isDemotion(standing("admin"), { role: "admin" }, ROLES), false);
  const manager = allowed(MANAGER.permissions);
  assert.equal(isDemotion(manager, { role: "member" }, ROLES), true);
  assert.equal(isDemotion(manager, held(MANAGER), ROLES), false);
  // What the settings leave to every member stays.
  assert.equal(isDemotion(allowed(["members.invite"], { membersMayInvite: true }), { role: "member" }, ROLES), false);
  // Whatever an unknown role allows, nobody can say it is as much.
  assert.equal(isDemotion(manager, held(MODERATOR), undefined), true);
});

test("the list says how many people have a role and what it allows", () => {
  assert.equal(memberCountOf(LIST, "member"), 20);
  assert.equal(memberCountOf(LIST, "r-mod"), 3);
  assert.equal(memberCountOf(LIST, "gone"), null);
  assert.deepEqual(listedPermissions(LIST, "r-mod"), ["messages.moderate"]);
  assert.deepEqual(listedPermissions(LIST, "member"), ["emoji.add"]);
  assert.deepEqual(listedPermissions(LIST, "gone"), []);
});

test("a new role begins as a copy of the one asked for, otherwise of what members may, never of a guest", () => {
  assert.equal(sourceRole(LIST, undefined), "member");
  assert.equal(sourceRole(LIST, "admin"), "admin");
  assert.equal(sourceRole(LIST, "r-mod"), "r-mod");
  assert.equal(sourceRole(LIST, "gone"), "member");
  assert.equal(sourceRole(LIST, "guest"), "member");
});

test("another role to begin with keeps the switches that were changed", () => {
  const draft = roleDraft({ name: "Support", description: "Hilft", permissions: ["channels.create", "emoji.add"] });
  const changed = { ...draft, "emoji.add": false, "messages.moderate": true };
  const next = withPermissionsOf(changed, ["channels.create", "emoji.add"], ["emoji.add", "members.invite"]);
  assert.deepEqual(chosenPermissions(next), ["members.invite", "messages.moderate"]);
  assert.equal(next.name, "Support");
  assert.equal(next.description, "Hilft");
  // Untouched, the draft is what the other role allows.
  assert.deepEqual(chosenPermissions(withPermissionsOf(draft, ["channels.create", "emoji.add"], ["members.invite"])), [
    "members.invite",
  ]);
});

test("the editor holds name, description and every permission; creating sends those that are on", () => {
  const draft = roleDraft({ name: "", description: "", permissions: ["messages.moderate"] });
  assert.deepEqual(Object.keys(draft).sort(), ["description", "name", ...NAMES].sort());
  assert.deepEqual(chosenPermissions(draft), ["messages.moderate"]);
  assert.deepEqual(roleCreate({ ...draft, name: " Moderator ", "members.invite": true }), {
    name: "Moderator",
    permissions: ["members.invite", "messages.moderate"],
  });
  assert.deepEqual(roleCreate({ ...draft, name: "Host", description: " Looks after us " }), {
    name: "Host",
    description: "Looks after us",
    permissions: ["messages.moderate"],
  });
});

test("only what changed goes to the server, the permissions as a whole list with those this client does not know", () => {
  const later = role("r1", "Host", ["messages.moderate", "later.permission"]);
  const edit = (changes) => roleUpdate(changedFields(roleDraft(later), { ...roleDraft(later), ...changes }), later);
  assert.deepEqual(edit({ name: " Hosts " }), { name: "Hosts" });
  assert.deepEqual(edit({ description: "New" }), { description: "New" });
  assert.deepEqual(edit({ "channels.manage": true }), {
    permissions: ["channels.manage", "messages.moderate", "later.permission"],
  });
  assert.deepEqual(edit({ "messages.moderate": false }), { permissions: ["later.permission"] });
  assert.deepEqual(takenPermissions({ "messages.moderate": false, "channels.manage": true, name: "x" }), [
    "messages.moderate",
  ]);
});

test("name and description are checked like on the server, counted in characters", () => {
  assert.equal(roleNameProblem(""), "required");
  assert.equal(roleNameProblem("🎉".repeat(40)), null);
  assert.equal(roleNameProblem("a".repeat(41)), "too_long");
  assert.equal(roleDescriptionProblem(` ${"a".repeat(250)} `), null);
  assert.equal(roleDescriptionProblem("a".repeat(251)), "too_long");
});

test("the settings hold a part of what members and guests may, each switch once and all of them", () => {
  const settings = Object.keys(spec.components.schemas.SpaceSettings.properties);
  const switched = [...Object.values(MEMBER_SWITCHES), ...Object.values(GUEST_SWITCHES)];
  assert.equal(new Set(switched).size, switched.length);
  // Opening the Space to applications is the owners' and in no role.
  const expected = settings.filter((key) => /^(members|guests)May/.test(key) && key !== "membersMayConnectApps");
  assert.deepEqual([...switched].sort(), expected.sort());
  assert.deepEqual(BUILT_IN_ROLES.filter(isSwitched), ["member", "guest"]);
});

test("the switches of a built-in role are stored as settings, only those that changed", () => {
  const settings = { membersMayInvite: true, membersMayMentionChannel: false, guestsMayMentionChannel: true };
  const draft = switchDraft("member", settings);
  assert.deepEqual(draft, {
    "members.invite": true,
    "channels.create": false,
    "channels.mention_all": false,
    "groups.create": false,
    // A pod of an earlier release does not name it; it is on by default.
    "emoji.add": true,
    "integrations.manage": false,
  });
  assert.deepEqual(switchesUpdate("member", changedFields(draft, { ...draft, "members.invite": false })), {
    settings: { membersMayInvite: false },
  });
  // The switch of guests keeps its value while members may not either.
  assert.deepEqual(switchDraft("guest", settings), { "channels.mention_all": true });
  assert.deepEqual(switchDraft("guest", {}), { "channels.mention_all": false });
  assert.deepEqual(switchesUpdate("guest", { "channels.mention_all": false }), {
    settings: { guestsMayMentionChannel: false },
  });
});

test("taking something from members concerns the guests who had it through them as well", () => {
  const on = { membersMayMentionChannel: true, guestsMayMentionChannel: true };
  assert.equal(affectedBySwitches("member", ["members.invite"], on, LIST), 20);
  assert.equal(affectedBySwitches("member", ["channels.mention_all"], on, LIST), 24);
  assert.equal(affectedBySwitches("member", ["channels.mention_all"], { membersMayMentionChannel: true }, LIST), 20);
  assert.equal(affectedBySwitches("guest", ["channels.mention_all"], on, LIST), 4);
});

test("a role takes its place by name, digits as numbers, and leaves the list", () => {
  const names = (list) => list.items.map(({ name }) => name);
  const list = { ...LIST, items: [role("r1", "alpha"), role("r2", "Team 9"), role("r3", "Team 10")] };
  assert.deepEqual(names(withRole(list, role("r4", "Beta"))), ["alpha", "Beta", "Team 9", "Team 10"]);
  assert.deepEqual(names(withRole(list, role("r1", "Zeta"))), ["Team 9", "Team 10", "Zeta"]);
  assert.deepEqual(names(withoutRole(list, "r2")), ["alpha", "Team 10"]);
  assert.equal(withRole(undefined, MODERATOR), undefined);
  assert.equal(withoutRole(undefined, "r1"), undefined);
});

test("a permission is a switch, on where the role allows it", () => {
  const switches = permissionSwitches(["emoji.add"]);
  assert.equal(Object.keys(switches).length, NAMES.length);
  assert.equal(switches["emoji.add"], true);
  assert.equal(switches["space.manage"], false);
});
