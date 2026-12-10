import assert from "node:assert/strict";
import test from "node:test";
import { pickableEmoji } from "../../src/lib/emoji.ts";
import {
  broadcastSuggestions,
  channelSuggestions,
  commandSuggestions,
  emojiSuggestions,
  insertOf,
  memberSuggestions,
  steppedKey,
  stillMatching,
  suggestionKey,
} from "../../src/lib/suggestions.ts";

const channel = (id, name, kind = "public", archivedAt = null) => ({ id, name, kind, archivedAt });

test("@channel and @here appear as long as the typed text matches them", () => {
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

test("only whoever is active and has a name can be mentioned", () => {
  const members = [
    { id: "1", name: "Ada", status: "active", avatarUrl: "/bild-von-ada" },
    { id: "2", name: "Ben", status: "deactivated", avatarUrl: null },
    { id: "3", name: "", status: "active", avatarUrl: null },
  ];
  assert.deepEqual(memberSuggestions(members), [{ kind: "member", id: "1", name: "Ada", avatarUrl: "/bild-von-ada" }]);
});

test("channels: own before others, matches at the start first, without direct messages and archived ones", () => {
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
  // A direct message has no name and is not a channel, not even with several participants.
  assert.deepEqual(
    channelSuggestions(own, browsed, "", 8).map((entry) => entry.id),
    ["1", "2", "5"],
  );
});

test("commands appear by the start of their name", () => {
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

test("a keyword after the colon offers emoji in the preferred skin tone, under their own name", () => {
  const skins = ["🏻", "🏼", "🏽", "🏾", "🏿"].map((modifier, index) => ({
    emoji: `👍${modifier}`,
    label: `Daumen hoch: ${index + 1}`,
    tone: index + 1,
    version: 1,
  }));
  const entries = pickableEmoji([
    { emoji: "👍", label: "Daumen hoch", tags: ["gut"], group: 1, order: 1, version: 0.6, skins },
    { emoji: "🎉", label: "Konfettibombe", tags: ["gut gelaunt"], group: 6, order: 2, version: 0.6 },
  ]);
  assert.deepEqual(emojiSuggestions(entries, "gut", "medium", 8), [
    { kind: "emoji", emoji: "👍🏽", label: "Daumen hoch" },
    { kind: "emoji", emoji: "🎉", label: "Konfettibombe" },
  ]);
  assert.deepEqual(
    emojiSuggestions(entries, "gut", "none", 8).map((entry) => entry.emoji),
    ["👍", "🎉"],
  );
  assert.deepEqual(
    emojiSuggestions(entries, "gut", "dark", 1).map((entry) => entry.emoji),
    ["👍🏿"],
  );
  // What goes into the field is the emoji in its tone.
  assert.equal(insertOf(emojiSuggestions(entries, "daumen", "light", 8)[0]).text, "👍🏻");
  assert.deepEqual(emojiSuggestions(entries, "", "medium", 8), []);
});

test("what a pick inserts into the field and what it remembers with it", () => {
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

test("every entry of a list has its own key", () => {
  const keys = [
    { kind: "member", id: "1", name: "Ada" },
    { kind: "channel", id: "1", name: "ada", private: false },
    { kind: "broadcast", scope: "channel" },
    { kind: "emoji", emoji: "👍", label: "" },
    { kind: "command", name: "me", usage: "", description: "" },
  ].map(suggestionKey);
  assert.equal(new Set(keys).size, keys.length);
});

test("the arrow keys move through the list and wrap around at the end", () => {
  const keys = ["a", "b", "c"];
  assert.equal(steppedKey(keys, "a", 1), "b");
  assert.equal(steppedKey(keys, "c", 1), "a");
  assert.equal(steppedKey(keys, "a", -1), "c");
  // Without a selection, or with one that no longer exists, it starts at the edge.
  assert.equal(steppedKey(keys, null, 1), "a");
  assert.equal(steppedKey(keys, "x", -1), "c");
  assert.equal(steppedKey([], "a", 1), null);
});

test("of the previous matches, those whose name contains what is typed now remain", () => {
  const members = [
    { id: "1", name: "Anna Schmidt" },
    { id: "2", name: "Ben" },
  ];
  assert.deepEqual(stillMatching(members, ""), members);
  assert.deepEqual(stillMatching(members, "ann"), [members[0]]);
  assert.deepEqual(stillMatching(members, "SCHM"), [members[0]]);
  // Whoever keeps typing right after `@channel` does not get a name inserted that was in the list before.
  assert.deepEqual(stillMatching(members, "channel nochmal"), []);
});
