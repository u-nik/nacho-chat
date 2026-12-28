import assert from "node:assert/strict";
import test from "node:test";
import { pickableEmoji } from "../../src/lib/emoji.ts";
import {
  broadcastSuggestions,
  channelSuggestions,
  choiceSuggestions,
  commandSuggestions,
  emojiSuggestions,
  groupSuggestions,
  insertOf,
  markMatch,
  memberSuggestions,
  mentionSuggestions,
  steppedKey,
  stillMatching,
  suggestionKey,
  withSpaceEmoji,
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

test("the list marks where the typed text occurs in a name, case-insensitively, once", () => {
  assert.deepEqual(markMatch("Anna Berger", "an"), { before: "", match: "An", after: "na Berger" });
  assert.deepEqual(markMatch("android-team", "Dro"), { before: "an", match: "dro", after: "id-team" });
  // Characters that mean something in a pattern stand for themselves.
  assert.deepEqual(markMatch("c++ (beta)", "+ ("), { before: "c+", match: "+ (", after: "beta)" });
  assert.deepEqual(markMatch("Anna", ""), { before: "Anna", match: "", after: "" });
  assert.deepEqual(markMatch("Anna", "x"), { before: "Anna", match: "", after: "" });
});

test("only whoever is active and has a name can be mentioned", () => {
  const customStatus = { emoji: "🌴", text: "On vacation", expiresAt: null };
  const members = [
    { id: "1", name: "Ada", status: "active", avatarUrl: "/bild-von-ada", role: "member", customStatus },
    { id: "2", name: "Ben", status: "deactivated", avatarUrl: null, role: "member" },
    { id: "3", name: "", status: "active", avatarUrl: null, role: "member" },
  ];
  assert.deepEqual(memberSuggestions(members), [
    {
      kind: "member",
      id: "1",
      name: "Ada",
      avatarUrl: "/bild-von-ada",
      bot: false,
      guest: false,
      externalSpace: null,
      customStatus,
    },
  ]);
});

test("somebody of another space can be mentioned and carries the name of their space", () => {
  const members = [
    { id: "1", kind: "person", name: "Ada", status: "active", avatarUrl: null, role: "member" },
    {
      id: "2",
      kind: "external",
      name: "Eve",
      status: "active",
      avatarUrl: null,
      role: "member",
      externalSpace: "Acme",
    },
    { id: "3", kind: "external", name: "Fay", status: "active", avatarUrl: null, role: "member" },
  ];
  assert.deepEqual(
    memberSuggestions(members).map((suggestion) => [suggestion.name, suggestion.externalSpace]),
    [
      ["Ada", null],
      ["Eve", "Acme"],
      // A server that leaves out the name of the space still marks the member as one of another space.
      ["Fay", ""],
    ],
  );
});

test("a bot can be mentioned like anybody, and the list marks it", () => {
  const members = [
    { id: "1", kind: "person", name: "Ada", status: "active", avatarUrl: null },
    { id: "2", kind: "bot", name: "Deploy", status: "active", avatarUrl: null },
  ];
  assert.deepEqual(
    memberSuggestions(members).map((suggestion) => [suggestion.name, suggestion.bot]),
    [
      ["Ada", false],
      ["Deploy", true],
    ],
  );
});

test("a guest can be mentioned like anybody and is marked as a guest", () => {
  const members = [
    { id: "1", name: "Ada", status: "active", avatarUrl: null, role: "owner" },
    { id: "2", name: "Gil", status: "active", avatarUrl: null, role: "guest" },
  ];
  assert.deepEqual(
    memberSuggestions(members).map((suggestion) => suggestion.guest),
    [false, true],
  );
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
    { name: "topic", usage: "/topic Text", description: "Thema setzen", source: "builtin" },
    { name: "me", usage: "/me Text", description: "Handlung", source: "builtin" },
  ];
  assert.deepEqual(
    commandSuggestions(commands, "T").map((entry) => entry.name),
    ["topic"],
  );
  assert.equal(commandSuggestions(commands, "").length, 2);
  assert.deepEqual(commandSuggestions(commands, "x"), []);
});

test("a command of the Space names the bot that answers, a built-in one none", () => {
  const bot = { id: "b1", kind: "bot", name: "Deployer", avatarUrl: null, status: "active" };
  const commands = [
    { name: "topic", usage: "/topic Text", description: "Thema setzen", source: "builtin" },
    { name: "deploy", usage: "/deploy [service]", description: "", source: "custom", bot },
  ];
  assert.deepEqual(
    commandSuggestions(commands, "").map((entry) => [entry.name, entry.bot]),
    [
      ["topic", null],
      ["deploy", "Deployer"],
    ],
  );
});

