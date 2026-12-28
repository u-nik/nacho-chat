import assert from "node:assert/strict";
import test from "node:test";
import {
  assignableRoles,
  canAddEmoji,
  canAddToChannel,
  canCreateChannel,
  canCreateGroup,
  canCreateSpaces,
  canDeleteMessage,
  canDeleteSpace,
  canDescribeChannel,
  canEditMessage,
  canEditSpaceSettings,
  canExportSpace,
  canImportWorkspace,
  canInvite,
  canInviteGuests,
  canManageBots,
  canManageChannels,
  canManageDomains,
  canManageGroup,
  canManageMember,
  canMentionChannel,
  canMentionGroup,
  canOpenToApplications,
  canReadAuditLog,
  canRemoveEmoji,
  canRemoveFile,
  canRenameChannel,
  canSetRetention,
  canShareChannels,
  hasMemberActions,
  isDemotion,
  memberActions,
  seesWholeSpace,
} from "../../src/lib/permissions.ts";

const ROLES = ["owner", "admin", "member"];

test("whoever the account does not deny creates Spaces, also with an api of the previous release", () => {
  assert.equal(canCreateSpaces({ canCreateSpaces: true }), true);
  assert.equal(canCreateSpaces({ canCreateSpaces: false }), false);
  assert.equal(canCreateSpaces({}), true);
});

test("owners and admins change the settings, only owners delete, export and set the retention", () => {
  assert.deepEqual(ROLES.map(canEditSpaceSettings), [true, true, false]);
  assert.deepEqual(ROLES.map(canDeleteSpace), [true, false, false]);
  assert.deepEqual(ROLES.map(canExportSpace), [true, false, false]);
  assert.deepEqual(ROLES.map(canImportWorkspace), [true, false, false]);
  assert.deepEqual(ROLES.map(canReadAuditLog), [true, false, false]);
  assert.deepEqual(ROLES.map(canSetRetention), [true, false, false]);
  assert.deepEqual([...ROLES, "guest"].map(canManageDomains), [true, false, false, false]);
});

test("members invite only if the Space allows it", () => {
  assert.equal(canInvite("member", { membersMayInvite: false }), false);
  assert.equal(canInvite("member", { membersMayInvite: true }), true);
  assert.equal(canInvite("admin", { membersMayInvite: false }), true);
  assert.equal(canInvite("owner", { membersMayInvite: false }), true);
});

test("admins do not manage owners, members manage nobody", () => {
  assert.equal(canManageMember("owner", "owner"), true);
  assert.equal(canManageMember("admin", "owner"), false);
  assert.equal(canManageMember("admin", "admin"), true);
  assert.equal(canManageMember("admin", "member"), true);
  for (const target of ROLES) {
    assert.equal(canManageMember("member", target), false);
  }
});

test("only owners may appoint owners", () => {
  assert.deepEqual(assignableRoles("owner", "member"), ["owner", "admin", "member", "guest"]);
  assert.deepEqual(assignableRoles("owner", "admin"), ["owner", "admin", "member"]);
  assert.deepEqual(assignableRoles("admin", "member"), ["admin", "member", "guest"]);
  assert.deepEqual(assignableRoles("admin", "admin"), ["admin", "member"]);
  assert.deepEqual(assignableRoles("admin", "owner"), []);
  assert.deepEqual(assignableRoles("member", "member"), []);
});

// apps/server/internal/authz: a guest becomes a member and a member a guest, by whoever manages the Space; nobody is
// owner or admin while a guest.
test("a guest becomes a member and a member a guest, nothing else", () => {
  for (const actor of ["owner", "admin"]) {
    assert.deepEqual(assignableRoles(actor, "guest"), ["member", "guest"], actor);
    assert.ok(assignableRoles(actor, "member").includes("guest"), actor);
  }
  assert.ok(!assignableRoles("owner", "owner").includes("guest"));
  assert.ok(!assignableRoles("owner", "admin").includes("guest"));
  assert.deepEqual(assignableRoles("member", "guest"), []);
  assert.deepEqual(assignableRoles("guest", "member"), []);
  assert.deepEqual(assignableRoles("guest", "guest"), []);
});

