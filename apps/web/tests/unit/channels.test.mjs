import assert from "node:assert/strict";
import test from "node:test";
import { LIMITS } from "../../src/constants/limits.ts";
import {
  canNamePosters,
  canRemoveFromChannel,
  carriedDraft,
  channelAdding,
  channelCreate,
  channelDraft,
  channelLocks,
  channelLockText,
  channelMenu,
  channelNameProblem,
  channelRights,
  channelSearch,
  channelUpdate,
  descriptionProblem,
  isEditable,
  leaveWarning,
  normalizeChannelName,
  storedPosting,
  topicProblem,
  withChannelField,
} from "../../src/lib/channels.ts";
import { changedFields } from "../../src/lib/record-form.ts";
import { trimSpace } from "../../src/lib/text.ts";
import { messages as de } from "../../src/messages/generated/de.ts";
import { messages as en } from "../../src/messages/generated/en.ts";
import { allowed, standing } from "./support/standing.mjs";

// The same cases as the server's `TestChannelNames` (apps/server/internal/chat/chat_test.go): the value as it
// arrives, and the code the server rejects it with.
const NAME_CASES = [
  ["general", null],
  ["team-42", null],
  ["a", null],
  ["7", null],
  ["-a-", null],
  ["größe-éñ-привет", null],
  ["日本語-한국어-عربي", null],
  ["٣-३", null],
  ["  general\t", null],
  ["ä".repeat(80), null],
  ["a".repeat(81), "too_long"],
  ["", "required"],
  [" \n ", "required"],
  ["---", "invalid"],
  ["General", "invalid"],
  ["Привет", "invalid"],
  ["ǅ", "invalid"],
  ["two words", "invalid"],
  ["a_b", "invalid"],
  ["a.b", "invalid"],
  ["#general", "invalid"],
  ["a/b", "invalid"],
  ["party-🎉", "invalid"],
  ["a\nb", "invalid"],
  ["a\x00b", "invalid"],
  // Broken encoding: in the browser, half a surrogate pair.
  ["a\ud800", "invalid"],
  ["a​b", "invalid"],
  ["a‍b", "invalid"],
  ["ä", "invalid"],
  ["a–b", "invalid"],
  ["ⓐ", "invalid"],
  ["ⅳ", "invalid"],
  ["½", "invalid"],
  ["a", "invalid"],
];

test("a channel name is checked as on the server, rule by rule", () => {
  for (const [value, code] of NAME_CASES) {
    assert.equal(channelNameProblem(trimSpace(value)), code, JSON.stringify(value));
  }
});

test("the length of a name counts characters, and too long takes precedence over invalid", () => {
  const letter = "𠀀";
  assert.equal(letter.length, 2);
  assert.equal(channelNameProblem(letter.repeat(LIMITS.channelNameLength)), null);
  assert.equal(channelNameProblem(letter.repeat(LIMITS.channelNameLength + 1)), "too_long");
  assert.equal(channelNameProblem("A".repeat(LIMITS.channelNameLength + 1)), "too_long");
});

test("a character this browser does not know yet is decided by the server", () => {
  // The server rejects U+0378 today; the client is never stricter than a server with a newer Unicode.
  assert.equal(channelNameProblem("a͸"), null);
});

test("the typing aid lowercases and turns whitespace into hyphens, nothing else", () => {
  assert.equal(normalizeChannelName("General"), "general");
  assert.equal(normalizeChannelName("Zwei Worte"), "zwei-worte");
  assert.equal(normalizeChannelName("Team "), "team-");
  assert.equal(normalizeChannelName("a \t b"), "a-b");
  assert.equal(normalizeChannelName("  rand"), "rand");
  assert.equal(normalizeChannelName("ПРИВЕТ Größe"), "привет-größe");
  assert.equal(normalizeChannelName("a_b.c#d"), "a_b.c#d");
  assert.equal(normalizeChannelName("日本語"), "日本語");
  assert.equal(normalizeChannelName(""), "");
});

test("what the typing aid makes of letters, digits and whitespace passes the check", () => {
  for (const typed of ["General", "Team 42", "Ärzte Ohne Grenzen", "ΟΔΟΣ", "R2 D2"]) {
    const name = normalizeChannelName(typed);
    assert.equal(channelNameProblem(trimSpace(name)), null, `${typed} → ${name}`);
  }
});

test("the typing aid changes nothing in a name the server accepts", () => {
  for (const [value, code] of NAME_CASES) {
    if (code === null) {
      assert.equal(normalizeChannelName(trimSpace(value)), trimSpace(value), JSON.stringify(value));
    }
  }
});

test("the topic is at most as long as in the contract, counted in characters", () => {
  assert.equal(topicProblem(""), null);
  assert.equal(topicProblem("🎉".repeat(LIMITS.channelTopicLength)), null);
  assert.equal(topicProblem("a".repeat(LIMITS.channelTopicLength + 1)), "too_long");
});

