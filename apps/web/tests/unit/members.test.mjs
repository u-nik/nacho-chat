import assert from "node:assert/strict";
import test from "node:test";
import {
  externalSpaceOf,
  revokesInvitationsAtFirst,
  showsMember,
  withConsequence,
  withMember,
  withoutBots,
} from "../../src/lib/members.ts";

function ref(id, name, avatarUrl = null) {
  return { id, name, avatarUrl, status: "active" };
}

function message(id, author, overrides = {}) {
  return {
    id,
    conversationId: "c1",
    author,
    mentions: [],
    thread: null,
    ...overrides,
  };
}

// A history as the cache holds it: pages of a slice that grows in both directions.
function history(...messages) {
  return { pages: [{ items: messages, nextCursor: null }], pageParams: [{}] };
}

const BOB = {
  id: "m2",
  name: "Robert",
  displayName: "",
  avatarUrl: "/api/v1/spaces/s1/members/m2/avatar?v=p2",
  spaceAvatar: false,
};

test("finds the member as author, mention, thread participant, list entry and participant of a direct message", () => {
  const ada = ref("m1", "Ada");
  const bob = ref("m2", "Bob");
  assert.ok(showsMember(history(message("n1", bob)), "m2"));
  assert.ok(showsMember(history(message("n1", ada, { mentions: [bob] })), "m2"));
  const thread = { replyCount: 1, lastReplySeq: 2, lastReplyAt: "2030-03-05T12:00:00Z", participants: [bob] };
  assert.ok(showsMember(history(message("n1", ada, { thread })), "m2"));
  assert.ok(showsMember({ pages: [{ items: [{ ...bob, role: "member", displayName: "" }] }] }, "m2"));
  assert.ok(showsMember({ items: [{ id: "c1", name: "", participants: [ada, bob] }] }, "m2"));
  assert.equal(showsMember(history(message("n1", ada)), "m2"), false);
  assert.equal(showsMember(undefined, "m2"), false);
});

test("an ID alone is not the member: messages, conversations and accounts carry other IDs, and no picture", () => {
  assert.equal(showsMember({ id: "m2", name: "general" }, "m2"), false);
  assert.equal(showsMember({ id: "m2", body: "hello" }, "m2"), false);
});

test("replaces name and picture wherever the member appears and keeps everything else", () => {
  const ada = ref("m1", "Ada");
  const bob = ref("m2", "Bob");
  const thread = { replyCount: 1, lastReplySeq: 2, lastReplyAt: "2030-03-05T12:00:00Z", participants: [ada, bob] };
  const first = message("n1", bob);
  const second = message("n2", ada, { mentions: [bob], thread });
  const cached = history(first, second);
  const next = withMember(cached, BOB);
  const renamed = { ...bob, name: "Robert", avatarUrl: BOB.avatarUrl };
  assert.deepEqual(
    next,
    history(
      message("n1", renamed),
      message("n2", ada, { mentions: [renamed], thread: { ...thread, participants: [ada, renamed] } }),
    ),
  );
  assert.equal(next.pageParams, cached.pageParams, "what does not show the member stays the same object");
  assert.equal(next.pages[0].items[1].author, ada);
  assert.equal(next.pages[0].items[1].thread.participants[0], ada);
});

test("a Member gets the display name as well, a MemberRef does not get one", () => {
  const member = { id: "m2", role: "member", status: "active", name: "Bob", displayName: "Bob", avatarUrl: null };
  assert.deepEqual(withMember({ items: [member] }, { ...BOB, name: "Bobby", displayName: "Bobby" }), {
    items: [{ ...member, name: "Bobby", displayName: "Bobby", avatarUrl: BOB.avatarUrl }],
  });
  const reference = ref("m2", "Bob");
  const next = withMember([reference], { ...BOB, displayName: "Bobby" });
  assert.equal("displayName" in next[0], false);
});

test("the mark of a guest follows the role where a reference carries it", () => {
  const author = { ...ref("m2", "Bob"), guest: false };
  const cached = history(message("n1", author));
  // Bob became a guest: the message shows the mark from now on.
  const marked = withMember(cached, { ...BOB, name: "Bob", avatarUrl: null, role: "guest" });
  assert.equal(marked.pages[0].items[0].author.guest, true);
  // A look without the role (from somewhere that does not say it) leaves the mark as it was.
  assert.equal(withMember(marked, { ...BOB, name: "Bob", avatarUrl: null }), marked);
  // A reference of a server that does not mark guests gets no mark either.
  const plain = history(message("n1", ref("m2", "Bob")));
  assert.equal(withMember(plain, { ...BOB, name: "Bob", avatarUrl: null, role: "guest" }), plain);
});

