import assert from "node:assert/strict";
import test from "node:test";
import {
  broadcastSuggestions,
  channelSuggestions,
  commandSuggestions,
  insertOf,
  memberSuggestions,
  steppedKey,
  stillMatching,
  suggestionKey,
} from "../../src/lib/suggestions.ts";

const channel = (id, name, kind = "public", archivedAt = null) => ({ id, name, kind, archivedAt });

test("@channel und @here erscheinen, solange das Getippte zu ihnen passt", () => {
  assert.deepEqual(
    broadcastSuggestions("").map((entry) => entry.scope),
    ["channel", "here"],
  );
  assert.deepEqual(
    broadcastSuggestions("CH").map((entry) => entry.scope),
    ["channel"],
  );
  assert.deepEqual(broadcastSuggestions("anna"), []);
});

test("erwähnen lässt sich nur, wer aktiv ist und einen Namen hat", () => {
  const members = [
    { id: "1", name: "Ada", status: "active", avatarUrl: "/bild-von-ada" },
    { id: "2", name: "Ben", status: "deactivated", avatarUrl: null },
    { id: "3", name: "", status: "active", avatarUrl: null },
  ];
  assert.deepEqual(memberSuggestions(members), [{ kind: "member", id: "1", name: "Ada", avatarUrl: "/bild-von-ada" }]);
});

test("Channels: eigene vor fremden, Treffer am Anfang zuerst, ohne Direktnachrichten und Archiviertes", () => {
  const own = [
    channel("1", "allgemein"),
    channel("2", "team-general", "private"),
    channel("3", "", "dm"),
    channel("6", "", "group_dm"),
    channel("4", "general-alt", "public", "2030-01-01T00:00:00Z"),
  ];
  const browsed = [channel("5", "general"), channel("1", "allgemein")];
  assert.deepEqual(channelSuggestions(own, browsed, "gen", 8), [
    { kind: "channel", id: "5", name: "general", private: false },
    { kind: "channel", id: "2", name: "team-general", private: true },
  ]);
  assert.equal(channelSuggestions(own, browsed, "", 1).length, 1);
  // Eine Direktnachricht hat keinen Namen und ist kein Channel, auch nicht zu mehreren.
  assert.deepEqual(
    channelSuggestions(own, browsed, "", 8).map((entry) => entry.id),
    ["1", "2", "5"],
  );
});

test("Commands erscheinen nach dem Anfang ihres Namens", () => {
  const commands = [
    { name: "topic", usage: "/topic Text", description: "Thema setzen" },
    { name: "me", usage: "/me Text", description: "Handlung" },
  ];
  assert.deepEqual(
    commandSuggestions(commands, "T").map((entry) => entry.name),
    ["topic"],
  );
  assert.equal(commandSuggestions(commands, "").length, 2);
  assert.deepEqual(commandSuggestions(commands, "x"), []);
});

test("was eine Auswahl ins Feld setzt und was sie sich dazu merkt", () => {
  assert.deepEqual(insertOf({ kind: "member", id: "1", name: "Ada Lovelace" }), {
    text: "@Ada Lovelace",
    pick: { kind: "member", id: "1", name: "Ada Lovelace" },
  });
  assert.deepEqual(insertOf({ kind: "channel", id: "9", name: "general", private: false }), {
    text: "#general",
    pick: { kind: "channel", id: "9", name: "general" },
  });
  assert.deepEqual(insertOf({ kind: "broadcast", scope: "here" }), { text: "@here", pick: null });
  assert.deepEqual(insertOf({ kind: "emoji", emoji: "👍", label: "Daumen hoch" }), { text: "👍", pick: null });
  assert.deepEqual(insertOf({ kind: "command", name: "me", usage: "/me Text", description: "" }), {
    text: "/me",
    pick: null,
  });
});

test("jeder Eintrag einer Liste hat einen eigenen Schlüssel", () => {
  const keys = [
    { kind: "member", id: "1", name: "Ada" },
    { kind: "channel", id: "1", name: "ada", private: false },
    { kind: "broadcast", scope: "channel" },
    { kind: "emoji", emoji: "👍", label: "" },
    { kind: "command", name: "me", usage: "", description: "" },
  ].map(suggestionKey);
  assert.equal(new Set(keys).size, keys.length);
});

test("die Pfeiltasten gehen durch die Liste und am Ende wieder von vorn", () => {
  const keys = ["a", "b", "c"];
  assert.equal(steppedKey(keys, "a", 1), "b");
  assert.equal(steppedKey(keys, "c", 1), "a");
  assert.equal(steppedKey(keys, "a", -1), "c");
  // Ohne Auswahl, oder mit einer, die es nicht mehr gibt, beginnt es am Rand.
  assert.equal(steppedKey(keys, null, 1), "a");
  assert.equal(steppedKey(keys, "x", -1), "c");
  assert.equal(steppedKey([], "a", 1), null);
});

test("von den Treffern von eben bleibt, wessen Name das jetzt Getippte enthält", () => {
  const members = [
    { id: "1", name: "Anna Schmidt" },
    { id: "2", name: "Ben" },
  ];
  assert.deepEqual(stillMatching(members, ""), members);
  assert.deepEqual(stillMatching(members, "ann"), [members[0]]);
  assert.deepEqual(stillMatching(members, "SCHM"), [members[0]]);
  // Wer nach `@channel` gleich weiterschreibt, bekommt keinen Namen eingesetzt, der vorher in der Liste stand.
  assert.deepEqual(stillMatching(members, "channel nochmal"), []);
});
