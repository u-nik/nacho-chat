import assert from "node:assert/strict";
import test from "node:test";
import { LIMITS } from "../../src/constants/limits.ts";
import {
  acceptingSpaces,
  isSharedCopy,
  sharedChannelCreate,
  sharingOffer,
  skippedNames,
} from "../../src/lib/shared-channels.ts";
import { allowed, standing } from "./support/standing.mjs";

const SHARE = { spaceName: "Acme", origin: true, since: "2026-12-01T10:00:00Z" };
const CHANNEL = { kind: "public", isMain: false, archivedAt: null, shared: null };

test("the copy of a shared channel is the one a space got by accepting", () => {
  assert.equal(isSharedCopy({ shared: { ...SHARE, origin: false } }), true);
  assert.equal(isSharedCopy({ shared: SHARE }), false);
  assert.equal(isSharedCopy({ shared: null }), false);
  assert.equal(isSharedCopy({}), false);
});

test("whoever may share channels invites into an ordinary one and ends a shared one", () => {
  for (const role of ["owner", "admin"]) {
    assert.equal(sharingOffer(standing(role), CHANNEL), "invite", role);
    assert.equal(sharingOffer(standing(role), { ...CHANNEL, kind: "private" }), "invite", role);
    assert.equal(sharingOffer(standing(role), { ...CHANNEL, shared: SHARE }), "shared", role);
    assert.equal(
      sharingOffer(standing(role), { ...CHANNEL, kind: "private", shared: { ...SHARE, origin: false } }),
      "shared",
    );
  }
  for (const role of ["member", "guest"]) {
    assert.equal(sharingOffer(standing(role), CHANNEL), "absent", role);
    assert.equal(sharingOffer(standing(role), { ...CHANNEL, shared: SHARE }), "absent", role);
  }
  assert.equal(sharingOffer(allowed(["channels.share"]), CHANNEL), "invite");
  assert.equal(sharingOffer(allowed(["channels.manage"]), CHANNEL), "absent");
});

test("the main channel, an archived or restricted channel and a direct message are not shared", () => {
  assert.equal(sharingOffer(standing("owner"), { ...CHANNEL, isMain: true }), "absent");
  assert.equal(sharingOffer(standing("owner"), { ...CHANNEL, archivedAt: "2026-12-02T00:00:00Z" }), "absent");
  assert.equal(sharingOffer(standing("owner"), { ...CHANNEL, postingRestricted: true }), "absent");
  assert.equal(sharingOffer(standing("owner"), { ...CHANNEL, postingRestricted: false }), "invite");
  assert.equal(sharingOffer(standing("owner"), { ...CHANNEL, kind: "dm" }), "absent");
  // A direct message with somebody of another space is shared, but not managed in a channel's settings.
  assert.equal(sharingOffer(standing("owner"), { ...CHANNEL, kind: "dm", shared: SHARE }), "absent");
});

test("a server of the previous release does not share channels: nothing is offered", () => {
  const { shared, ...older } = CHANNEL;
  assert.equal(sharingOffer(standing("owner"), older), "absent");
});

function space(id, name, role, deletion = null) {
  return { id, name, slug: id, ...standing(role, {}, `m-${id}`), deletion };
}

test("an invitation is accepted in a space where one may share channels and that is in use, by name", () => {
  const spaces = [
    space("s1", "Zeta", "owner"),
    space("s2", "alpha", "admin"),
    space("s3", "Beta", "member"),
    space("s4", "Gamma", "guest"),
    space("s5", "Delta", "owner", { deletedAt: "2026-12-01T00:00:00Z", purgeAt: "2027-01-01T00:00:00Z" }),
    space("s6", "Space 10", "owner"),
    space("s7", "Space 9", "admin"),
    { ...space("s8", "Eta", "member"), ...allowed(["channels.share"]) },
    { ...space("s9", "Theta", "owner"), suspension: { suspendedAt: "2026-12-30T00:00:00Z" } },
  ];
  assert.deepEqual(
    acceptingSpaces(spaces, "en").map((entry) => entry.name),
    ["alpha", "Eta", "Space 9", "Space 10", "Zeta"],
  );
  assert.deepEqual(acceptingSpaces([space("s3", "Beta", "member")], "de"), []);
});

test("accepting sends the name without whitespace at its edges and whom else to add, oneself left out", () => {
  const token = "a".repeat(43);
  assert.deepEqual(sharedChannelCreate(token, "  design  ", ["m2", "m1", "m2", "m3"], "m1"), {
    token,
    name: "design",
    memberIds: ["m2", "m3"],
  });
  const many = Array.from({ length: LIMITS.sharedChannelPeoplePerRequest + 5 }, (_, index) => `m${index + 10}`);
  assert.equal(sharedChannelCreate(token, "x", many, "m1").memberIds.length, LIMITS.sharedChannelPeoplePerRequest);
});

test("who was left out is named by the names the form knows; whoever it does not know is dropped", () => {
  const chosen = [
    { id: "m2", name: "Ben" },
    { id: "m3", name: "Cy" },
  ];
  assert.deepEqual(skippedNames(["m3", "m9", "m2"], chosen), ["Cy", "Ben"]);
  assert.deepEqual(skippedNames([], chosen), []);
});