test("owners and admins manage guests; a guest manages nobody", () => {
  assert.equal(canManageMember("owner", "guest"), true);
  assert.equal(canManageMember("admin", "guest"), true);
  assert.equal(canManageMember("member", "guest"), false);
  for (const target of [...ROLES, "guest"]) {
    assert.equal(canManageMember("guest", target), false, target);
  }
  const admin = { memberId: "m1", role: "admin" };
  assert.deepEqual(memberActions(admin, { id: "m2", role: "guest", status: "active" }), {
    roles: ["member", "guest"],
    setStatus: true,
    remove: true,
    rename: false,
    leave: false,
  });
  // On their own entry a guest renames themselves and leaves the Space, and nothing more.
  const guest = { memberId: "g1", role: "guest" };
  assert.deepEqual(memberActions(guest, { id: "g1", role: "guest", status: "active" }), {
    roles: [],
    setStatus: false,
    remove: false,
    rename: true,
    leave: true,
  });
  assert.equal(hasMemberActions(memberActions(guest, { id: "m2", role: "member", status: "active" })), false);
});

test("a guest sees only what they belong to and invites nobody", () => {
  assert.deepEqual([...ROLES, "guest"].map(seesWholeSpace), [true, true, true, false]);
  assert.deepEqual([...ROLES, "guest"].map(canInviteGuests), [true, true, false, false]);
  for (const settings of [{ membersMayInvite: true }, { membersMayInvite: false }]) {
    assert.equal(canInvite("guest", settings), false, JSON.stringify(settings));
  }
});

test("on the own entry: display name and leaving, but neither removing nor deactivating", () => {
  const actions = memberActions({ memberId: "m1", role: "owner" }, { id: "m1", role: "owner", status: "active" });
  assert.deepEqual(actions, {
    roles: ["owner", "admin", "member"],
    setStatus: false,
    remove: false,
    rename: true,
    leave: true,
  });
});

test("a plain member has nothing to do on other entries", () => {
  const actions = memberActions({ memberId: "m1", role: "member" }, { id: "m2", role: "member", status: "active" });
  assert.equal(hasMemberActions(actions), false);
  const own = memberActions({ memberId: "m1", role: "member" }, { id: "m1", role: "member", status: "active" });
  assert.deepEqual(own, { roles: [], setStatus: false, remove: false, rename: true, leave: true });
});

test("an admin manages members, not an owner", () => {
  const admin = { memberId: "m1", role: "admin" };
  assert.deepEqual(memberActions(admin, { id: "m2", role: "member", status: "deactivated" }), {
    roles: ["admin", "member", "guest"],
    setStatus: true,
    remove: true,
    rename: false,
    leave: false,
  });
  assert.equal(hasMemberActions(memberActions(admin, { id: "m3", role: "owner", status: "active" })), false);
});

test("nothing can be changed on a removed member any more, not even on the own entry", () => {
  const owner = { memberId: "m1", role: "owner" };
  assert.equal(hasMemberActions(memberActions(owner, { id: "m2", role: "member", status: "removed" })), false);
  assert.equal(hasMemberActions(memberActions(owner, { id: "m1", role: "owner", status: "removed" })), false);
});

test("demoted is whoever may do less afterwards than before", () => {
  assert.equal(isDemotion("owner", "admin"), true);
  assert.equal(isDemotion("owner", "member"), true);
  assert.equal(isDemotion("admin", "member"), true);
  assert.equal(isDemotion("member", "guest"), true);
  assert.equal(isDemotion("admin", "owner"), false);
  assert.equal(isDemotion("member", "admin"), false);
  assert.equal(isDemotion("guest", "member"), false);
  for (const role of [...ROLES, "guest"]) {
    assert.equal(isDemotion(role, role), false, role);
  }
});

test("only whoever wrote a message edits it", () => {
  for (const role of ROLES) {
    assert.equal(canEditMessage({ memberId: "ich", role }, "ich"), true);
    assert.equal(canEditMessage({ memberId: "ich", role }, "jemand"), false);
  }
});

test("whoever wrote a message deletes it; owners and admins delete other people's", () => {
  for (const role of ROLES) {
    assert.equal(canDeleteMessage({ memberId: "ich", role }, "ich"), true);
  }
  assert.deepEqual(
    ROLES.map((role) => canDeleteMessage({ memberId: "ich", role }, "jemand")),
    [true, true, false],
  );
});

test("whoever may delete a message removes a file from it", () => {
  for (const role of ROLES) {
    assert.equal(canRemoveFile({ memberId: "ich", role }, "ich"), true);
  }
  assert.deepEqual(
    ROLES.map((role) => canRemoveFile({ memberId: "ich", role }, "jemand")),
    [true, true, false],
  );
});

// From here on line by line like apps/server/internal/authz/authz_test.go; a guest has none of these rights, and a role
// nobody assigns has no rights at all.
const ANY_ROLE = [...ROLES, "guest", ""];
const MANAGES = { owner: true, admin: true, member: false, guest: false, "": false };

