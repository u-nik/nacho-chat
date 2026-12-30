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
    {
      id: "s4",
      slug: "gesperrt",
      name: "Bahn gesperrt",
      icon: "G",
      deletion: null,
      suspension: { suspendedAt: "2026-01-01T00:00:00Z" },
    },
  ],
  activeSpaceId: "s1",
  ownMemberId: ADA.id,
};

const names = (items) => items.map((item) => item.name);

test("without input: the own conversations, unread first, and the other Spaces", () => {
  const groups = switcherGroups(SOURCES, "", "de", 6);
  assert.deepEqual(names(groups.conversations), ["bau", "allgemein", "Ben", "neubau"]);
  assert.deepEqual(groups.people, []);
  assert.deepEqual(groups.channels, []);
  // The shown Space and one being deleted are not targets.
  assert.deepEqual(names(groups.spaces), ["Bauhof"]);
});

test("a muted conversation moves forward only with a mention", () => {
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
  // The count of a muted conversation names mentions, not unread messages: the quick switcher shows it that way.
  const mentionsOnly = Object.fromEntries(groups.conversations.map((item) => [item.name, item.mentionsOnly]));
  assert.equal(mentionsOnly.ruf, true);
  assert.equal(mentionsOnly.lärm, true);
  assert.equal(mentionsOnly.bau, false);
});

test("with input: what starts with it comes before what only contains it", () => {
  const groups = switcherGroups(SOURCES, " BAU ", "de", 6);
  assert.deepEqual(names(groups.conversations), ["bau", "neubau"]);
  // Own and archived channels are not listed again among the public ones.
  assert.deepEqual(names(groups.channels), ["baustelle"]);
  assert.deepEqual(names(groups.spaces), ["Bauhof"]);
  assert.equal(groups.spaces[0].iconUrl, "/bild-vom-bauhof");
});

test("people: active ones with a name, not oneself and not whoever already has a direct message", () => {
  const groups = switcherGroups(SOURCES, "b", "de", 6);
  assert.deepEqual(names(groups.conversations), ["bau", "Ben", "neubau"]);
  // The target carries the image URL so that the list shows it.
  assert.deepEqual(groups.people, [
    { kind: "member", id: "m-bea", name: "Bea", avatarUrl: "/bild-von-bea", bot: false, externalSpace: null },
  ]);
  assert.deepEqual(switcherGroups(SOURCES, "cy", "de", 6).people, []);
  assert.deepEqual(switcherGroups(SOURCES, "ada", "de", 6).people, []);
});

test("every group shows at most as many targets as given", () => {
  assert.deepEqual(names(switcherGroups(SOURCES, "", "de", 2).conversations), ["bau", "allgemein"]);
});

test("a target can be recognized by kind and ID", () => {
  assert.equal(switcherKey({ kind: "member", id: "m-bea", name: "Bea" }), "member:m-bea");
  assert.equal(switcherKey({ kind: "space", id: "s2", slug: "bauhof", name: "Bauhof", icon: "B" }), "space:s2");
});

test("a bot and a direct message with one carry the mark of a bot", () => {
  const deploy = { id: "m-deploy", kind: "bot", name: "Deploy", status: "active", avatarUrl: null };
  const sources = {
    ...SOURCES,
    conversations: [...SOURCES.conversations, conversation("d-deploy", "dm", "", 0, [ADA, deploy])],
    nameOf: (entry) => (entry.id === "d-deploy" ? "Deploy" : SOURCES.nameOf(entry)),
    members: [...SOURCES.members, { ...deploy, id: "m-deploy-2", name: "Deployer" }],
  };
  const groups = switcherGroups(sources, "depl", "de", 6);
  assert.deepEqual(
    groups.conversations.map((item) => [item.name, item.bot]),
    [["Deploy", true]],
  );
  assert.deepEqual(
    groups.people.map((item) => [item.name, item.bot]),
    [["Deployer", true]],
  );
  assert.equal(switcherGroups(sources, "ben", "de", 6).conversations[0].bot, false);
});

test("somebody of another space is offered with the name of their space", () => {
  const eve = { id: "m-eve", kind: "external", name: "Eve", status: "active", avatarUrl: null, externalSpace: "Acme" };
  const groups = switcherGroups({ ...SOURCES, members: [...SOURCES.members, eve] }, "eve", "de", 6);
  assert.deepEqual(
    groups.people.map((item) => [item.name, item.externalSpace]),
    [["Eve", "Acme"]],
  );
});
