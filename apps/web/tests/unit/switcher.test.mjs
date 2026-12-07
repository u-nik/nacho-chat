import assert from "node:assert/strict";
import test from "node:test";
import { switcherGroups, switcherKey } from "../../src/lib/switcher.ts";

const ADA = { id: "m-ada", name: "Ada", status: "active" };
const BEN = { id: "m-ben", name: "Ben", status: "active" };
const BEA = { id: "m-bea", name: "Bea", status: "active", avatarUrl: "/bild-von-bea" };
const CY = { id: "m-cy", name: "Cy", status: "deactivated" };

function conversation(id, kind, name, unreadCount = 0, participants = []) {
  return { id, kind, name, participants, archivedAt: null, membership: { unreadCount } };
}

const SOURCES = {
  conversations: [
    conversation("c-allgemein", "public", "allgemein"),
    conversation("c-bau", "private", "bau", 3),
    conversation("c-neubau", "public", "neubau"),
    conversation("d-ben", "dm", "", 0, [ADA, BEN]),
  ],
  nameOf: (entry) => (entry.kind === "dm" ? "Ben" : entry.name),
  channels: [
    conversation("c-bau", "private", "bau"),
    conversation("c-baustelle", "public", "baustelle"),
    { ...conversation("c-alt", "public", "bauarchiv"), archivedAt: "2026-01-01T00:00:00Z" },
  ],
  members: [ADA, BEN, BEA, CY, { id: "m-weg", name: "", status: "removed" }],
  spaces: [
    { id: "s1", slug: "eins", name: "Eins", icon: "1", deletion: null },
    { id: "s2", slug: "bauhof", name: "Bauhof", icon: "B", iconUrl: "/bild-vom-bauhof", deletion: null },
    { id: "s3", slug: "weg", name: "Bald weg", icon: "W", deletion: { deletedAt: "2026-01-01T00:00:00Z" } },
  ],
  activeSpaceId: "s1",
  ownMemberId: ADA.id,
};

const names = (items) => items.map((item) => item.name);

test("ohne Eingabe: die eigenen Konversationen, Ungelesenes zuerst, und die anderen Spaces", () => {
  const groups = switcherGroups(SOURCES, "", "de", 6);
  assert.deepEqual(names(groups.conversations), ["bau", "allgemein", "Ben", "neubau"]);
  assert.deepEqual(groups.people, []);
  assert.deepEqual(groups.channels, []);
  // Der gezeigte Space und einer, der gelöscht wird, sind kein Ziel.
  assert.deepEqual(names(groups.spaces), ["Bauhof"]);
});

test("eine stumme Konversation rückt nur mit einer Erwähnung nach vorn", () => {
  const muted = (id, name, mentionCount) => ({
    ...conversation(id, "public", name, 7),
    membership: { unreadCount: 7, mentionCount, notificationLevel: "muted" },
  });
  const sources = {
    ...SOURCES,
    conversations: [...SOURCES.conversations, muted("c-laerm", "lärm", 0), muted("c-ruf", "ruf", 2)],
  };
  const groups = switcherGroups(sources, "", "de", 6);
  assert.deepEqual(names(groups.conversations), ["bau", "ruf", "allgemein", "Ben", "lärm", "neubau"]);
  const unread = Object.fromEntries(groups.conversations.map((item) => [item.name, item.unread]));
  assert.equal(unread.lärm, 0);
  assert.equal(unread.ruf, 2);
  // Die Zahl einer stummen Konversation nennt Erwähnungen, nicht Ungelesenes: Der Schnellwechsler zeigt sie so.
  const mentionsOnly = Object.fromEntries(groups.conversations.map((item) => [item.name, item.mentionsOnly]));
  assert.equal(mentionsOnly.ruf, true);
  assert.equal(mentionsOnly.lärm, true);
  assert.equal(mentionsOnly.bau, false);
});

test("mit Eingabe: was damit beginnt, steht vor dem, was es nur enthält", () => {
  const groups = switcherGroups(SOURCES, " BAU ", "de", 6);
  assert.deepEqual(names(groups.conversations), ["bau", "neubau"]);
  // Eigene und archivierte Channels stehen nicht noch einmal bei den öffentlichen.
  assert.deepEqual(names(groups.channels), ["baustelle"]);
  assert.deepEqual(names(groups.spaces), ["Bauhof"]);
  assert.equal(groups.spaces[0].iconUrl, "/bild-vom-bauhof");
});

test("Personen: aktive mit Namen, nicht man selbst und nicht, wer schon eine Direktnachricht hat", () => {
  const groups = switcherGroups(SOURCES, "b", "de", 6);
  assert.deepEqual(names(groups.conversations), ["bau", "Ben", "neubau"]);
  // Das Ziel trägt die Adresse des Bildes mit, damit die Liste es zeigt.
  assert.deepEqual(groups.people, [{ kind: "member", id: "m-bea", name: "Bea", avatarUrl: "/bild-von-bea" }]);
  assert.deepEqual(switcherGroups(SOURCES, "cy", "de", 6).people, []);
  assert.deepEqual(switcherGroups(SOURCES, "ada", "de", 6).people, []);
});

test("jede Gruppe zeigt höchstens so viele Ziele wie vorgegeben", () => {
  assert.deepEqual(names(switcherGroups(SOURCES, "", "de", 2).conversations), ["bau", "allgemein"]);
});

test("ein Ziel ist an Art und Kennung wiederzuerkennen", () => {
  assert.equal(switcherKey({ kind: "member", id: "m-bea", name: "Bea" }), "member:m-bea");
  assert.equal(switcherKey({ kind: "space", id: "s2", slug: "bauhof", name: "Bauhof", icon: "B" }), "space:s2");
});