test("a Member also learns whether the picture is one of their own in the Space, a MemberRef does not", () => {
  const member = { id: "m2", role: "member", status: "active", name: "Robert", displayName: "", spaceAvatar: false };
  const own = { ...BOB, avatarUrl: "/api/v1/spaces/s1/members/m2/avatar?v=p3", spaceAvatar: true };
  const cached = { pages: [{ items: [{ ...member, avatarUrl: BOB.avatarUrl }] }] };
  assert.deepEqual(withMember(cached, own), {
    pages: [{ items: [{ ...member, avatarUrl: own.avatarUrl, spaceAvatar: true }] }],
  });
  const next = withMember([ref("m2", "Robert", BOB.avatarUrl)], own);
  assert.deepEqual(next, [ref("m2", "Robert", own.avatarUrl)]);
  // Back to the picture of the account: the flag goes along, even where the address alone would not show it.
  const shown = { items: [{ ...member, avatarUrl: BOB.avatarUrl, spaceAvatar: true }] };
  assert.deepEqual(withMember(shown, BOB), { items: [{ ...member, avatarUrl: BOB.avatarUrl, spaceAvatar: false }] });
});

test("the status of the member comes, changes and goes wherever the member appears", () => {
  const look = { ...BOB, name: "Bob", avatarUrl: null };
  const cached = history(message("n1", ref("m2", "Bob"), { mentions: [ref("m1", "Ada")] }));
  const vacation = { emoji: "🌴", text: "On vacation", expiresAt: null };
  const shown = withMember(cached, { ...look, customStatus: vacation });
  assert.deepEqual(shown.pages[0].items[0].author, { ...ref("m2", "Bob"), customStatus: vacation });
  assert.equal("customStatus" in shown.pages[0].items[0].mentions[0], false);
  // The same status from another answer changes nothing.
  assert.equal(withMember(shown, { ...look, customStatus: { ...vacation } }), shown);
  const longer = { ...vacation, expiresAt: "2030-03-06T00:00:00Z" };
  assert.deepEqual(withMember(shown, { ...look, customStatus: longer }).pages[0].items[0].author.customStatus, longer);
  assert.equal(withMember(shown, look).pages[0].items[0].author.customStatus, undefined);
});

test("without a change, the data stays the same object, so that nothing renders anew", () => {
  const cached = history(message("n1", ref("m2", "Robert", BOB.avatarUrl)), message("n2", ref("m1", "Ada")));
  assert.equal(withMember(cached, BOB), cached);
  const other = history(message("n1", ref("m1", "Ada")));
  assert.equal(withMember(other, BOB), other);
  assert.equal(withMember(undefined, BOB), undefined);
});

test("a picture taken away is taken away everywhere", () => {
  const cached = { items: [{ id: "c1", name: "", participants: [ref("m2", "Robert", "/old")] }] };
  assert.deepEqual(withMember(cached, { ...BOB, avatarUrl: null }), {
    items: [{ id: "c1", name: "", participants: [ref("m2", "Robert", null)] }],
  });
});

const deletes = ({ count }) => `This also deletes ${count} private channels.`;

test("a confirmation names the private channels that go along", () => {
  assert.equal(withConsequence("Remove?", 2, deletes), "Remove? This also deletes 2 private channels.");
});

test("without private channels or without a number, the confirmation stays as it is", () => {
  assert.equal(withConsequence("Remove?", 0, deletes), "Remove?");
  assert.equal(withConsequence("Remove?", undefined, deletes), "Remove?");
});

test("the offer to revoke the invitations of somebody who is removed starts out checked if they managed the Space", () => {
  assert.equal(revokesInvitationsAtFirst(["space.manage"]), true);
  assert.equal(revokesInvitationsAtFirst(["members.manage", "members.invite"]), true);
  assert.equal(revokesInvitationsAtFirst(["members.invite", "guests.manage"]), false);
  assert.equal(revokesInvitationsAtFirst([]), false);
  // What a role of the Space that is not loaded allows, nobody can say.
  assert.equal(revokesInvitationsAtFirst(null), false);
});

test("somebody of another space carries the name of their space; everybody of this one none", () => {
  assert.equal(externalSpaceOf({ kind: "external", externalSpace: "Acme" }), "Acme");
  // A server that leaves the name out still marks them as one of another space.
  assert.equal(externalSpaceOf({ kind: "external", externalSpace: null }), "");
  assert.equal(externalSpaceOf({ kind: "external" }), "");
  for (const kind of ["person", "bot", undefined]) {
    assert.equal(externalSpaceOf({ kind, externalSpace: "Acme" }), null, String(kind));
  }
});

test("a page of the member list goes without the bots a pod of the previous release still names", () => {
  const ada = { id: "m1", name: "Ada", kind: "person" };
  const tim = { id: "m2", name: "Tim", kind: "external" };
  const page = { items: [ada, { id: "b1", name: "Deploy", kind: "bot" }, tim], nextCursor: "next" };
  assert.deepEqual(withoutBots(page), { items: [ada, tim], nextCursor: "next" });
  // Only bots: the page is empty, and its cursor still leads on.
  assert.deepEqual(withoutBots({ items: [{ id: "b1", name: "Deploy", kind: "bot" }], nextCursor: "next" }), {
    items: [],
    nextCursor: "next",
  });
  const people = { items: [ada, tim], nextCursor: null };
  assert.equal(withoutBots(people), people);
});
