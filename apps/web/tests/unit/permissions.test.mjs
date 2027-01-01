import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { parse } from "yaml";
import { PERMISSIONS } from "../../src/constants/roles.ts";
import {
  can,
  canAddToChannel,
  canAllowFormulas,
  canAllowSelfDeleting,
  canCreateSpaces,
  canDeleteMessage,
  canDeleteSpace,
  canDescribeChannel,
  canEditMessage,
  canEditRoles,
  canExportSpace,
  canImportWorkspace,
  canInvite,
  canManageDomains,
  canManageGroup,
  canMentionChannel,
  canMentionGroup,
  canOpenToApplications,
  canRemoveEmoji,
  canRemoveFile,
  canRenameChannel,
  canSetRetention,
  ownPermissions,
  permissionsOfBuiltIn,
  seesWholeSpace,
} from "../../src/lib/permissions.ts";
import { allowed, standing } from "./support/standing.mjs";

const spec = parse(readFileSync(new URL("../../../server/openapi/openapi.yaml", import.meta.url), "utf8"));

const ROLES = ["owner", "admin", "member"];
// A role nobody assigns has no rights at all.
const ANY_ROLE = [...ROLES, "guest", ""];
const MANAGES = { owner: true, admin: true, member: false, guest: false, "": false };

const SWITCHES = {
  membersMayInvite: "members.invite",
  membersMayCreateChannels: "channels.create",
  membersMayMentionChannel: "channels.mention_all",
  membersMayManageGroups: "groups.create",
  membersMayAddEmoji: "emoji.add",
  membersMayManageBots: "integrations.manage",
};
const settingsOf = (value) => Object.fromEntries(Object.keys(SWITCHES).map((key) => [key, value]));
const ALL_OFF = settingsOf(false);
const ALL_ON = settingsOf(true);

test("the client knows every permission of the API description", () => {
  assert.deepEqual([...PERMISSIONS].sort(), [...spec.components.schemas.Permission.enum].sort());
});

test("whoever the account does not deny creates Spaces, also with an api of the previous release", () => {
  assert.equal(canCreateSpaces({ canCreateSpaces: true }), true);
  assert.equal(canCreateSpaces({ canCreateSpaces: false }), false);
  assert.equal(canCreateSpaces({}), true);
});

// apps/server/internal/authz/permissions.go: what the server works out for the roles every Space has.
test("an owner may everything, an admin everything but read the audit log, whatever the settings say", () => {
  for (const settings of [ALL_OFF, ALL_ON]) {
    assert.deepEqual(permissionsOfBuiltIn("owner", settings), PERMISSIONS);
    assert.deepEqual(
      permissionsOfBuiltIn("admin", settings),
      PERMISSIONS.filter((permission) => permission !== "audit.read"),
    );
    assert.deepEqual(permissionsOfBuiltIn("", settings), []);
  }
});

test("a member may what the settings say, each switch one permission", () => {
  assert.deepEqual(permissionsOfBuiltIn("member", ALL_OFF), []);
  assert.deepEqual(permissionsOfBuiltIn("member", ALL_ON).sort(), Object.values(SWITCHES).sort());
  for (const [key, permission] of Object.entries(SWITCHES)) {
    assert.deepEqual(permissionsOfBuiltIn("member", { ...ALL_OFF, [key]: true }), [permission], key);
  }
  // A pod of an earlier release may not name a switch: adding emoji is on by default, everything else off.
  assert.deepEqual(permissionsOfBuiltIn("member", {}), ["emoji.add"]);
});

test("a guest may address everybody only if the switch for guests and the one for members are both on", () => {
  const cases = [
    [{ membersMayMentionChannel: true, guestsMayMentionChannel: true }, ["channels.mention_all"]],
    [{ membersMayMentionChannel: true, guestsMayMentionChannel: false }, []],
    // The switch for guests widens the one for members and does nothing without it.
    [{ membersMayMentionChannel: false, guestsMayMentionChannel: true }, []],
    // A server of the previous release does not send the switch for guests.
    [{ membersMayMentionChannel: true }, []],
  ];
  for (const [settings, want] of cases) {
    assert.deepEqual(permissionsOfBuiltIn("guest", { ...ALL_ON, ...settings }), want, JSON.stringify(settings));
  }
  // It changes nothing for members.
  assert.deepEqual(permissionsOfBuiltIn("member", { ...ALL_OFF, guestsMayMentionChannel: true }), []);
});

