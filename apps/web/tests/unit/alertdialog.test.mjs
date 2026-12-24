import assert from "node:assert/strict";
import test from "node:test";
import {
  alert,
  alertStore,
  alertWithChoice,
  cancelAlerts,
  checkAlertChoice,
  settleAlert,
} from "../../src/lib/alertdialog.ts";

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

test("a prompt with a checkbox returns what was checked on confirming, and null once it is cancelled", async () => {
  for (const checked of [true, false]) {
    const untouched = alertWithChoice(OPTIONS, { label: "Auch das", checked });
    assert.equal(front().choice.checked, checked);
    settleAlert(front().id, true);
    assert.equal(await untouched, checked);

    const changed = alertWithChoice(OPTIONS, { label: "Auch das", checked });
    checkAlertChoice(front().id, !checked);
    assert.deepEqual(front().choice, { label: "Auch das", checked: !checked });
    settleAlert(front().id, true);
    assert.equal(await changed, !checked);
  }
  const canceled = alertWithChoice(OPTIONS, { label: "Auch das", checked: true });
  settleAlert(front().id, false);
  assert.equal(await canceled, null);
  const undrawn = alertWithChoice(OPTIONS, { label: "Auch das", checked: true });
  cancelAlerts();
  assert.equal(await undrawn, null);
});

test("a checkbox belongs to its own prompt: the others keep theirs, and one without stays without", async () => {
  const plain = alert(OPTIONS);
  const next = alertWithChoice(OPTIONS, { label: "Auch das", checked: false });
  const [first, second] = alertStore.getState().requests;
  checkAlertChoice(first.id, true);
  assert.equal(alertStore.getState().requests[0].choice, undefined);
  assert.equal(alertStore.getState().requests[1].choice.checked, false);
  checkAlertChoice(second.id, true);
  settleAlert(first.id, true);
  settleAlert(second.id, true);
  assert.deepEqual(await Promise.all([plain, next]), [true, true]);
});