test("the description is at most as long as in the contract, without the whitespace the server removes", () => {
  const longest = "a".repeat(LIMITS.channelDescriptionLength);
  assert.equal(descriptionProblem(longest), null);
  assert.equal(descriptionProblem(`\n \n${longest}  \n\n`), null);
  assert.equal(descriptionProblem(`${longest}b`), "too_long");
  assert.equal(descriptionProblem(`${"a".repeat(LIMITS.channelDescriptionLength - 1)}\r\n`), null);
  assert.equal(descriptionProblem(`a${"\n".repeat(LIMITS.channelDescriptionLength - 1)}b`), "too_long");
  assert.equal(descriptionProblem("🎉".repeat(LIMITS.channelDescriptionLength)), null);
});

test("creating a channel sends topic and description only if they contain something", () => {
  assert.deepEqual(channelCreate({ name: " team ", private: false, topic: "  ", description: "\n \n" }), {
    name: "team",
    private: false,
  });
  assert.deepEqual(
    channelCreate({ name: "team", private: true, topic: " Worum es geht ", description: "Eins\r\nZwei \n" }),
    {
      name: "team",
      private: true,
      topic: "Worum es geht",
      description: "Eins\nZwei",
    },
  );
});

const CHANNEL = {
  id: "c1",
  etag: '"1"',
  kind: "public",
  name: "team",
  topic: "Thema",
  description: "Beschreibung",
  isDefault: false,
  isMain: false,
  archivedAt: null,
  createdBy: "m1",
  memberCount: 2,
  guestCount: 0,
  participants: [],
  lastSeq: 0,
  membership: { joinedAt: "2026-01-01T00:00:00Z", lastReadSeq: 0, unreadCount: 0 },
  createdAt: "2026-01-01T00:00:00Z",
};

const changes = (channel, edit) => changedFields(channelDraft(channel), { ...channelDraft(channel), ...edit });

test("the draft carries the channel's details and properties side by side", () => {
  assert.deepEqual(channelDraft(CHANNEL), {
    name: "team",
    topic: "Thema",
    description: "Beschreibung",
    private: false,
    default: false,
    main: false,
    archived: false,
    postingRestricted: false,
    repliesRestricted: false,
    addExistingMembers: false,
  });
  const special = channelDraft({ ...CHANNEL, kind: "private", archivedAt: "2026-01-02T00:00:00Z" });
  assert.equal(special.private, true);
  assert.equal(special.archived, true);
  const main = channelDraft({ ...CHANNEL, isDefault: true, isMain: true });
  assert.equal(main.default, true);
  assert.equal(main.main, true);
});

test("only what changed is sent, in the server's form", () => {
  assert.deepEqual(channelUpdate(changes(CHANNEL, {})), {});
  assert.deepEqual(channelUpdate(changes(CHANNEL, { name: " neu " })), { name: "neu" });
  assert.deepEqual(channelUpdate(changes(CHANNEL, { topic: "  " })), { topic: "" });
  assert.deepEqual(channelUpdate(changes(CHANNEL, { description: "\nEins\r\nZwei \n" })), {
    description: "Eins\nZwei",
  });
  assert.deepEqual(channelUpdate(changes(CHANNEL, { name: "neu", topic: "Neues Thema", description: "" })), {
    name: "neu",
    topic: "Neues Thema",
    description: "",
  });
});

test("private and main channel only work in one direction", () => {
  assert.deepEqual(channelUpdate(changes(CHANNEL, { private: true })), { private: true });
  assert.deepEqual(channelUpdate(changes({ ...CHANNEL, kind: "private" }, { private: false })), {});
  assert.deepEqual(channelUpdate(changes({ ...CHANNEL, isDefault: true, isMain: true }, { main: false })), {});
});

test("the main channel is a default channel by itself: `default` is then never sent along", () => {
  assert.deepEqual(channelUpdate(changes(CHANNEL, { main: true })), { main: true });
  assert.deepEqual(channelUpdate(changes(CHANNEL, { main: true, default: true })), { main: true });
  // Whoever first deselects "default" and then selects "main" would otherwise send `default: false` with
  // `main: true`; the server rejects that.
  assert.deepEqual(channelUpdate(changes({ ...CHANNEL, isDefault: true }, { default: false, main: true })), {
    main: true,
  });
});

test("`addExistingMembers` goes to the server only alongside `default: true`", () => {
  assert.deepEqual(channelUpdate(changes(CHANNEL, { default: true })), { default: true });
  assert.deepEqual(channelUpdate(changes(CHANNEL, { default: true, addExistingMembers: true })), {
    default: true,
    addExistingMembers: true,
  });
  assert.deepEqual(channelUpdate(changes({ ...CHANNEL, isDefault: true }, { default: false })), { default: false });
  assert.deepEqual(channelUpdate({ default: false, addExistingMembers: true }), { default: false });
  assert.deepEqual(channelUpdate({ main: true, addExistingMembers: true }), { main: true });
});

