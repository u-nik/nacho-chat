import assert from "node:assert/strict";
import test from "node:test";
import { closedEdit, editedBody, startedEdit, typedEdit } from "../../src/lib/message-edit.ts";

const ANNA = "11111111-1111-4111-8111-111111111111";
const CHANNEL = "22222222-2222-4222-8222-222222222222";
const A = { id: "m-a", body: "Erste", mentions: [] };
const B = { id: "m-b", body: "Zweite", mentions: [] };
const unknown = () => null;

test("an edit starts with the text of the message", () => {
  assert.deepEqual(startedEdit(A, unknown), { messageId: "m-a", text: "Erste", picks: [] });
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

test("a name that is no longer in the text on save mentions nobody; if it comes back, it mentions again", () => {
  const message = { id: "m-c", body: `<@${ANNA}> schau mal`, mentions: [{ id: ANNA, name: "Anna" }] };
  const started = startedEdit(message, unknown);
  const without = typedEdit(started, "m-c", "@Ann schau mal");
  assert.equal(without === null ? null : editedBody(without, true), "@Ann schau mal");
  // Cut and pasted elsewhere, mistyped and corrected: the field has the same name as before.
  const moved = typedEdit(typedEdit(without, "m-c", ""), "m-c", "Danke, @Anna schau mal");
  assert.equal(moved === null ? null : editedBody(moved, true), `Danke, <@${ANNA}> schau mal`);
});

test("an ID without a known name stays and goes out again as is", () => {
  const message = { id: "m-c", body: `<@${ANNA}> und <#${CHANNEL}>`, mentions: [] };
  const edit = startedEdit(message, unknown);
  assert.equal(edit.text, message.body);
  assert.equal(editedBody(edit, true), message.body);
});

test("saving drops trailing whitespace, as the server counts", () => {
  const edit = typedEdit(startedEdit(A, unknown), "m-a", "Erste, verbessert  \n\n");
  assert.equal(edit === null ? null : editedBody(edit, true), "Erste, verbessert");
});

test("the typed text belongs to the edit and survives its row being unmounted", () => {
  const typed = typedEdit(startedEdit(A, unknown), "m-a", "Erste, verbessert");
  assert.deepEqual(typed, { messageId: "m-a", text: "Erste, verbessert", picks: [] });
  // Input from a field that is no longer open changes nothing.
  assert.equal(typedEdit(typed, "m-b", "fremd"), typed);
  assert.equal(typedEdit(null, "m-a", "zu spät"), null);
});

test("the response to the save closes only the edit of its message", () => {
  assert.equal(closedEdit(startedEdit(A, unknown), "m-a"), null);
  // Meanwhile another message is open: its field and its text stay.
  const other = typedEdit(startedEdit(B, unknown), "m-b", "halb getippt");
  assert.equal(closedEdit(other, "m-a"), other);
  assert.equal(closedEdit(null, "m-a"), null);
});
