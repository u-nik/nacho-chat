import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { parse } from "yaml";
import { LIMITS } from "../../src/constants/limits.ts";
import {
  deliveryError,
  deliveryOutcome,
  EVENT_TYPES,
  eventTypesProblem,
  NEW_SUBSCRIPTION,
  subscriptionBody,
  subscriptionDraft,
  subscriptionState,
  subscriptionUpdate,
  subscriptionUrlProblem,
  toggleEventType,
  withSubscription,
} from "../../src/lib/event-subscriptions.ts";

const spec = parse(readFileSync(new URL("../../../server/openapi/openapi.yaml", import.meta.url), "utf8"));

test("the event types are those of the description, in its order", () => {
  assert.deepEqual(EVENT_TYPES, spec.components.schemas.EventType.enum);
});

test("the address of a subscription is checked like that of a command, with its own limit", () => {
  assert.equal(subscriptionUrlProblem(""), "required");
  assert.equal(subscriptionUrlProblem("https://bots.example.com/events"), null);
  assert.equal(subscriptionUrlProblem("http://bots.example.com:8080/events?x=1"), null);
  assert.equal(subscriptionUrlProblem("ftp://bots.example.com/events"), "invalid");
  assert.equal(subscriptionUrlProblem("https://user:pass@bots.example.com/events"), "invalid");
  assert.equal(subscriptionUrlProblem("https://bots.example.com/events#top"), "invalid");
  const long = `https://bots.example.com/${"a".repeat(LIMITS.eventSubscriptionUrlLength)}`;
  assert.equal(subscriptionUrlProblem(long), "too_long");
});

test("a subscription chooses at least one type, kept in the order of the description", () => {
  assert.equal(eventTypesProblem([]), "required");
  assert.equal(eventTypesProblem(["bot.mentioned"]), null);
  const chosen = toggleEventType(toggleEventType(["bot.mentioned"], "message.created", true), "reaction.added", true);
  assert.deepEqual(chosen, ["message.created", "reaction.added", "bot.mentioned"]);
  assert.deepEqual(toggleEventType(chosen, "message.created", false), ["reaction.added", "bot.mentioned"]);
  // A type a newer server knows stays, so that an old tab does not take it away.
  assert.deepEqual(toggleEventType(["future.type", "bot.added"], "member.left", true), [
    "bot.added",
    "member.left",
    "future.type",
  ]);
});

test("a new subscription hears of mentions; only what changed goes to the server", () => {
  assert.deepEqual(subscriptionDraft(NEW_SUBSCRIPTION), { url: "", eventTypes: ["bot.mentioned"] });
  assert.deepEqual(subscriptionBody({ url: "  https://bots.example.com/e ", eventTypes: ["bot.added"] }), {
    url: "https://bots.example.com/e",
    eventTypes: ["bot.added"],
  });
  assert.deepEqual(subscriptionUpdate({}), {});
  assert.deepEqual(subscriptionUpdate({ url: " https://x.example.com " }), { url: "https://x.example.com" });
  assert.deepEqual(subscriptionUpdate({ eventTypes: ["member.left"] }), { eventTypes: ["member.left"] });
});

test("a state or an outcome this client does not know yet counts as unknown", () => {
  for (const state of ["active", "paused", "disabled", "off"]) {
    assert.equal(subscriptionState({ state }), state);
  }
  assert.equal(subscriptionState({ state: "archived" }), "unknown");
  for (const state of ["pending", "delivered", "failed", "dropped"]) {
    assert.equal(deliveryOutcome({ state }), state);
  }
  assert.equal(deliveryOutcome({ state: "bounced" }), "unknown");
  assert.equal(deliveryError({ error: null }), null);
  assert.equal(deliveryError({ error: "timeout" }), "timeout");
  assert.equal(deliveryError({ error: "dns" }), "unknown");
});

test("a saved subscription takes its place in the list, the oldest first", () => {
  const first = { id: "b", createdAt: "2026-12-01T10:00:00Z", url: "https://one.example.com" };
  const second = { id: "a", createdAt: "2026-12-02T10:00:00Z", url: "https://two.example.com" };
  const changed = { ...first, url: "https://moved.example.com" };
  assert.deepEqual(withSubscription([first, second], changed), [changed, second]);
  const third = { id: "c", createdAt: "2026-12-02T10:00:00Z", url: "https://three.example.com" };
  assert.deepEqual(
    withSubscription([first, second], third).map((entry) => entry.id),
    ["b", "a", "c"],
  );
});
