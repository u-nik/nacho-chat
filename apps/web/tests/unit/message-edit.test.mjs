import assert from "node:assert/strict";
import test from "node:test";
import { closedEdit, startedEdit, typedEdit } from "../../src/lib/message-edit.ts";

const A = { id: "m-a", body: "Erste" };
const B = { id: "m-b", body: "Zweite" };

test("eine Bearbeitung beginnt mit dem Text der Nachricht", () => {
  assert.deepEqual(startedEdit(A), { messageId: "m-a", text: "Erste" });
});

test("der getippte Text gehört der Bearbeitung und überlebt, dass ihre Zeile abgebaut wird", () => {
  const typed = typedEdit(startedEdit(A), "m-a", "Erste, verbessert");
  assert.deepEqual(typed, { messageId: "m-a", text: "Erste, verbessert" });
  // Eine Eingabe aus einem Feld, das nicht mehr offen ist, ändert nichts.
  assert.equal(typedEdit(typed, "m-b", "fremd"), typed);
  assert.equal(typedEdit(null, "m-a", "zu spät"), null);
});

test("die Antwort auf das Speichern schließt nur die Bearbeitung ihrer Nachricht", () => {
  assert.equal(closedEdit(startedEdit(A), "m-a"), null);
  // Inzwischen ist eine andere Nachricht offen: Ihr Feld und ihr Text bleiben.
  const other = typedEdit(startedEdit(B), "m-b", "halb getippt");
  assert.equal(closedEdit(other, "m-a"), other);
  assert.equal(closedEdit(null, "m-a"), null);
});
