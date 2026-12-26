import assert from "node:assert/strict";
import test from "node:test";
import { checkRemark, domainStanding, uncheckedSince, withDomain, withoutDomain } from "../../src/lib/domains.ts";

const SINCE = "2026-12-01T00:00:00Z";
const domain = (overrides = {}) => ({
  id: "d1",
  domain: "example.com",
  state: "proven",
  lastSeenAt: "2026-11-30T00:00:00Z",
  missingSince: null,
  ...overrides,
});

test("a proven domain whose record is missing stands apart; the others stand as the server says", () => {
  assert.equal(domainStanding(domain({ state: "pending" })), "pending");
  assert.equal(domainStanding(domain()), "proven");
  assert.equal(domainStanding(domain({ missingSince: SINCE })), "missing");
  // A lapsed domain keeps when its record went missing.
  assert.equal(domainStanding(domain({ state: "lapsed", missingSince: SINCE })), "lapsed");
});

test("the remark is about the domain that was checked last, and only where something is left to say", () => {
  const pending = domain({ state: "pending", lastSeenAt: null });
  assert.equal(checkRemark(pending, undefined), null);
  assert.equal(checkRemark(pending, { result: "missing", domain: pending }), "missing");
  assert.equal(checkRemark(pending, { result: "no_answer", domain: pending }), "no_answer");
  assert.equal(checkRemark(pending, { result: "missing", domain: domain({ id: "d2" }) }), null);
  assert.equal(checkRemark(domain(), { result: "found", domain: domain() }), null);
  const missing = domain({ missingSince: SINCE });
  assert.equal(checkRemark(missing, { result: "missing", domain: missing }), "missing");
  assert.equal(checkRemark(domain(), { result: "no_answer", domain: domain() }), "no_answer");
  // Another owner's check found the record while this one was out.
  assert.equal(checkRemark(domain(), { result: "missing", domain: domain() }), null);
});

test("a remark ends as soon as the domain has changed since the check", () => {
  // Found since by another owner: proven for the first time, back again, or seen once more.
  assert.equal(
    checkRemark(domain(), { result: "missing", domain: domain({ state: "pending", lastSeenAt: null }) }),
    null,
  );
  assert.equal(checkRemark(domain(), { result: "missing", domain: domain({ missingSince: SINCE }) }), null);
  assert.equal(checkRemark(domain({ lastSeenAt: SINCE }), { result: "no_answer", domain: domain() }), null);
  // Missing or lapsed since: how the domain stands says it.
  assert.equal(checkRemark(domain({ missingSince: SINCE }), { result: "no_answer", domain: domain() }), null);
  assert.equal(checkRemark(domain({ state: "lapsed" }), { result: "no_answer", domain: domain() }), null);
});

test("a proven domain whose record nobody has found for more than two days says since when", () => {
  const seen = "2026-11-30T00:00:00Z";
  const later = (hours) => Date.parse(seen) + hours * 60 * 60 * 1000;
  assert.equal(uncheckedSince(domain(), later(25)), null);
  assert.equal(uncheckedSince(domain(), later(48)), null);
  assert.equal(uncheckedSince(domain(), later(49)), seen);
  // These say for themselves that the record is not there.
  for (const other of [{ missingSince: SINCE }, { state: "lapsed" }, { state: "pending", lastSeenAt: null }]) {
    assert.equal(uncheckedSince(domain(other), later(49)), null);
  }
});

test("a changed domain keeps its place in the list, a new one goes to the end, a removed one is gone", () => {
  const list = { items: [domain(), domain({ id: "d2", domain: "example.org" })] };
  const lapsed = domain({ state: "lapsed" });
  assert.deepEqual(withDomain(list, lapsed).items, [lapsed, list.items[1]]);
  const added = domain({ id: "d3", domain: "example.net" });
  assert.deepEqual(withDomain(list, added).items, [...list.items, added]);
  assert.deepEqual(withoutDomain(list, "d1").items, [list.items[1]]);
  assert.deepEqual(withoutDomain(list, "d9"), list);
  assert.equal(withDomain(undefined, added), undefined);
  assert.equal(withoutDomain(undefined, "d1"), undefined);
});
