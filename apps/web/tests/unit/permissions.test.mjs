import assert from "node:assert/strict";
import test from "node:test";
import {
  assignableRoles,
  canDeleteMessage,
  canDeleteSpace,
  canEditMessage,
  canEditSpaceSettings,
  canInvite,
  canManageMember,
  hasMemberActions,
  isDemotion,
  memberActions,
} from "../../src/lib/permissions.ts";

const ROLES = ["owner", "admin", "member"];

test("Einstellungen ändern Owner und Admins, löschen nur Owner", () => {
  assert.deepEqual(ROLES.map(canEditSpaceSettings), [true, true, false]);
  assert.deepEqual(ROLES.map(canDeleteSpace), [true, false, false]);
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
