import assert from "node:assert/strict";
import test from "node:test";
import {
  idlePace,
  isWorkerGo,
  keyBytes,
  NOTIFICATION_LEVELS,
  notificationOptions,
  offered,
  parseWorkerRequest,
  pushStep,
  sameKey,
  showsNotification,
  taken,
  wantsPush,
} from "../../src/lib/notifications.ts";

test("die Stufen stehen von laut nach leise", () => {
  assert.deepEqual(NOTIFICATION_LEVELS, ["all", "mentions", "muted"]);
});

test("eine Benachrichtigung zeigt nur ein Fenster, das darf, soll und vor dem niemand sitzt", () => {
  assert.equal(showsNotification("granted", true, false), true);
  assert.equal(showsNotification("granted", true, true), false);
  assert.equal(showsNotification("granted", false, false), false);
  for (const access of ["default", "denied", "unsupported"]) {
    assert.equal(showsNotification(access, true, false), false);
  }
});

test("eine offene Seite zeigt höchstens eine Benachrichtigung je Frist, die neueste", () => {
  // Die erste beginnt sofort.
  let step = offered(idlePace(), "n1");
  assert.equal(step.start, true);
  let turn = taken(step.pace);
  assert.equal(turn.item, "n1");
  assert.deepEqual(turn.pace, { waiting: null, busy: true });
  // Was eintrifft, während ihre Frist läuft, wartet; das Neuere verdrängt das Ältere.
  step = offered(turn.pace, "n2");
  assert.equal(step.start, false);
  step = offered(step.pace, "n3");
  assert.equal(step.start, false);
  // Nach der Frist kommt das Neueste, und seine Frist beginnt.
  turn = taken(step.pace);
  assert.equal(turn.item, "n3");
  assert.equal(turn.pace.busy, true);
  // Wartet nach einer Frist nichts, ruht der Takt, und die nächste beginnt wieder sofort.
  turn = taken(turn.pace);
  assert.equal(turn.item, null);
  assert.deepEqual(turn.pace, idlePace());
  assert.equal(offered(turn.pace, "n4").start, true);
});

test("Web Push braucht die Erlaubnis des Browsers und den Schalter im Profil", () => {
  assert.equal(wantsPush("granted", true), true);
  assert.equal(wantsPush("granted", false), false);
  for (const access of ["default", "denied", "unsupported"]) {
    assert.equal(wantsPush(access, true), false);
  }
});

test("der Schlüssel des Servers kommt als base64url und wird zu Bytes", () => {
  assert.deepEqual([...keyBytes("BAECAw")], [4, 1, 2, 3]);
  // 0xfb 0xff 0xfe: In base64url stehen dafür - und _ statt + und /.
  assert.deepEqual([...keyBytes("-__-")], [0xfb, 0xff, 0xfe]);
  const point = Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 7)]).toString("base64url");
  const bytes = keyBytes(point);
  assert.equal(bytes.length, 65);
  assert.equal(bytes[0], 4);
  assert.equal(bytes[64], 7);
});

test("was kein Schlüssel ist, ergibt keinen", () => {
  for (const key of ["", "BAEC Aw", "BAEC+w", "BAEC/w", "BAECAw==", "A", "ö"]) {
    assert.equal(keyBytes(key), null, JSON.stringify(key));
  }
});

test("ein Abo gilt nur für den Schlüssel, mit dem es angemeldet wurde", () => {
  const key = new Uint8Array([4, 1, 2, 3]);
  assert.equal(sameKey(new Uint8Array([4, 1, 2, 3]).buffer, key), true);
  assert.equal(sameKey(new Uint8Array([4, 1, 2, 4]).buffer, key), false);
  assert.equal(sameKey(new Uint8Array([4, 1, 2]).buffer, key), false);
  assert.equal(sameKey(new Uint8Array([4, 1, 2, 3, 0]).buffer, key), false);
  assert.equal(sameKey(null, key), false);
  assert.equal(sameKey(undefined, key), false);
});

test("eine Benachrichtigung ersetzt die zur selben Nachricht und trägt mit, was ihr Klick öffnet", () => {
  const notification = {
    spaceId: "s1",
    conversationId: "c1",
    messageId: "n1",
    kind: "mention",
    title: "Ada in #general",
    body: "Hallo zusammen",
    permalink: "https://app.example/s/space/c/c1/m/n1",
    createdAt: "2030-03-05T12:00:00Z",
  };
  assert.deepEqual(notificationOptions(notification), {
    body: "Hallo zusammen",
    tag: "n1",
    data: { spaceId: "s1", conversationId: "c1", messageId: "n1", url: "https://app.example/s/space/c/c1/m/n1" },
  });
});

test("vom Service Worker liest die Seite nur die Bitte, eine Nachricht zu öffnen", () => {
  const request = { type: "open", spaceId: "s1", conversationId: "c1", messageId: "n1" };
  assert.deepEqual(parseWorkerRequest({ ...request, url: "https://evil.example/" }), request);
  assert.equal(parseWorkerRequest({ ...request, type: "close" }), null);
  for (const field of ["spaceId", "conversationId", "messageId"]) {
    assert.equal(parseWorkerRequest({ ...request, [field]: undefined }), null);
    assert.equal(parseWorkerRequest({ ...request, [field]: "" }), null);
    assert.equal(parseWorkerRequest({ ...request, [field]: 5 }), null);
  }
  for (const data of [null, undefined, "open", 5, []]) {
    assert.equal(parseWorkerRequest(data), null);
  }
});

test("die Seite öffnet eine Nachricht nur auf das Wort des Service Workers", () => {
  assert.equal(isWorkerGo({ type: "go" }), true);
  for (const data of [null, undefined, "go", {}, { type: "open" }, { able: true }]) {
    assert.equal(isWorkerGo(data), false);
  }
});

test("was ein Lauf der Anmeldung für Web Push tut, folgt aus Browser, Wunsch und Schlüssel", () => {
  const input = { supported: true, wanted: true, unknown: false, serverKey: "BKey" };
  assert.equal(pushStep(input), "join");
  // Ein Browser, der es nicht kann, tut nichts, was immer sonst gilt.
  assert.equal(pushStep({ ...input, supported: false }), "unsupported");
  assert.equal(pushStep({ ...input, supported: false, wanted: false }), "unsupported");
  // Wer nichts will, meldet sich ab: auch ohne Schlüssel und während der Server nicht antwortet.
  for (const serverKey of ["BKey", null, undefined]) {
    assert.equal(pushStep({ ...input, wanted: false, serverKey }), "leave");
    assert.equal(pushStep({ ...input, wanted: false, unknown: true, serverKey }), "leave");
  }
  // Der Schlüssel war nicht zu laden, lädt noch, oder die Umgebung hat keinen.
  assert.equal(pushStep({ ...input, unknown: true, serverKey: undefined }), "failed");
  assert.equal(pushStep({ ...input, serverKey: undefined }), "wait");
  assert.equal(pushStep({ ...input, serverKey: null }), "unavailable");
});
