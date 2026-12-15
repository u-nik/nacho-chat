import assert from "node:assert/strict";
import test from "node:test";
import { INVITATION_TOKEN_LENGTH } from "../../src/constants/limits.ts";
import {
  calendarDay,
  emailInvitation,
  guestChannelChoices,
  guestLastDay,
  guestUntilProblem,
  isInvitationToken,
  storedAsAsked,
} from "../../src/lib/invitations.ts";

test("a full-length token of URL-safe characters is valid", () => {
  assert.equal(isInvitationToken("A".repeat(INVITATION_TOKEN_LENGTH)), true);
  assert.equal(isInvitationToken(`aZ09_-${"x".repeat(INVITATION_TOKEN_LENGTH - 6)}`), true);
});

test("a truncated, extended or tampered link is not valid", () => {
  assert.equal(isInvitationToken(""), false);
  assert.equal(isInvitationToken("A".repeat(INVITATION_TOKEN_LENGTH - 1)), false);
  assert.equal(isInvitationToken("A".repeat(INVITATION_TOKEN_LENGTH + 1)), false);
  assert.equal(isInvitationToken(`${"A".repeat(INVITATION_TOKEN_LENGTH - 1)}/`), false);
  assert.equal(isInvitationToken(`${"A".repeat(INVITATION_TOKEN_LENGTH - 1)}\n`), false);
  assert.equal(isInvitationToken(`${"A".repeat(INVITATION_TOKEN_LENGTH - 1)}.`), false);
});

function channel(id, name, overrides = {}) {
  return { id, name, kind: "public", isMain: false, archivedAt: null, ...overrides };
}

test("a guest is invited into channels the inviting person sees, never into the main channel or an archived one", () => {
  const own = [
    channel("c1", "allgemein", { isMain: true }),
    channel("c2", "team", { kind: "private" }),
    channel("d1", "", { kind: "dm" }),
    channel("c3", "alt", { archivedAt: "2026-01-01T00:00:00Z" }),
  ];
  // The directory lists no private channel: "team" comes only from the person's own list.
  const browsed = [channel("c1", "allgemein", { isMain: true }), channel("c4", "Projekt")];
  assert.deepEqual(
    guestChannelChoices(own, browsed, "", "de").map((entry) => entry.id),
    ["c4", "c2"],
  );
  // The search narrows by part of the name, regardless of case, as the server does.
  assert.deepEqual(
    guestChannelChoices(own, browsed, " PRO ", "de").map((entry) => entry.id),
    ["c4"],
  );
  assert.deepEqual(guestChannelChoices([], [], "", "de"), []);
});

test("the end of a guest is the start of the day after the chosen one, and it must lie ahead", () => {
  const now = new Date(2026, 11, 10, 15, 30);
  assert.equal(guestUntilProblem("", now), null);
  // The chosen day counts in full: today still works.
  assert.equal(guestUntilProblem("2026-12-10", now), null);
  assert.equal(guestUntilProblem("2027-01-31", now), null);
  assert.equal(guestUntilProblem("2026-12-09", now), "invalid");
  // The last day of a month that has it counts as any other day.
  assert.equal(guestUntilProblem("2027-02-28", now), null);
  // A day that the calendar does not have is invalid, also one that would lie ahead.
  assert.equal(guestUntilProblem("2027-02-31", now), "invalid");
  assert.equal(guestUntilProblem("2027-13-01", now), "invalid");
  assert.equal(guestUntilProblem("0002-01-01", now), "invalid");
});

test("a day in the calendar is written as a date field holds it", () => {
  assert.equal(calendarDay(new Date(2026, 0, 5, 23, 59)), "2026-01-05");
  assert.equal(calendarDay(new Date(2026, 11, 31)), "2026-12-31");
  // The day itself passes the check that a guest's end lies ahead.
  assert.equal(guestUntilProblem(calendarDay(new Date(2026, 11, 10)), new Date(2026, 11, 10, 23, 59)), null);
});

test("the last day of a guest is shown as the day before the end", () => {
  const end = new Date(2026, 11, 21).toISOString();
  const last = new Date(guestLastDay(end));
  assert.deepEqual([last.getFullYear(), last.getMonth(), last.getDate()], [2026, 11, 20]);
  // An end in the middle of a day still has that day as the last one.
  const noon = new Date(2026, 11, 21, 12).toISOString();
  assert.equal(new Date(guestLastDay(noon)).getDate(), 21);
  assert.equal(guestLastDay("kein Datum"), "kein Datum");
});

test("a member invitation stays as it was; a guest one names channels and, if chosen, the end", () => {
  const draft = { email: "gil@example.com", role: "member", channelIds: ["c4"], until: "2026-12-20" };
  assert.deepEqual(emailInvitation(draft), { kind: "email", email: "gil@example.com" });
  assert.deepEqual(emailInvitation({ ...draft, role: "guest", until: "" }), {
    kind: "email",
    email: "gil@example.com",
    role: "guest",
    channelIds: ["c4"],
  });
  assert.deepEqual(emailInvitation({ ...draft, role: "guest" }), {
    kind: "email",
    email: "gil@example.com",
    role: "guest",
    channelIds: ["c4"],
    guestUntil: new Date(2026, 11, 21).toISOString(),
  });
});

test("a guest invitation a server of the previous release stored as one for a member is not what was asked for", () => {
  const guest = { kind: "email", email: "gil@example.com", role: "guest", channelIds: ["c1"] };
  assert.equal(storedAsAsked(guest, { role: "guest" }), true);
  // Such a server ignores the role: it answers without one, or with the role it gave.
  assert.equal(storedAsAsked(guest, {}), false);
  assert.equal(storedAsAsked(guest, { role: "member" }), false);
  // A member invitation is what it was before guests, whatever the answer names.
  const member = { kind: "email", email: "ben@example.com" };
  assert.equal(storedAsAsked(member, {}), true);
  assert.equal(storedAsAsked(member, { role: "member" }), true);
  assert.equal(storedAsAsked({ ...member, role: "member" }, {}), true);
});