test("the add-everyone request goes out even if the channel has become a default channel meanwhile", () => {
  // After a conflict `default` is no longer an own change; without `default: true` the server would not accept the
  // request, and it would be lost silently.
  const standard = { ...CHANNEL, isDefault: true };
  assert.deepEqual(channelUpdate(changes(standard, { addExistingMembers: true })), {
    default: true,
    addExistingMembers: true,
  });
  assert.deepEqual(channelUpdate(changes(standard, { addExistingMembers: true, topic: "Neu" })), {
    topic: "Neu",
    default: true,
    addExistingMembers: true,
  });
});

test("archiving and restoring work together with other changes", () => {
  assert.deepEqual(channelUpdate(changes({ ...CHANNEL, isDefault: true }, { default: false, archived: true })), {
    archived: true,
    default: false,
  });
  const archived = { ...CHANNEL, archivedAt: "2026-01-02T00:00:00Z" };
  assert.deepEqual(channelUpdate(changes(archived, { archived: false, topic: "Wieder da", default: true })), {
    topic: "Wieder da",
    archived: false,
    default: true,
  });
  assert.deepEqual(channelUpdate(changes(archived, { archived: false, main: true })), { archived: false, main: true });
  assert.deepEqual(channelUpdate(changes({ ...CHANNEL, isDefault: true }, { default: false, private: true })), {
    private: true,
    default: false,
  });
});

test("deselecting the default channel also withdraws adding everyone", () => {
  const base = channelDraft(CHANNEL);
  let draft = withChannelField(base, "default", true);
  draft = withChannelField(draft, "addExistingMembers", true);
  assert.equal(draft.addExistingMembers, true);
  assert.deepEqual(withChannelField(draft, "default", false), base);
  // The main channel takes in everyone anyway.
  assert.equal(withChannelField(draft, "main", true).addExistingMembers, false);
  assert.equal(withChannelField(base, "addExistingMembers", true).addExistingMembers, false);
  assert.equal(withChannelField(base, "name", "neu").name, "neu");
});

const ALL = {
  rename: true,
  describe: true,
  manage: true,
  add: true,
  addGuests: true,
  share: true,
  member: true,
  guests: false,
  shared: false,
};
const locks = (rights, channel, edit = {}) =>
  channelLocks(rights, channelDraft(channel), { ...channelDraft(channel), ...edit });

test("whoever may do everything can use every field on an ordinary channel", () => {
  assert.deepEqual(locks(ALL, CHANNEL), {
    name: null,
    topic: null,
    description: null,
    private: null,
    default: null,
    main: null,
    archived: null,
    postingRestricted: null,
    // Only once the channel is restricted is there something to say about replies.
    repliesRestricted: "open",
  });
});

test("without the right a field is locked, whatever state the channel is in", () => {
  const none = {
    rename: false,
    describe: false,
    manage: false,
    add: false,
    addGuests: false,
    share: false,
    member: false,
    guests: false,
    shared: false,
  };
  const all = locks(none, CHANNEL);
  assert.deepEqual(new Set(Object.values(all)), new Set(["right"]));
  assert.equal(isEditable(all), false);
  // A member of the channel who did not create it: only topic and description.
  const member = locks({ ...none, describe: true, member: true }, CHANNEL);
  assert.deepEqual(member, {
    name: "right",
    topic: null,
    description: null,
    private: "right",
    default: "right",
    main: "right",
    archived: "right",
    postingRestricted: "right",
    repliesRestricted: "right",
  });
  assert.equal(isEditable(member), true);
  // Whoever created it may also rename it, make it private and restrict it.
  const creator = locks({ ...none, describe: true, rename: true, member: true }, CHANNEL);
  assert.equal(creator.name, null);
  assert.equal(creator.private, null);
  assert.equal(creator.postingRestricted, null);
  assert.equal(creator.archived, "right");
});

test("only a member of a channel can make it private or restrict it, whatever their role", () => {
  const outside = { ...ALL, member: false };
  const all = locks(outside, CHANNEL);
  assert.equal(all.private, "member");
  assert.equal(all.postingRestricted, "member");
  assert.equal(all.repliesRestricted, "member");
  // Everything else stays as the role allows.
  assert.deepEqual({ ...all, private: null, postingRestricted: null, repliesRestricted: "open" }, locks(ALL, CHANNEL));
  // The reason takes precedence over the channel's rank, but not over what nobody can change.
  assert.equal(locks(outside, { ...CHANNEL, isDefault: true }).private, "member");
  assert.equal(locks(outside, { ...CHANNEL, kind: "private" }).private, "private");
  assert.equal(locks(outside, { ...CHANNEL, archivedAt: "2026-01-02T00:00:00Z" }).private, "archived");
  // Without the right the field names the right: joining alone would not help.
  assert.equal(locks({ ...outside, rename: false }, CHANNEL).private, "right");
});

