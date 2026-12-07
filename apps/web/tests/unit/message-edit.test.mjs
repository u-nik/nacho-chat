import assert from "node:assert/strict";
import test from "node:test";
import { closedEdit, editedBody, startedEdit, typedEdit } from "../../src/lib/message-edit.ts";

const ANNA = "11111111-1111-4111-8111-111111111111";
const CHANNEL = "22222222-2222-4222-8222-222222222222";
const A = { id: "m-a", body: "Erste", mentions: [] };
const B = { id: "m-b", body: "Zweite", mentions: [] };
const unknown = () => null;

test("eine Bearbeitung beginnt mit dem Text der Nachricht", () => {
  assert.deepEqual(startedEdit(A, unknown), { messageId: "m-a", text: "Erste", picks: [] });
});

test("im Feld stehen Namen statt Kennungen, und gespeichert werden wieder die Kennungen", () => {
  const message = {
    id: "m-c",
    body: `Hallo <@${ANNA}>, siehe <#${CHANNEL}> und <@channel>`,
    mentions: [{ id: ANNA, name: "Anna Schmidt" }],
  };
  const edit = startedEdit(message, (id) => (id === CHANNEL ? "allgemein" : null));
  assert.equal(edit.text, "Hallo @Anna Schmidt, siehe #allgemein und @channel");
  // Unverändert gespeichert ist es derselbe Text: keine Bearbeitung.
  assert.equal(editedBody(edit, true), message.body);
  // Wer `@channel` hier nicht (mehr) verwenden darf, schreibt es als Text.
  assert.equal(editedBody(edit, false), `Hallo <@${ANNA}>, siehe <#${CHANNEL}> und @channel`);
});

test("ein Name, der beim Speichern nicht mehr im Text steht, erwähnt niemanden; kommt er zurück, erwähnt er wieder", () => {
  const message = { id: "m-c", body: `<@${ANNA}> schau mal`, mentions: [{ id: ANNA, name: "Anna" }] };
  const started = startedEdit(message, unknown);
  const without = typedEdit(started, "m-c", "@Ann schau mal");
  assert.equal(without === null ? null : editedBody(without, true), "@Ann schau mal");
  // Ausgeschnitten und woanders eingefügt, vertippt und korrigiert: Im Feld steht derselbe Name wie zuvor.
  const moved = typedEdit(typedEdit(without, "m-c", ""), "m-c", "Danke, @Anna schau mal");
  assert.equal(moved === null ? null : editedBody(moved, true), `Danke, <@${ANNA}> schau mal`);
});

test("eine Kennung ohne bekannten Namen bleibt stehen und geht so wieder hinaus", () => {
  const message = { id: "m-c", body: `<@${ANNA}> und <#${CHANNEL}>`, mentions: [] };
  const edit = startedEdit(message, unknown);
  assert.equal(edit.text, message.body);
  assert.equal(editedBody(edit, true), message.body);
});

test("gespeichert wird ohne Leerraum am Ende, wie der Server zählt", () => {
  const edit = typedEdit(startedEdit(A, unknown), "m-a", "Erste, verbessert  \n\n");
  assert.equal(edit === null ? null : editedBody(edit, true), "Erste, verbessert");
});

test("der getippte Text gehört der Bearbeitung und überlebt, dass ihre Zeile abgebaut wird", () => {
  const typed = typedEdit(startedEdit(A, unknown), "m-a", "Erste, verbessert");
  assert.deepEqual(typed, { messageId: "m-a", text: "Erste, verbessert", picks: [] });
  // Eine Eingabe aus einem Feld, das nicht mehr offen ist, ändert nichts.
  assert.equal(typedEdit(typed, "m-b", "fremd"), typed);
  assert.equal(typedEdit(null, "m-a", "zu spät"), null);
});

test("die Antwort auf das Speichern schließt nur die Bearbeitung ihrer Nachricht", () => {
  assert.equal(closedEdit(startedEdit(A, unknown), "m-a"), null);
  // Inzwischen ist eine andere Nachricht offen: Ihr Feld und ihr Text bleiben.
  const other = typedEdit(startedEdit(B, unknown), "m-b", "halb getippt");
  assert.equal(closedEdit(other, "m-a"), other);
  assert.equal(closedEdit(null, "m-a"), null);
});