test("owners and admins can always create a channel, members only if the Space allows it", () => {
  const cases = [
    [{ membersMayInvite: true, membersMayCreateChannels: true }, [true, true, true, false, false]],
    [{ membersMayInvite: false, membersMayCreateChannels: false }, [true, true, false, false, false]],
    [{ membersMayInvite: true, membersMayCreateChannels: false }, [true, true, false, false, false]],
  ];
  for (const [settings, want] of cases) {
    assert.deepEqual(
      ANY_ROLE.map((role) => canCreateChannel(role, settings)),
      want,
      JSON.stringify(settings),
    );
  }
});

test("inviting does not depend on the right to create channels", () => {
  const settings = { membersMayInvite: false, membersMayCreateChannels: true };
  assert.deepEqual(
    ANY_ROLE.map((role) => canInvite(role, settings)),
    [true, true, false, false, false],
  );
});

test("owners and admins manage channels", () => {
  assert.deepEqual(ANY_ROLE.map(canManageChannels), [true, true, false, false, false]);
});

test("a channel is renamed by whoever created it and by whoever manages the Space", () => {
  for (const role of ANY_ROLE) {
    const actor = { memberId: "ich", role };
    assert.equal(canRenameChannel(actor, "jemand"), MANAGES[role], `${role}: someone else's channel`);
    assert.equal(canRenameChannel(actor, null), MANAGES[role], `${role}: channel without creator`);
    assert.equal(canRenameChannel(actor, "ich"), role !== "guest" && role !== "", `${role}: own channel`);
  }
});

test("topic and description are changed by the channel's members except guests and whoever manages the Space", () => {
  for (const role of ANY_ROLE) {
    assert.equal(canDescribeChannel(role, true), role !== "guest", role);
    assert.equal(canDescribeChannel(role, false), MANAGES[role], role);
  }
});

test("members of a channel add others, managers also to public channels from outside", () => {
  for (const role of ANY_ROLE.filter((candidate) => candidate !== "guest")) {
    assert.equal(canAddToChannel(role, true, true), true, `${role}: member, public`);
    assert.equal(canAddToChannel(role, true, false), true, `${role}: member, private`);
    assert.equal(canAddToChannel(role, false, true), MANAGES[role], `${role}: outside, public`);
    // Managing the Space does not open a private channel.
    assert.equal(canAddToChannel(role, false, false), false, `${role}: outside, private`);
  }
});

test("only whoever manages the Space adds a guest, under the same rule otherwise; a guest adds nobody", () => {
  for (const role of ANY_ROLE.filter((candidate) => candidate !== "guest")) {
    assert.equal(canAddToChannel(role, true, true, true), MANAGES[role], `${role}: member, public`);
    assert.equal(canAddToChannel(role, true, false, true), MANAGES[role], `${role}: member, private`);
    assert.equal(canAddToChannel(role, false, true, true), MANAGES[role], `${role}: outside, public`);
    assert.equal(canAddToChannel(role, false, false, true), false, `${role}: outside, private`);
  }
  for (const inChannel of [true, false]) {
    for (const isPublic of [true, false]) {
      for (const guest of [true, false]) {
        assert.equal(canAddToChannel("guest", inChannel, isPublic, guest), false, `${inChannel} ${isPublic} ${guest}`);
      }
    }
  }
});

test("@channel and @here: managers always, members with the switch, everyone in direct messages", () => {
  const off = { membersMayMentionChannel: false };
  const on = { membersMayMentionChannel: true };
  for (const kind of ["public", "private"]) {
    assert.equal(canMentionChannel("owner", off, kind), true);
    assert.equal(canMentionChannel("admin", off, kind), true);
    assert.equal(canMentionChannel("member", off, kind), false, `${kind}: member without the switch`);
    assert.equal(canMentionChannel("member", on, kind), true);
  }
  // The server checks the right only in channels; the client is not stricter.
  for (const kind of ["dm", "group_dm"]) {
    assert.equal(canMentionChannel("member", off, kind), true, kind);
    assert.equal(canMentionChannel("guest", off, kind), true, kind);
  }
});