test("a private channel stays private and becomes neither a default nor the main channel", () => {
  const all = locks(ALL, { ...CHANNEL, kind: "private" });
  assert.equal(all.private, "private");
  assert.equal(all.default, "private");
  assert.equal(all.main, "private");
  assert.equal(all.archived, null);
  // Even whoever is just making it private cannot give it a rank in the same step.
  const becoming = locks(ALL, CHANNEL, { private: true });
  assert.equal(becoming.private, null);
  assert.equal(becoming.default, "private");
  assert.equal(becoming.main, "private");
});

test("a default channel is neither made private nor archived while it is one", () => {
  const standard = { ...CHANNEL, isDefault: true };
  const all = locks(ALL, standard);
  assert.equal(all.private, "default");
  assert.equal(all.archived, "default");
  assert.equal(all.default, null);
  assert.equal(all.main, null);
  // Deselected in the same step, both work: the server accepts `default: false` with `private` or `archived`.
  const leaving = locks(ALL, standard, { default: false });
  assert.equal(leaving.private, null);
  assert.equal(leaving.archived, null);
  // Whoever makes a channel a default channel cannot close it at the same time.
  const becoming = locks(ALL, CHANNEL, { default: true });
  assert.equal(becoming.private, "default");
  assert.equal(becoming.archived, "default");
});

test("the main channel keeps rank and property until another one replaces it", () => {
  const all = locks(ALL, { ...CHANNEL, isDefault: true, isMain: true });
  assert.equal(all.main, "main");
  assert.equal(all.default, "main");
  // The reason is the rank, not the property: that could not be taken from the main channel.
  assert.equal(all.private, "main");
  assert.equal(all.archived, "main");
  assert.equal(all.name, null);
  // Whoever makes a channel the main channel also sets "default" with it.
  const becoming = locks(ALL, CHANNEL, { main: true });
  assert.equal(becoming.main, null);
  assert.equal(becoming.default, "main");
  assert.equal(becoming.private, "main");
  assert.equal(becoming.archived, "main");
});

test("an archived channel accepts only restoring; together with that everything else works", () => {
  const archived = { ...CHANNEL, archivedAt: "2026-01-02T00:00:00Z" };
  assert.deepEqual(locks(ALL, archived), {
    name: "archived",
    topic: "archived",
    description: "archived",
    private: "archived",
    default: "archived",
    main: "archived",
    archived: null,
    postingRestricted: "archived",
    repliesRestricted: "archived",
  });
  assert.deepEqual(locks(ALL, archived, { archived: false }), {
    name: null,
    topic: null,
    description: null,
    private: null,
    default: null,
    main: null,
    archived: null,
    postingRestricted: null,
    repliesRestricted: "open",
  });
  // Without the right to restore there is nothing left to change.
  assert.equal(isEditable(locks({ ...ALL, manage: false }, archived)), false);
  // Whoever is archiving still changes name and topic along with it, but gives no rank anymore.
  const archiving = locks(ALL, CHANNEL, { archived: true });
  assert.equal(archiving.name, null);
  assert.equal(archiving.default, "archived");
  assert.equal(archiving.main, "archived");
  assert.equal(archiving.private, null);
});

const OWNER = standing("owner", {}, "m9");
const ADMIN = standing("admin", {}, "m8");
const CREATOR = standing("member", {}, "m1");
const MEMBER = standing("member", {}, "m2");
// Whoever has a role of the Space that allows one thing.
const MANAGER = allowed(["channels.manage"], {}, "m7");
const SHARER = allowed(["channels.share"], {}, "m6");
const HOST = allowed(["guests.manage"], {}, "m5");
const OUTSIDE = { ...CHANNEL, membership: null };

test("the rights on a channel follow role, authorship and membership", () => {
  const none = {
    rename: false,
    describe: false,
    manage: false,
    add: false,
    addGuests: false,
    share: false,
    member: false,
    guests: false,
    shared: false,
  };
  assert.deepEqual(channelRights(OWNER, CHANNEL), ALL);
  assert.deepEqual(channelRights(ADMIN, OUTSIDE), { ...ALL, member: false });
  assert.deepEqual(channelRights(CREATOR, CHANNEL), { ...ALL, manage: false, addGuests: false, share: false });
  assert.deepEqual(channelRights(MEMBER, CHANNEL), {
    ...ALL,
    rename: false,
    manage: false,
    addGuests: false,
    share: false,
  });
  assert.deepEqual(channelRights(MANAGER, OUTSIDE), { ...ALL, addGuests: false, share: false, member: false });
  assert.deepEqual(channelRights(HOST, OUTSIDE), { ...none, addGuests: true });
  assert.deepEqual(channelRights(HOST, { ...OUTSIDE, kind: "private" }), none);
  assert.deepEqual(channelRights(SHARER, OUTSIDE), { ...none, share: true });
  assert.deepEqual(channelRights(MEMBER, OUTSIDE), none);
  // Whoever created and left the channel can still rename it, but no longer describe it.
  assert.deepEqual(channelRights(CREATOR, OUTSIDE), { ...none, rename: true });
  assert.deepEqual(channelRights(OWNER, { ...CHANNEL, kind: "private" }).add, true);
});

