import assert from "node:assert/strict";
import test from "node:test";
import {
  assignableRoles,
  canAddToChannel,
  canCreateChannel,
  canDeleteMessage,
  canDeleteSpace,
  canDescribeChannel,
  canEditMessage,
  canEditSpaceSettings,
  canExportSpace,
  canInvite,
  canManageChannels,
  canManageMember,
  canMentionChannel,
  canRenameChannel,
  hasMemberActions,
  isDemotion,
  memberActions,
} from "../../src/lib/permissions.ts";

const ROLES = ["owner", "admin", "member"];

test("Einstellungen ändern Owner und Admins, löschen und exportieren nur Owner", () => {
  assert.deepEqual(ROLES.map(canEditSpaceSettings), [true, true, false]);
  assert.deepEqual(ROLES.map(canDeleteSpace), [true, false, false]);
  assert.deepEqual(ROLES.map(canExportSpace), [true, false, false]);
});

test("Mitglieder laden nur ein, wenn der Space es erlaubt", () => {
  assert.equal(canInvite("member", { membersMayInvite: false }), false);
  assert.equal(canInvite("member", { membersMayInvite: true }), true);
  assert.equal(canInvite("admin", { membersMayInvite: false }), true);
  assert.equal(canInvite("owner", { membersMayInvite: false }), true);
});

test("Admins verwalten keine Owner, Mitglieder niemanden", () => {
  assert.equal(canManageMember("owner", "owner"), true);
  assert.equal(canManageMember("admin", "owner"), false);
  assert.equal(canManageMember("admin", "admin"), true);
  assert.equal(canManageMember("admin", "member"), true);
  for (const target of ROLES) {
    assert.equal(canManageMember("member", target), false);
  }
});

test("Owner zu ernennen bleibt Ownern vorbehalten", () => {
  assert.deepEqual(assignableRoles("owner", "member"), ["owner", "admin", "member"]);
  assert.deepEqual(assignableRoles("admin", "member"), ["admin", "member"]);
  assert.deepEqual(assignableRoles("admin", "owner"), []);
  assert.deepEqual(assignableRoles("member", "member"), []);
});

test("am eigenen Eintrag: Anzeigename und Verlassen, aber weder entfernen noch deaktivieren", () => {
  const actions = memberActions({ memberId: "m1", role: "owner" }, { id: "m1", role: "owner", status: "active" });
  assert.deepEqual(actions, {
    roles: ["owner", "admin", "member"],
    setStatus: false,
    remove: false,
    rename: true,
    leave: true,
  });
});

test("ein einfaches Mitglied hat an fremden Einträgen nichts zu tun", () => {
  const actions = memberActions({ memberId: "m1", role: "member" }, { id: "m2", role: "member", status: "active" });
  assert.equal(hasMemberActions(actions), false);
  const own = memberActions({ memberId: "m1", role: "member" }, { id: "m1", role: "member", status: "active" });
  assert.deepEqual(own, { roles: [], setStatus: false, remove: false, rename: true, leave: true });
});

test("ein Admin verwaltet Mitglieder, einen Owner nicht", () => {
  const admin = { memberId: "m1", role: "admin" };
  assert.deepEqual(memberActions(admin, { id: "m2", role: "member", status: "deactivated" }), {
    roles: ["admin", "member"],
    setStatus: true,
    remove: true,
    rename: false,
    leave: false,
  });
  assert.equal(hasMemberActions(memberActions(admin, { id: "m3", role: "owner", status: "active" })), false);
});

test("an einem entfernten Mitglied lässt sich nichts mehr ändern, auch nicht am eigenen Eintrag", () => {
  const owner = { memberId: "m1", role: "owner" };
  assert.equal(hasMemberActions(memberActions(owner, { id: "m2", role: "member", status: "removed" })), false);
  assert.equal(hasMemberActions(memberActions(owner, { id: "m1", role: "owner", status: "removed" })), false);
});

