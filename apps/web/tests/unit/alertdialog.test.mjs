import assert from "node:assert/strict";
import test from "node:test";
import { alert, alertStore, cancelAlerts, settleAlert } from "../../src/lib/alertdialog.ts";

const OPTIONS = { title: "Titel", description: "Text", confirm: "Ja" };

function front() {
  const request = alertStore.getState().requests[0];
  assert.ok(request, "es wartet keine Rückfrage");
  return request;
}

test("eine Rückfrage liefert die Antwort und verschwindet", async () => {
  const answer = alert(OPTIONS);
  assert.equal(front().title, "Titel");
  settleAlert(front().id, true);
  assert.equal(await answer, true);
  assert.deepEqual(alertStore.getState().requests, []);
});

test("mehrere Rückfragen warten hintereinander und bekommen je ihre eigene Antwort", async () => {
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

test("eine zweite Antwort auf dieselbe Rückfrage ändert nichts", async () => {
  const answer = alert(OPTIONS);
  const { id } = front();
  settleAlert(id, false);
  settleAlert(id, true);
  assert.equal(await answer, false);
  assert.deepEqual(alertStore.getState().requests, []);
});

test("kann der Dialog nicht gezeichnet werden, gelten alle offenen Rückfragen als abgebrochen", async () => {
  const first = alert({ ...OPTIONS, title: "Erste" });
  const second = alert({ ...OPTIONS, title: "Zweite" });
  cancelAlerts();
  assert.deepEqual(await Promise.all([first, second]), [false, false]);
  assert.deepEqual(alertStore.getState().requests, []);
  cancelAlerts();
});