test("a guest in a channel changes nothing on it and adds nobody", () => {
  const guest = standing("guest", {}, "g1");
  assert.deepEqual(channelRights(guest, CHANNEL), {
    rename: false,
    describe: false,
    manage: false,
    add: false,
    addGuests: false,
    share: false,
    member: true,
    guests: false,
    shared: false,
  });
  assert.equal(isEditable(locks(channelRights(guest, CHANNEL), CHANNEL)), false);
});

test("a channel with guests does not become the main channel, but stays a default channel candidate", () => {
  const visited = { ...CHANNEL, guestCount: 2 };
  assert.equal(channelRights(OWNER, visited).guests, true);
  // A server of the previous release does not count guests.
  const { guestCount, ...older } = CHANNEL;
  assert.equal(channelRights(OWNER, older).guests, false);
  const shown = locks(channelRights(OWNER, visited), visited);
  assert.equal(shown.main, "guests");
  assert.equal(shown.default, null);
  // What the channel is otherwise says more than its guests.
  assert.equal(locks(channelRights(OWNER, visited), visited, { archived: true }).main, "archived");
  // A switch toward the main channel is dropped once guests are there.
  assert.equal(carried(channelRights(OWNER, visited), visited, { main: true }).main, false);
});

const carried = (rights, channel, edit) => carriedDraft(rights, channelDraft(channel), edit);
const ARCHIVED = { ...CHANNEL, archivedAt: "2026-01-02T00:00:00Z" };
const STANDARD = { ...CHANNEL, isDefault: true };

test("own changes carry over to a newer state as far as it allows them", () => {
  const edit = { name: "neu", topic: "Neues Thema", private: true };
  assert.deepEqual(carried(ALL, CHANNEL, edit), { ...channelDraft(CHANNEL), ...edit });
  assert.deepEqual(carried(ALL, CHANNEL, {}), channelDraft(CHANNEL));
  // The channel was archived meanwhile: what is locked there is dropped instead of being sent.
  assert.deepEqual(carried(ALL, ARCHIVED, edit), channelDraft(ARCHIVED));
  // Whoever restores it in the same go keeps the rest: one change makes the next one possible.
  assert.deepEqual(carried(ALL, ARCHIVED, { ...edit, archived: false }), {
    ...channelDraft(ARCHIVED),
    ...edit,
    archived: false,
  });
  // A right was lost: the field shows the server's state again.
  assert.deepEqual(carried({ ...ALL, rename: false }, CHANNEL, edit), {
    ...channelDraft(CHANNEL),
    topic: "Neues Thema",
  });
  // Whoever no longer belongs to the channel does not make it private.
  assert.equal(carried({ ...ALL, member: false }, CHANNEL, edit).private, false);
});

test("after a conflict, private and default channel do not lock each other", () => {
  // The person chose "private", someone else made the channel a default channel meanwhile.
  const privateOnStandard = carried(ALL, STANDARD, { private: true });
  assert.equal(privateOnStandard.private, false);
  assert.equal(privateOnStandard.default, true);
  const after = channelLocks(ALL, channelDraft(STANDARD), privateOnStandard);
  assert.equal(after.private, "default");
  assert.equal(after.default, null);
  // Conversely: the person chose "default channel", the channel is private meanwhile.
  const closed = { ...CHANNEL, kind: "private" };
  assert.deepEqual(carried(ALL, closed, { default: true, addExistingMembers: true }), channelDraft(closed));
  // Whoever wants both and deselects the rank for it keeps both.
  assert.deepEqual(carried(ALL, STANDARD, { default: false, private: true }), {
    ...channelDraft(STANDARD),
    default: false,
    private: true,
  });
  assert.deepEqual(carried(ALL, STANDARD, { default: false, archived: true }), {
    ...channelDraft(STANDARD),
    default: false,
    archived: true,
  });
});

test("adding everyone survives the conflict as long as the channel becomes or is a default channel", () => {
  const wish = { default: true, addExistingMembers: true };
  assert.deepEqual(carried(ALL, CHANNEL, wish), { ...channelDraft(CHANNEL), ...wish });
  // Someone else made it a default channel meanwhile: the request stays and goes out.
  const kept = carried(ALL, STANDARD, changes(CHANNEL, wish));
  assert.deepEqual(kept, { ...channelDraft(STANDARD), addExistingMembers: true });
  assert.deepEqual(channelUpdate(changedFields(channelDraft(STANDARD), kept)), wish);
  // The main channel takes in everyone anyway, and without the right there is nothing to request.
  const main = { ...CHANNEL, isDefault: true, isMain: true };
  assert.equal(carried(ALL, main, wish).addExistingMembers, false);
  assert.equal(carried(ALL, CHANNEL, { ...wish, main: true }).addExistingMembers, false);
  assert.equal(carried({ ...ALL, manage: false }, STANDARD, wish).addExistingMembers, false);
  assert.equal(carried(ALL, CHANNEL, { addExistingMembers: true }).addExistingMembers, false);
});