test("what the server says one may counts, not the role and the settings; without it, those do", () => {
  // A role of the Space may less than every member as well as more.
  const moderator = allowed(["messages.moderate"], ALL_ON);
  assert.deepEqual(ownPermissions(moderator), ["messages.moderate"]);
  assert.equal(can(moderator, "messages.moderate"), true);
  assert.equal(can(moderator, "members.invite"), false);
  assert.equal(can(allowed([], ALL_ON), "emoji.add"), false);
  // A pod of an earlier release knows only the four roles.
  assert.equal(can(standing("member", ALL_ON), "members.invite"), true);
  assert.equal(can(standing("admin", ALL_OFF), "space.manage"), true);
});

test("only owners delete, export and import, set the retention, open to applications, edit roles and manage domains", () => {
  for (const check of [
    canDeleteSpace,
    canExportSpace,
    canImportWorkspace,
    canSetRetention,
    canOpenToApplications,
    canAllowSelfDeleting,
    canAllowFormulas,
    canEditRoles,
    canManageDomains,
  ]) {
    assert.deepEqual(ANY_ROLE.map(check), [true, false, false, false, false], check.name);
  }
});

test("whoever may invite members or guests gets to invite", () => {
  assert.equal(canInvite(allowed(["members.invite"])), true);
  assert.equal(canInvite(allowed(["guests.manage"])), true);
  assert.equal(canInvite(allowed(["members.manage"])), false);
  assert.equal(canInvite(standing("member", ALL_OFF)), false);
  assert.equal(canInvite(standing("member", { ...ALL_OFF, membersMayInvite: true })), true);
  assert.equal(canInvite(standing("guest", ALL_ON)), false);
});

test("a guest sees only what they belong to", () => {
  assert.deepEqual([...ROLES, "guest"].map(seesWholeSpace), [true, true, true, false]);
});

test("only whoever wrote a message edits it", () => {
  for (const space of [...ROLES.map((role) => standing(role)), allowed(PERMISSIONS)]) {
    assert.equal(canEditMessage(space, "me"), true);
    assert.equal(canEditMessage(space, "somebody"), false);
  }
});

test("whoever wrote a message deletes it and its files; whoever moderates also those of others", () => {
  for (const check of [canDeleteMessage, canRemoveFile]) {
    for (const space of [...ROLES.map((role) => standing(role)), allowed([])]) {
      assert.equal(check(space, "me"), true);
    }
    assert.deepEqual(
      ROLES.map((role) => check(standing(role, ALL_ON), "somebody")),
      [true, true, false],
    );
    assert.equal(check(allowed(["messages.moderate"]), "somebody"), true);
    assert.equal(check(allowed(PERMISSIONS.filter((name) => name !== "messages.moderate")), "somebody"), false);
  }
});

// From here on line by line like apps/server/internal/authz/authz_test.go; a guest has none of these rights.
test("a channel is renamed by whoever created it and by whoever manages channels", () => {
  for (const role of ANY_ROLE) {
    const space = standing(role);
    assert.equal(canRenameChannel(space, "somebody"), MANAGES[role], `${role}: someone else's channel`);
    assert.equal(canRenameChannel(space, null), MANAGES[role], `${role}: channel without creator`);
    assert.equal(canRenameChannel(space, "me"), role !== "guest" && role !== "", `${role}: own channel`);
  }
  assert.equal(canRenameChannel(allowed(["channels.manage"]), "somebody"), true);
  assert.equal(canRenameChannel(allowed([]), "somebody"), false);
  assert.equal(canRenameChannel(allowed([]), "me"), true);
});

test("topic and description are changed by the channel's members except guests and whoever manages channels", () => {
  for (const role of ANY_ROLE) {
    assert.equal(canDescribeChannel(standing(role), true), role !== "guest", role);
    assert.equal(canDescribeChannel(standing(role), false), MANAGES[role], role);
  }
  assert.equal(canDescribeChannel(allowed(["channels.manage"]), false), true);
  assert.equal(canDescribeChannel(allowed([]), true), true);
});

test("members of a channel add others, whoever manages channels also to public ones from outside", () => {
  const people = [
    ...ANY_ROLE.filter((role) => role !== "guest").map((role) => [role, standing(role), MANAGES[role]]),
    ["channels.manage", allowed(["channels.manage"]), true],
    ["nothing", allowed([]), false],
  ];
  for (const [who, space, manages] of people) {
    assert.equal(canAddToChannel(space, true, true), true, `${who}: member, public`);
    assert.equal(canAddToChannel(space, true, false), true, `${who}: member, private`);
    assert.equal(canAddToChannel(space, false, true), manages, `${who}: outside, public`);
    // Managing channels does not open a private one.
    assert.equal(canAddToChannel(space, false, false), false, `${who}: outside, private`);
  }
});

