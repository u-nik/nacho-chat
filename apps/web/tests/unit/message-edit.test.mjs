import assert from "node:assert/strict";
import test from "node:test";
import { codeReader } from "../../src/lib/markdown-syntax.ts";
import {
  closedEdit,
  editEmoji,
  editedBody as editedBodyOf,
  lacksNames,
  pickedEdit,
  startedEdit as startedEditOf,
  typedEdit,
  unnamedMembers,
  withKnownNames,
} from "../../src/lib/message-edit.ts";

const codeIn = codeReader(true);
const startedEdit = (message, channelName, emoji) => startedEditOf(message, channelName, codeIn, emoji);
const editedBody = (edit, broadcast, emoji) => editedBodyOf(edit, broadcast, codeIn, emoji);

const ANNA = "11111111-1111-4111-8111-111111111111";
const CHANNEL = "22222222-2222-4222-8222-222222222222";
const A = { id: "m-a", body: "Erste", mentions: [] };
const B = { id: "m-b", body: "Zweite", mentions: [] };
const unknown = () => null;

const NOBODY = { ranges: [], known: [] };

// Types into the edit: the caret is where the text ends, as after typing at the end.
function type(edit, messageId, text) {
  return typedEdit(edit, messageId, text, text.length);
}

test("an edit starts with the text of the message", () => {
  assert.deepEqual(startedEdit(A, unknown), { messageId: "m-a", text: "Erste", mentions: NOBODY, emoji: [] });
});

test("the field shows names instead of IDs, and the IDs are saved again", () => {
  const message = {
    id: "m-c",
    body: `Hallo <@${ANNA}>, siehe <#${CHANNEL}> und <@channel>`,
    mentions: [{ id: ANNA, name: "Anna Schmidt" }],
  };
  const edit = startedEdit(message, (id) => (id === CHANNEL ? "allgemein" : null));
  assert.equal(edit.text, "Hallo @Anna Schmidt, siehe #allgemein und @channel");
  // Saved unchanged, it is the same text: no edit.
  assert.equal(editedBody(edit, true), message.body);
  // Whoever may not (or no longer) use `@channel` here writes it as text.
  assert.equal(editedBody(edit, false), `Hallo <@${ANNA}>, siehe <#${CHANNEL}> und @channel`);
});

test("a name that is changed mentions nobody; cut and pasted, it mentions again", () => {
  const message = { id: "m-c", body: `<@${ANNA}> schau mal`, mentions: [{ id: ANNA, name: "Anna" }] };
  const started = startedEdit(message, unknown);
  const without = typedEdit(started, "m-c", "@Ann schau mal", 4);
  assert.equal(without === null ? null : editedBody(without, true), "@Ann schau mal");
  // Typed again by hand, it stays text.
  const retyped = typedEdit(without, "m-c", "@Anna schau mal", 5);
  assert.equal(retyped === null ? null : editedBody(retyped, true), "@Anna schau mal");
  // Cut and pasted at the end, it is the person again.
  const cut = typedEdit(started, "m-c", "schau mal", 0);
  const pasted = type(cut, "m-c", "schau mal @Anna");
  assert.equal(pasted === null ? null : editedBody(pasted, true), `schau mal <@${ANNA}>`);
});

test("two people of the same name keep their own IDs through an edit", () => {
  const BEN = "33333333-3333-4333-8333-333333333333";
  const message = {
    id: "m-c",
    body: `<@${ANNA}> und <@${BEN}>`,
    mentions: [
      { id: ANNA, name: "Anna" },
      { id: BEN, name: "Anna" },
    ],
  };
  const edit = type(startedEdit(message, unknown), "m-c", "@Anna und @Anna, bitte");
  assert.equal(edit?.text, "@Anna und @Anna, bitte");
  assert.equal(edit === null ? null : editedBody(edit, true), `<@${ANNA}> und <@${BEN}>, bitte`);
});

test("a name picked from a list while editing is the person picked", () => {
  const started = type(startedEdit(A, unknown), "m-a", "Erste @An");
  const picked = pickedEdit(started, "m-a", { start: 6, end: 9 }, "@Anna", { kind: "member", id: ANNA, name: "Anna" });
  assert.equal(picked?.text, "Erste @Anna ");
  assert.equal(picked === null ? null : editedBody(picked, true), `Erste <@${ANNA}>`);
  // A pick for a field that is no longer open changes nothing.
  assert.equal(pickedEdit(started, "m-b", { start: 0, end: 0 }, "x", null), started);
  assert.equal(pickedEdit(null, "m-a", { start: 0, end: 0 }, "x", null), null);
});

test("an ID without a known name stays and goes out again as is", () => {
  const message = { id: "m-c", body: `<@${ANNA}> und <#${CHANNEL}>`, mentions: [] };
  const edit = startedEdit(message, unknown);
  assert.equal(edit.text, message.body);
  assert.equal(editedBody(edit, true), message.body);
});

test("saving drops trailing whitespace, as the server counts", () => {
  const edit = type(startedEdit(A, unknown), "m-a", "Erste, verbessert  \n\n");
  assert.equal(edit === null ? null : editedBody(edit, true), "Erste, verbessert");
});

test("the typed text belongs to the edit and survives its row being unmounted", () => {
  const typed = type(startedEdit(A, unknown), "m-a", "Erste, verbessert");
  assert.deepEqual(typed, { messageId: "m-a", text: "Erste, verbessert", mentions: NOBODY, emoji: [] });
  // Input from a field that is no longer open changes nothing.
  assert.equal(type(typed, "m-b", "fremd"), typed);
  assert.equal(type(null, "m-a", "zu spät"), null);
});