test("a carried-over draft stays as it is when it is carried over again", () => {
  // The form carries over on every render; if the result fluctuated, it would render without end.
  const edits = [
    { name: "neu" },
    { private: true },
    { default: true },
    { default: false },
    { main: true },
    { archived: true },
    { archived: false },
    { addExistingMembers: true },
  ];
  const combined = edits.flatMap((first) => edits.map((second) => ({ ...first, ...second })));
  const rights = [ALL, { ...ALL, member: false }, { ...ALL, manage: false }, { ...ALL, rename: false, manage: false }];
  const channels = [CHANNEL, STANDARD, ARCHIVED, { ...CHANNEL, kind: "private" }, { ...STANDARD, isMain: true }];
  for (const right of rights) {
    for (const channel of channels) {
      const base = channelDraft(channel);
      for (const edit of combined) {
        const once = carriedDraft(right, base, edit);
        const twice = carriedDraft(right, base, changedFields(base, once));
        assert.deepEqual(twice, once, `${JSON.stringify(right)} ${JSON.stringify(channel)} ${JSON.stringify(edit)}`);
        // The server accepts what goes out: with the right for it and never in a combination it rejects.
        const update = channelUpdate(changedFields(base, once));
        const sent = (...fields) => fields.some((field) => update[field] !== undefined);
        const where = JSON.stringify({ right, channel, edit, update });
        assert.equal(sent("name", "private") && !right.rename, false, where);
        assert.equal(sent("archived", "default", "main", "addExistingMembers") && !right.manage, false, where);
        assert.equal(sent("private") && (!right.member || once.default || once.main), false, where);
        assert.equal(update.archived === true && (once.default || once.main), false, where);
        assert.equal((update.default === true || sent("main")) && (once.private || once.archived), false, where);
        assert.equal(base.archived && once.archived && Object.keys(update).length > 0, false, where);
      }
    }
  }
});

test("the confirmation prompt before leaving names what is no longer possible afterwards", () => {
  assert.equal(leaveWarning(CHANNEL), "public");
  assert.equal(leaveWarning(ARCHIVED), "archived");
  assert.equal(leaveWarning({ ...CHANNEL, kind: "private" }), "private");
  assert.equal(leaveWarning({ ...CHANNEL, kind: "private", memberCount: 1 }), "last");
  // A public channel does not disappear with its last member.
  assert.equal(leaveWarning({ ...CHANNEL, memberCount: 1 }), "public");
});

test("direct messages have no menu, a channel one is not in only for whoever manages channels or puts guests into it", () => {
  for (const kind of ["dm", "group_dm"]) {
    assert.equal(channelMenu(OWNER, { ...CHANNEL, kind }), null, kind);
  }
  assert.equal(channelMenu(MEMBER, OUTSIDE), null);
  assert.equal(channelMenu(CREATOR, OUTSIDE), null);
  assert.deepEqual(channelMenu(ADMIN, OUTSIDE), { editable: true, leave: "absent", remove: "offered" });
  assert.deepEqual(channelMenu(MANAGER, OUTSIDE), { editable: true, leave: "absent", remove: "offered" });
  assert.deepEqual(channelMenu(HOST, OUTSIDE), { editable: false, leave: "absent", remove: "absent" });
  // No guest comes into the main channel or an archived one, and a private one is not seen from outside.
  assert.equal(channelMenu(HOST, { ...OUTSIDE, isDefault: true, isMain: true }), null);
  assert.equal(channelMenu(HOST, { ...OUTSIDE, archivedAt: "2026-01-02T00:00:00Z" }), null);
  assert.equal(channelMenu(HOST, { ...OUTSIDE, kind: "private" }), null);
});

test("the menu offers only what the person may do and the server accepts", () => {
  assert.deepEqual(channelMenu(MEMBER, CHANNEL), { editable: true, leave: "offered", remove: "absent" });
  assert.deepEqual(channelMenu(OWNER, CHANNEL), { editable: true, leave: "offered", remove: "offered" });
  // Nobody leaves the main channel, nobody deletes a default channel.
  const main = { ...CHANNEL, isDefault: true, isMain: true };
  assert.deepEqual(channelMenu(MEMBER, main), { editable: true, leave: "main", remove: "absent" });
  assert.deepEqual(channelMenu(OWNER, main), { editable: true, leave: "main", remove: "main" });
  assert.deepEqual(channelMenu(ADMIN, { ...CHANNEL, isDefault: true }), {
    editable: true,
    leave: "offered",
    remove: "default",
  });
  // Archived: members only see the details, owners and admins restore or delete it.
  const archived = { ...CHANNEL, archivedAt: "2026-01-02T00:00:00Z" };
  assert.deepEqual(channelMenu(CREATOR, archived), { editable: false, leave: "offered", remove: "absent" });
  assert.deepEqual(channelMenu(OWNER, archived), { editable: true, leave: "offered", remove: "offered" });
});