test("only whoever manages guests adds a guest, under the same rule otherwise; a guest adds nobody", () => {
  const people = [
    ...ANY_ROLE.filter((role) => role !== "guest").map((role) => [role, standing(role), MANAGES[role]]),
    ["guests.manage", allowed(["guests.manage"]), true],
    ["channels.manage", allowed(["channels.manage"]), false],
  ];
  for (const [who, space, manages] of people) {
    assert.equal(canAddToChannel(space, true, true, true), manages, `${who}: member, public`);
    assert.equal(canAddToChannel(space, true, false, true), manages, `${who}: member, private`);
    assert.equal(canAddToChannel(space, false, true, true), manages, `${who}: outside, public`);
    assert.equal(canAddToChannel(space, false, false, true), false, `${who}: outside, private`);
  }
  for (const inChannel of [true, false]) {
    for (const isPublic of [true, false]) {
      for (const guest of [true, false]) {
        assert.equal(
          canAddToChannel(standing("guest", ALL_ON), inChannel, isPublic, guest),
          false,
          `${inChannel} ${isPublic} ${guest}`,
        );
      }
    }
  }
});

test("@channel and @here are a permission in channels and for everybody in direct messages", () => {
  for (const kind of ["public", "private"]) {
    assert.equal(canMentionChannel(standing("owner", ALL_OFF), kind), true);
    assert.equal(canMentionChannel(standing("admin", ALL_OFF), kind), true);
    assert.equal(canMentionChannel(standing("member", ALL_OFF), kind), false, `${kind}: member without the switch`);
    assert.equal(canMentionChannel(standing("member", ALL_ON), kind), true);
    assert.equal(canMentionChannel(allowed(["channels.mention_all"]), kind), true);
    assert.equal(
      canMentionChannel(allowed([], ALL_ON), kind),
      false,
      "the switch says nothing about a role of the Space",
    );
  }
  // The server checks the right only in channels; the client is not stricter.
  for (const kind of ["dm", "group_dm"]) {
    assert.equal(canMentionChannel(standing("member", ALL_OFF), kind), true, kind);
    assert.equal(canMentionChannel(standing("guest", ALL_OFF), kind), true, kind);
    assert.equal(canMentionChannel(allowed([]), kind), true, kind);
  }
});

test("a group up to 50 active members may be mentioned by anybody; a larger one in a channel needs @channel", () => {
  const off = standing("member", ALL_OFF);
  assert.equal(canMentionGroup(off, "public", 50), true);
  assert.equal(canMentionGroup(off, "private", 51), false);
  assert.equal(canMentionGroup(standing("member", ALL_ON), "public", 51), true);
  assert.equal(canMentionGroup(allowed(["channels.mention_all"]), "public", 51), true);
  assert.equal(canMentionGroup(standing("admin", ALL_OFF), "public", 1000), true);
  assert.equal(canMentionGroup(off, "dm", 1000), true, "in a direct message everybody may");
  assert.equal(canMentionGroup(off, "group_dm", 1000), true);
});

test("whoever manages groups changes every one, whoever may only create them their own", () => {
  assert.equal(canManageGroup(standing("owner", ALL_OFF), "somebody"), true);
  assert.equal(canManageGroup(standing("admin", ALL_OFF), "somebody"), true);
  assert.equal(canManageGroup(allowed(["groups.manage"]), "somebody"), true);
  for (const space of [standing("member", ALL_ON), allowed(["groups.create"])]) {
    assert.equal(canManageGroup(space, "me"), true);
    assert.equal(canManageGroup(space, "somebody"), false, "somebody else's group");
  }
  assert.equal(canManageGroup(standing("member", ALL_OFF), "me"), false, "without the switch");
  assert.equal(canManageGroup(allowed([]), "me"), false);
});

test("whoever added an emoji removes it, whoever manages them every one, a guest none", () => {
  for (const space of [standing("owner"), standing("admin"), allowed(["emoji.manage"])]) {
    assert.equal(canRemoveEmoji(space, "somebody"), true);
  }
  // Also without being allowed to add another.
  for (const space of [standing("member", ALL_OFF), allowed([])]) {
    assert.equal(canRemoveEmoji(space, "me"), true);
    assert.equal(canRemoveEmoji(space, "somebody"), false);
  }
  assert.equal(canRemoveEmoji(allowed(["emoji.add"]), "somebody"), false);
  assert.equal(canRemoveEmoji(standing("guest", ALL_ON), "me"), false);
});