test("the response to the save closes only the edit of its message", () => {
  assert.equal(closedEdit(startedEdit(A, unknown), "m-a"), null);
  // Meanwhile another message is open: its field and its text stay.
  const other = type(startedEdit(B, unknown), "m-b", "halb getippt");
  assert.equal(closedEdit(other, "m-a"), other);
  assert.equal(closedEdit(null, "m-a"), null);
});

test("names an event left out come from what the client knows, so that an edit starts with names", () => {
  const bo = "22222222-2222-4222-8222-222222222222";
  const mia = "33333333-3333-4333-8333-333333333333";
  const crew = "44444444-4444-4444-8444-444444444444";
  const gone = "55555555-5555-4555-8555-555555555555";
  // In a channel with guests the event names only who belongs to it, and no group.
  const message = {
    id: "n1",
    body: `<@${bo}> ask <@${mia}> or <@&${crew}>, not <@&${gone}>`,
    mentions: [{ id: bo, name: "Bo" }],
    groupMentions: [],
  };
  const known = {
    member: (id) => (id === mia ? "Mia" : null),
    group: (id) => (id === crew ? "crew" : null),
  };
  const filled = withKnownNames(message, known);
  assert.deepEqual(filled.mentions, [
    { id: bo, name: "Bo" },
    { id: mia, name: "Mia" },
  ]);
  assert.deepEqual(filled.groupMentions, [{ id: crew, handle: "crew" }]);
  assert.equal(startedEdit(filled, () => null).text, `@Bo ask @Mia or @crew, not <@&${gone}>`);
  // Whom to ask for: each member once, whom the message does not name itself.
  assert.deepEqual(unnamedMembers({ ...message, body: `${message.body} <@${mia}>` }), [mia]);
  assert.deepEqual(unnamedMembers({ ...message, body: "plain" }), []);
  // Nothing to fill in: the message stays the one it was.
  const nothing = { member: () => null, group: () => null };
  assert.equal(withKnownNames(message, nothing), message);
  assert.equal(withKnownNames({ ...message, body: "plain" }, known).mentions.length, 1);
  // Whether there is anything to fill in: somebody or a group the message does not name itself.
  assert.equal(lacksNames(message), true);
  assert.equal(lacksNames({ ...message, body: `<@&${crew}>` }), true);
  assert.equal(lacksNames({ ...message, body: `<@${bo}>, all of you` }), false);
});

test("an edit shows the space's emoji by name and saves them as the same emoji, also once removed or renamed in between", () => {
  const PARTY = "33333333-3333-4333-8333-333333333333";
  const NEWER = "44444444-4444-4444-8444-444444444444";
  const GONE = "55555555-5555-4555-8555-555555555555";
  const message = { id: "m-e", body: `Hurra <:${PARTY}> und <:${GONE}>`, mentions: [] };
  const edit = startedEdit(message, unknown, [{ id: PARTY, name: "party", imageUrl: "/p" }]);
  // Only the emoji the space has become names; the token of one it removed stays as it is.
  assert.equal(edit.text, `Hurra :party: und <:${GONE}>`);
  assert.deepEqual(edit.emoji, [{ id: PARTY, name: "party", imageUrl: "/p" }]);
  assert.equal(editedBody(edit, false, [{ id: PARTY, name: "party" }]), message.body);
  // Removed while the edit is open, and the name taken by a new emoji: saving keeps the emoji the message had.
  assert.equal(editedBody(edit, false, [{ id: NEWER, name: "party" }]), message.body);
  // A name typed during the edit turns into the emoji the space has now.
  const typed = type(edit, "m-e", `${edit.text} :taco:`);
  assert.equal(editedBody(typed, false, [{ id: NEWER, name: "taco" }]), `${message.body} <:${NEWER}>`);
});

test("an edit shows a removed emoji the message names by its name and saves it as that emoji, unless a newer one has the name", () => {
  const OLD = "66666666-6666-4666-8666-666666666666";
  const NEW = "77777777-7777-4777-8777-777777777777";
  const message = {
    id: "m-r",
    body: `Hurra <:${OLD}>`,
    mentions: [],
    customEmoji: [{ id: OLD, name: "party", imageUrl: "/old" }],
  };
  const others = [{ id: NEW, name: "taco", imageUrl: "/new" }];
  const edit = startedEdit(message, unknown, others);
  assert.equal(edit.text, "Hurra :party:");
  assert.equal(editedBody(edit, false, others), message.body);
  // The field shows it with the picture the message names, next to the emoji the Space has now.
  assert.deepEqual(editEmoji(edit.emoji, others), [...message.customEmoji, ...others]);
  // The Space has a newer emoji of that name: the removed one keeps its token, and the name means the newer one.
  const live = [{ id: NEW, name: "party", imageUrl: "/new" }];
  const taken = startedEdit(message, unknown, live);
  assert.equal(taken.text, message.body);
  assert.equal(editedBody(type(taken, "m-r", `${taken.text} :party:`), false, live), `${message.body} <:${NEW}>`);
  // Two emoji of one name in one text keep their tokens: the name would not tell them apart.
  const both = { ...message, body: `<:${OLD}> <:${NEW}>` };
  const ambiguous = startedEdit(both, unknown, live);
  assert.equal(ambiguous.text, both.body);
  assert.equal(editedBody(ambiguous, false, live), both.body);
  // Where saving would leave the name as text, behind a letter or in an address, the token stays.
  const glued = startedEdit({ ...message, body: `abc<:${OLD}> https://x.de/<:${OLD}>` }, unknown, others);
  assert.equal(glued.text, `abc<:${OLD}> https://x.de/<:${OLD}>`);
});