test("@channel and @here for guests: only if the switch for guests and the one for members are both on", () => {
  const cases = [
    [{ membersMayMentionChannel: true, guestsMayMentionChannel: true }, true],
    [{ membersMayMentionChannel: true, guestsMayMentionChannel: false }, false],
    // The switch for guests widens the one for members and does nothing without it.
    [{ membersMayMentionChannel: false, guestsMayMentionChannel: true }, false],
    [{ membersMayMentionChannel: false, guestsMayMentionChannel: false }, false],
    // A server of the previous release does not send the switch for guests.
    [{ membersMayMentionChannel: true }, false],
  ];
  for (const [settings, want] of cases) {
    for (const kind of ["public", "private"]) {
      assert.equal(canMentionChannel("guest", settings, kind), want, `${kind} ${JSON.stringify(settings)}`);
    }
  }
  // The switch for guests changes nothing for members.
  assert.equal(
    canMentionChannel("member", { membersMayMentionChannel: false, guestsMayMentionChannel: true }, "public"),
    false,
  );
});
test("bots are managed by owners and admins, by members only if the Space allows it", () => {
  for (const settings of [{ membersMayManageBots: false }, {}]) {
    assert.equal(canManageBots("owner", settings), true);
    assert.equal(canManageBots("admin", settings), true);
    assert.equal(canManageBots("member", settings), false);
  }
  assert.equal(canManageBots("member", { membersMayManageBots: true }), true);
});

test("the member list offers nothing on a bot, not even to an owner", () => {
  const owner = { memberId: "m1", role: "owner" };
  assert.equal(
    hasMemberActions(memberActions(owner, { id: "b1", role: "member", status: "active", kind: "bot" })),
    false,
  );
  assert.equal(
    hasMemberActions(memberActions(owner, { id: "m2", role: "member", status: "active", kind: "person" })),
    true,
  );
});

test("owners and admins create and manage every group; members only with the switch, and only their own", () => {
  const on = { membersMayManageGroups: true };
  const off = { membersMayManageGroups: false };
  assert.deepEqual(
    ROLES.map((role) => canCreateGroup(role, off)),
    [true, true, false],
  );
  assert.equal(canCreateGroup("member", on), true);
  for (const role of ["owner", "admin"]) {
    assert.equal(canManageGroup({ memberId: "me", role }, off, "someone"), true, role);
  }
  assert.equal(canManageGroup({ memberId: "me", role: "member" }, on, "me"), true);
  assert.equal(canManageGroup({ memberId: "me", role: "member" }, on, "someone"), false, "somebody else's group");
  assert.equal(canManageGroup({ memberId: "me", role: "member" }, off, "me"), false, "without the switch");
});

test("a group up to 50 active members may be mentioned by anybody; a larger one in a channel needs @channel", () => {
  const off = { membersMayMentionChannel: false };
  const on = { membersMayMentionChannel: true };
  assert.equal(canMentionGroup("member", off, "public", 50), true);
  assert.equal(canMentionGroup("member", off, "private", 51), false);
  assert.equal(canMentionGroup("member", on, "public", 51), true);
  assert.equal(canMentionGroup("admin", off, "public", 1000), true);
  assert.equal(canMentionGroup("member", off, "dm", 1000), true, "in a direct message everybody may");
  assert.equal(canMentionGroup("member", off, "group_dm", 1000), true);
});

test("the member list offers nothing on somebody of another space, not even to an owner", () => {
  const owner = { memberId: "m1", role: "owner" };
  assert.equal(
    hasMemberActions(memberActions(owner, { id: "x1", role: "member", status: "active", kind: "external" })),
    false,
  );
});

test("owners and admins share channels with other spaces, as the server's ShareChannels says", () => {
  assert.deepEqual(ANY_ROLE.map(canShareChannels), [true, true, false, false, false]);
});

test("only owners open a space to applications, as the server's OpenToApps says", () => {
  assert.deepEqual(ANY_ROLE.map(canOpenToApplications), [true, false, false, false, false]);
});

test("owners and admins add emoji, members while the space allows it; whoever added one removes it, a guest none", () => {
  const off = { membersMayAddEmoji: false };
  assert.deepEqual(
    ["owner", "admin", "member", "guest"].map((role) => canAddEmoji(role, { membersMayAddEmoji: true })),
    [true, true, true, false],
  );
  assert.deepEqual(
    ["owner", "admin", "member", "guest"].map((role) => canAddEmoji(role, off)),
    [true, true, false, false],
  );
  // A pod of the previous release does not name the switch: it is on by default.
  assert.equal(canAddEmoji("member", {}), true);
  for (const role of ["owner", "admin"]) {
    assert.equal(canRemoveEmoji({ memberId: "me", role }, "someone"), true, role);
  }
  assert.equal(canRemoveEmoji({ memberId: "me", role: "member" }, "me"), true);
  assert.equal(canRemoveEmoji({ memberId: "me", role: "member" }, "someone"), false);
  assert.equal(canRemoveEmoji({ memberId: "me", role: "guest" }, "me"), false);
});