test("herabgestuft ist, wer danach weniger darf als vorher", () => {
  assert.equal(isDemotion("owner", "admin"), true);
  assert.equal(isDemotion("owner", "member"), true);
  assert.equal(isDemotion("admin", "member"), true);
  assert.equal(isDemotion("admin", "owner"), false);
  assert.equal(isDemotion("member", "admin"), false);
  for (const role of ROLES) {
    assert.equal(isDemotion(role, role), false, role);
  }
});

test("eine Nachricht bearbeitet nur, wer sie schrieb", () => {
  for (const role of ROLES) {
    assert.equal(canEditMessage({ memberId: "ich", role }, "ich"), true);
    assert.equal(canEditMessage({ memberId: "ich", role }, "jemand"), false);
  }
});

test("eine Nachricht löscht, wer sie schrieb; fremde löschen Owner und Admins", () => {
  for (const role of ROLES) {
    assert.equal(canDeleteMessage({ memberId: "ich", role }, "ich"), true);
  }
  assert.deepEqual(
    ROLES.map((role) => canDeleteMessage({ memberId: "ich", role }, "jemand")),
    [true, true, false],
  );
});

// Ab hier Zeile für Zeile wie apps/server/internal/authz/authz_test.go; eine Rolle, die v1 nie vergibt, hat keine Rechte.
const ANY_ROLE = [...ROLES, "guest", ""];
const MANAGES = { owner: true, admin: true, member: false, guest: false, "": false };

test("einen Channel legen Owner und Admins immer an, Mitglieder nur, wenn der Space es erlaubt", () => {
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

test("einladen hängt nicht am Recht, Channels anzulegen", () => {
  const settings = { membersMayInvite: false, membersMayCreateChannels: true };
  assert.deepEqual(
    ANY_ROLE.map((role) => canInvite(role, settings)),
    [true, true, false, false, false],
  );
});

test("Channels verwalten Owner und Admins", () => {
  assert.deepEqual(ANY_ROLE.map(canManageChannels), [true, true, false, false, false]);
});

test("einen Channel benennt um, wer ihn angelegt hat, und wer den Space verwaltet", () => {
  for (const role of ANY_ROLE) {
    const actor = { memberId: "ich", role };
    assert.equal(canRenameChannel(actor, "jemand"), MANAGES[role], `${role}: fremder Channel`);
    assert.equal(canRenameChannel(actor, null), MANAGES[role], `${role}: Channel ohne Urheber`);
    assert.equal(canRenameChannel(actor, "ich"), role !== "guest" && role !== "", `${role}: eigener Channel`);
  }
});

test("Thema und Beschreibung ändern die Mitglieder des Channels und wer den Space verwaltet", () => {
  for (const role of ANY_ROLE) {
    assert.equal(canDescribeChannel(role, true), true, role);
    assert.equal(canDescribeChannel(role, false), MANAGES[role], role);
  }
});

test("Mitglieder eines Channels holen andere dazu, Verwaltende auch in öffentliche Channels von außen", () => {
  for (const role of ANY_ROLE) {
    assert.equal(canAddToChannel(role, true, true), true, `${role}: Mitglied, öffentlich`);
    assert.equal(canAddToChannel(role, true, false), true, `${role}: Mitglied, privat`);
    assert.equal(canAddToChannel(role, false, true), MANAGES[role], `${role}: außerhalb, öffentlich`);
    // Den Space zu verwalten öffnet keinen privaten Channel.
    assert.equal(canAddToChannel(role, false, false), false, `${role}: außerhalb, privat`);
  }
});

test("@channel und @here: Verwaltende immer, Mitglieder mit dem Schalter, in Direktnachrichten jede Person", () => {
  const off = { membersMayMentionChannel: false };
  const on = { membersMayMentionChannel: true };
  for (const kind of ["public", "private"]) {
    assert.equal(canMentionChannel("owner", off, kind), true);
    assert.equal(canMentionChannel("admin", off, kind), true);
    assert.equal(canMentionChannel("member", off, kind), false, `${kind}: Mitglied ohne Schalter`);
    assert.equal(canMentionChannel("member", on, kind), true);
  }
  // Der Server fragt das Recht nur in Channels ab; strenger ist der Client nicht.
  for (const kind of ["dm", "group_dm"]) {
    assert.equal(canMentionChannel("member", off, kind), true, kind);
  }
});
