import assert from "node:assert/strict";
import test from "node:test";
import { alert, alertStore, cancelAlerts, settleAlert } from "../../src/lib/alertdialog.ts";

const OPTIONS = { title: "Titel", description: "Text", confirm: "Ja" };

function front() {
  const request = alertStore.getState().requests[0];
  assert.ok(request, "no confirmation prompt is waiting");
  return request;
}

test("a confirmation prompt returns the answer and disappears", async () => {
  const answer = alert(OPTIONS);
  assert.equal(front().title, "Titel");
  settleAlert(front().id, true);
  assert.equal(await answer, true);
  assert.deepEqual(alertStore.getState().requests, []);
});

test("several confirmation prompts wait in line and each gets its own answer", async () => {
  const first = alert({ ...OPTIONS, title: "Erste" });
  const second = alert({ ...OPTIONS, title: "Zweite" });
  assert.deepEqual(
    alertStore.getState().requests.map((request) => request.title),
    ["Erste", "Zweite"],
  );
  settleAlert(front().id, false);
  assert.equal(front().title, "Zweite");
  settleAlert(front().id, true);
  assert.deepEqual(await Promise.all([first, second]), [false, true]);
});

test("a second answer to the same confirmation prompt changes nothing", async () => {
  const answer = alert(OPTIONS);
  const { id } = front();
  settleAlert(id, false);
  settleAlert(id, true);
  assert.equal(await answer, false);
  assert.deepEqual(alertStore.getState().requests, []);
});

test("if the dialog cannot be rendered, all open confirmation prompts count as canceled", async () => {
  const first = alert({ ...OPTIONS, title: "Erste" });
  const second = alert({ ...OPTIONS, title: "Zweite" });
  cancelAlerts();
  assert.deepEqual(await Promise.all([first, second]), [false, false]);
  assert.deepEqual(alertStore.getState().requests, []);
  cancelAlerts();
});