test("a command offers its arguments as far as they start with what was typed", () => {
  const choices = [
    { value: "30m", label: "30 minutes" },
    { value: "2h", label: "2 hours" },
    { value: "tomorrow", label: "until 9:00 AM" },
  ];
  const commands = [
    { name: "pause", choices },
    { name: "topic", usage: "/topic text", description: "" },
  ];
  const values = (name, query) => choiceSuggestions(commands, name, query).map((entry) => entry.value);
  assert.deepEqual(values("pause", ""), ["30m", "2h", "tomorrow"]);
  assert.deepEqual(values("pause", "TOM"), ["tomorrow"]);
  // A time of one's own does not turn into the choice whose label names it.
  assert.deepEqual(values("pause", "9:00"), []);
  assert.deepEqual(values("pause", "x"), []);
  for (const name of ["topic", "nothing", undefined]) {
    assert.deepEqual(values(name, ""), []);
  }
  const [entry] = choiceSuggestions(commands, "pause", "2h");
  assert.deepEqual(insertOf(entry), { text: "2h", pick: null });
  assert.equal(suggestionKey(entry), "choice:2h");
  // The list goes on behind the name of a command that offers something.
  assert.deepEqual(
    commandSuggestions(commands, "").map((command) => command.choices),
    [true, false],
  );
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

test("groups: handle or name contains what was typed, a handle that starts with it first, only those one may mention", () => {
  const groups = [
    { id: "g1", handle: "team-design", name: "Gestaltung", memberCount: 3 },
    { id: "g2", handle: "design", name: "Design", memberCount: 2 },
    { id: "g3", handle: "alle", name: "Alle Designer", memberCount: 80 },
    { id: "g4", handle: "backend", name: "Server", memberCount: 4 },
  ];
  const small = (group) => group.memberCount <= 50;
  assert.deepEqual(
    groupSuggestions(groups, "DES", small).map((entry) => entry.id),
    ["g2", "g1"],
  );
  assert.deepEqual(
    groupSuggestions(groups, "des", () => true).map((entry) => entry.id),
    ["g2", "g3", "g1"],
  );
  assert.deepEqual(groupSuggestions(groups, "gestalt", small), [
    { kind: "group", id: "g1", handle: "team-design", name: "Gestaltung", memberCount: 3 },
  ]);
  const [design] = groupSuggestions(groups, "design", small);
  assert.equal(suggestionKey(design), "group:g2");
  assert.deepEqual(insertOf(design), { text: "@design", pick: { kind: "group", id: "g2", name: "design" } });
});

test("the @ list keeps a few places for groups however many members match", () => {
  const members = ["1", "2", "3", "4", "5", "6", "7", "8"].map((id) => ({
    kind: "member",
    id,
    name: id,
    avatarUrl: null,
  }));
  const groups = ["g1", "g2", "g3", "g4"].map((id) => ({ kind: "group", id, handle: id, name: id, memberCount: 1 }));
  const broadcast = [{ kind: "broadcast", scope: "channel" }];
  const keys = (list) => list.map(suggestionKey);
  assert.deepEqual(keys(mentionSuggestions(members, groups, broadcast, 8, 3)), [
    "member:1",
    "member:2",
    "member:3",
    "member:4",
    "member:5",
    "group:g1",
    "group:g2",
    "group:g3",
  ]);
  assert.deepEqual(keys(mentionSuggestions(members.slice(0, 2), groups.slice(0, 1), broadcast, 8, 3)), [
    "member:1",
    "member:2",
    "group:g1",
    "broadcast:channel",
  ]);
  assert.deepEqual(keys(mentionSuggestions(members, [], broadcast, 8, 3)).length, 8);
});

test("after `:` the emoji of the space come first, with up to their share of the places, and go in as :name:", () => {
  const space = [
    { id: "e1", name: "party_parrot", imageUrl: "/e1", animationUrl: "/e1/animation" },
    { id: "e2", name: "partyline", imageUrl: "/e2" },
    { id: "e3", name: "a_party", imageUrl: "/e3" },
    { id: "e4", name: "taco", imageUrl: "/e4" },
  ];
  const unicode = [
    { kind: "emoji", emoji: "🎉", label: "party popper" },
    { kind: "emoji", emoji: "🥳", label: "partying face" },
  ];
  const found = withSpaceEmoji(space, unicode, "party", 4, 2);
  assert.deepEqual(
    found.map((entry) => suggestionKey(entry)),
    ["customEmoji:e1", "customEmoji:e2", "emoji:🎉", "emoji:🥳"],
  );
  // The list shows an animated emoji moving; a server before those names no animation.
  assert.deepEqual(
    found.slice(0, 2).map((entry) => entry.animationUrl),
    ["/e1/animation", null],
  );
  assert.deepEqual(insertOf(found[0]), { text: ":party_parrot:", pick: null });
  assert.deepEqual(
    withSpaceEmoji(space, unicode, "taco", 8, 4).map((entry) => suggestionKey(entry)),
    ["customEmoji:e4", "emoji:🎉", "emoji:🥳"],
  );
});