test("the menu shows the settings entry exactly when the form has something to operate", () => {
  const channels = [
    CHANNEL,
    OUTSIDE,
    { ...CHANNEL, kind: "private" },
    { ...CHANNEL, isDefault: true },
    { ...CHANNEL, isDefault: true, isMain: true },
    { ...CHANNEL, archivedAt: "2026-01-02T00:00:00Z" },
    { ...CHANNEL, createdBy: null },
  ];
  for (const actor of [OWNER, ADMIN, CREATOR, MEMBER, MANAGER, SHARER, HOST]) {
    for (const channel of channels) {
      const menu = channelMenu(actor, channel);
      if (menu === null) {
        continue;
      }
      const draft = channelDraft(channel);
      const editable = isEditable(channelLocks(channelRights(actor, channel), draft, draft));
      assert.equal(menu.editable, editable, `${JSON.stringify(actor.membership)} ${JSON.stringify(channel)}`);
    }
  }
});

test("the search goes to the server without whitespace at the edges; anything longer than any name not at all", () => {
  assert.equal(channelSearch("  Team "), "Team");
  assert.equal(channelSearch(""), "");
  assert.equal(channelSearch("a".repeat(LIMITS.channelNameLength)), "a".repeat(LIMITS.channelNameLength));
  assert.equal(channelSearch("𠀀".repeat(LIMITS.channelNameLength)), "𠀀".repeat(LIMITS.channelNameLength));
  assert.equal(channelSearch("a".repeat(LIMITS.channelNameLength + 1)), null);
  assert.equal(channelSearch("a\0b"), null);
});

const SHARE = { spaceName: "Acme", origin: true, since: "2026-12-01T10:00:00Z" };

test("a shared channel is neither archived nor restricted nor made a default or the main channel", () => {
  const shared = { ...CHANNEL, shared: SHARE };
  const rights = channelRights(OWNER, shared);
  assert.equal(rights.shared, true);
  // A server of the previous release does not share channels, nor does a channel without a connection.
  assert.equal(channelRights(OWNER, CHANNEL).shared, false);
  assert.equal(channelRights(OWNER, { ...CHANNEL, shared: null }).shared, false);
  assert.deepEqual(locks(rights, shared), {
    name: null,
    topic: null,
    description: null,
    private: null,
    default: "shared",
    main: "shared",
    archived: "shared",
    postingRestricted: "shared",
    repliesRestricted: "open",
  });
  // What it is already can still be taken away: a default channel stops being one.
  const standard = { ...shared, isDefault: true };
  const held = locks(channelRights(OWNER, standard), standard);
  assert.equal(held.default, null);
  assert.equal(held.archived, "default");
  // The copy is private, and stays so for the reasons of every private channel.
  const copy = { ...CHANNEL, kind: "private", shared: { ...SHARE, origin: false } };
  const copied = locks(channelRights(OWNER, copy), copy);
  assert.equal(copied.private, "private");
  assert.equal(copied.default, "private");
  assert.equal(copied.archived, "shared");
  // Whoever may not manage channels learns about the right first.
  assert.equal(locks(channelRights(MEMBER, shared), shared).archived, "right");
});

test("in the copy of a shared channel only whoever shares channels adds, and only people", () => {
  const copy = { ...CHANNEL, kind: "private", shared: { ...SHARE, origin: false } };
  assert.deepEqual(channelAdding(channelRights(OWNER, copy), copy), { people: true, groups: false });
  assert.deepEqual(channelAdding(channelRights(MEMBER, copy), copy), { people: false, groups: false });
  assert.deepEqual(channelAdding(channelRights(SHARER, copy), copy), { people: true, groups: false });
  assert.deepEqual(channelAdding(channelRights(MANAGER, copy), copy), { people: false, groups: false });
  // A public copy has no guests either: whoever shares channels and manages guests adds nobody from outside, and has no
  // menu there.
  const outside = { ...OUTSIDE, shared: { ...SHARE, origin: false } };
  const both = allowed(["guests.manage", "channels.share"], {}, "m8");
  assert.deepEqual(channelAdding(channelRights(both, outside), outside), { people: false, groups: false });
  assert.equal(channelMenu(both, outside), null);
  // The channel that was shared keeps its rules, as does every other channel.
  const origin = { ...CHANNEL, shared: SHARE };
  assert.deepEqual(channelAdding(channelRights(MEMBER, origin), origin), { people: true, groups: true });
  assert.deepEqual(channelAdding(channelRights(MEMBER, CHANNEL), CHANNEL), { people: true, groups: true });
  // An archived channel takes in nobody.
  const archived = { ...CHANNEL, archivedAt: "2026-02-01T00:00:00Z" };
  assert.deepEqual(channelAdding(channelRights(OWNER, archived), archived), { people: false, groups: false });
  assert.deepEqual(channelAdding(channelRights(MEMBER, OUTSIDE), OUTSIDE), { people: false, groups: false });
  // Whoever only puts guests into it adds people one by one: a group has no guests.
  assert.deepEqual(channelAdding(channelRights(HOST, OUTSIDE), OUTSIDE), { people: true, groups: false });
  assert.deepEqual(channelAdding(channelRights(HOST, CHANNEL), CHANNEL), { people: true, groups: true });
});

test("nobody removes somebody of another space from a channel; from the main channel only bots", () => {
  const manage = channelRights(OWNER, CHANNEL);
  assert.equal(canRemoveFromChannel(manage, CHANNEL, { kind: "person" }), true);
  assert.equal(canRemoveFromChannel(manage, CHANNEL, { kind: "external" }), false);
  assert.equal(canRemoveFromChannel(manage, CHANNEL, {}), true);
  const main = { ...CHANNEL, isMain: true };
  assert.equal(canRemoveFromChannel(manage, main, { kind: "person" }), false);
  assert.equal(canRemoveFromChannel(manage, main, { kind: "bot" }), true);
  assert.equal(canRemoveFromChannel(channelRights(MEMBER, CHANNEL), CHANNEL, { kind: "person" }), false);
});

test("a shared private channel warns as the last one when only one of the space's own people is left", () => {
  const shared = (ownMembers) => ({ spaceName: "Globex", origin: false, since: "2026-12-15T10:00:00Z", ownMembers });
  // Three stand-ins of the other space and one person of this one: leaving deletes it.
  assert.equal(leaveWarning({ kind: "private", memberCount: 4, archivedAt: null, shared: shared(1) }), "last");
  assert.equal(leaveWarning({ kind: "private", memberCount: 4, archivedAt: null, shared: shared(2) }), "private");
  // From a pod that does not say: the members as they are counted.
  assert.equal(leaveWarning({ kind: "private", memberCount: 1, archivedAt: null, shared: null }), "last");
});

test("who may post is sent like every other property, and replies only matter while it is restricted", () => {
  assert.deepEqual(channelUpdate(changes(CHANNEL, { postingRestricted: true, repliesRestricted: true })), {
    postingRestricted: true,
    repliesRestricted: true,
  });
  const restricted = { ...CHANNEL, postingRestricted: true, repliesRestricted: true };
  assert.deepEqual(channelUpdate(changes(restricted, { postingRestricted: false })), { postingRestricted: false });
  assert.equal(channelDraft(restricted).repliesRestricted, true);
  assert.equal(locks(ALL, restricted).repliesRestricted, null);
  assert.equal(locks(ALL, CHANNEL, { postingRestricted: true }).repliesRestricted, null);
  // Whoever switches it on, then replies off, and then changes their mind sends nothing about replies.
  assert.deepEqual(carried(ALL, CHANNEL, { postingRestricted: true, repliesRestricted: true }).repliesRestricted, true);
  assert.deepEqual(carried(ALL, CHANNEL, { repliesRestricted: true }), channelDraft(CHANNEL));
  // Also for the main channel and a default channel.
  assert.equal(locks(ALL, { ...CHANNEL, isDefault: true, isMain: true }).postingRestricted, null);
});

test("an answer that does not carry who may post as asked comes from a server that does not know it yet", () => {
  assert.equal(storedPosting({ postingRestricted: true }, { postingRestricted: true, repliesRestricted: false }), true);
  assert.equal(
    storedPosting({ repliesRestricted: true }, { postingRestricted: true, repliesRestricted: false }),
    false,
  );
  assert.equal(storedPosting({ postingRestricted: true }, {}), false);
  assert.equal(storedPosting({ postingRestricted: false }, {}), false);
  // What the person did not change is not looked at.
  assert.equal(storedPosting({ topic: "News" }, {}), true);
});

test("whoever restricts a channel names who may post in it, from inside and not in an archived or shared one", () => {
  const rights = (actor, channel) => canNamePosters(channelRights(actor, channel), channel);
  assert.equal(rights(OWNER, CHANNEL), true);
  assert.equal(rights(CREATOR, CHANNEL), true);
  assert.equal(rights(MEMBER, CHANNEL), false);
  assert.equal(rights(OWNER, OUTSIDE), false);
  assert.equal(rights(OWNER, ARCHIVED), false);
  assert.equal(rights(OWNER, { ...CHANNEL, shared: SHARE }), false);
});

test("why a field is locked names the field where the reason has a sentence for it, and the reason alone otherwise", () => {
  const text = (field, lock) => channelLockText(en.channel.settings.lock, field, lock);
  assert.equal(text("name", "archived"), "This is not possible while the channel is archived.");
  assert.equal(text("private", "private"), "A private channel cannot be made public again.");
  assert.equal(text("default", "private"), "This is only possible for a public channel.");
  assert.equal(text("topic", "right"), "Only members of the channel and whoever may manage channels change this.");
  assert.equal(text("archived", "right"), "Only whoever may manage channels decides this.");
  const german = channelLockText(de.channel.settings.lock, "postingRestricted", "shared");
  assert.equal(german, "In einem geteilten Channel dürfen alle schreiben. Beende zuerst das Teilen.");
});
