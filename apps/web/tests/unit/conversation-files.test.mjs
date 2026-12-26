import assert from "node:assert/strict";
import test from "node:test";
import { endMoved, fileKind, withMessageFiles } from "../../src/lib/conversation-files.ts";

const ADA = { id: "m-ada", name: "Ada", avatarUrl: null, status: "active" };

function file(id, overrides = {}) {
  return {
    id,
    name: `${id}.pdf`,
    size: 10,
    mediaType: "application/pdf",
    status: "released",
    unscanned: false,
    url: `/files/${id}`,
    image: null,
    thumbnail: null,
    createdAt: "2030-03-05T12:20:00Z",
    ...overrides,
  };
}

function message(id, attachments, overrides = {}) {
  return {
    id,
    threadRootId: null,
    author: ADA,
    createdAt: "2030-03-05T12:20:00Z",
    deletedAt: null,
    attachments,
    ...overrides,
  };
}

function entry(messageId, attachment) {
  return { file: attachment, messageId, threadRootId: null, author: ADA, sentAt: "2030-03-05T12:20:00Z" };
}

function list(...pages) {
  return {
    pages: pages.map(({ items, more = false }) => ({ items, nextCursor: more ? "next" : null })),
    pageParams: [],
  };
}

const shown = (result) => result.pages.map((page) => page.items.map((item) => item.file.id).join(" ")).join(" | ");

test("images are what the server recognized as an image, whatever the name says", () => {
  assert.equal(fileKind({ mediaType: "image/png" }), "image");
  assert.equal(fileKind({ mediaType: "application/octet-stream" }), "other");
});

test("the files of a new message come first, in the order they have on it", () => {
  const before = list({ items: [entry("n2", file("old"))] });
  const after = withMessageFiles(before, {}, message("n3", [file("one"), file("two")], { threadRootId: "n1" }));
  assert.equal(shown(after), "one two old");
  assert.equal(after.pages[0].items[0].threadRootId, "n1");
  assert.equal(after.pages[0].items[0].author, ADA);
});

test("a file that is still checked or was blocked is not listed; cleared, it is", () => {
  const before = list({ items: [entry("n2", file("old"))] });
  for (const status of ["uploading", "scanning", "blocked"]) {
    assert.equal(withMessageFiles(before, {}, message("n3", [file("one", { status, url: null })])), before, status);
  }
  assert.equal(shown(withMessageFiles(before, {}, message("n3", [file("one")]))), "one old");
});

test("the files of a forwarded message are listed once they are copied, stay when it changes and go with the original", () => {
  const forwarding = (...attachments) => message("n3", [], { forwarded: { attachments } });
  const before = list({ items: [entry("n2", file("old"))] });
  assert.equal(withMessageFiles(before, {}, forwarding(file("one", { status: "uploading", url: null }))), before);
  const copied = withMessageFiles(before, {}, forwarding(file("one")));
  assert.equal(shown(copied), "one old");
  // A reaction or an edit of the comment brings the whole message again.
  assert.equal(withMessageFiles(copied, {}, forwarding(file("one"))), copied);
  assert.equal(shown(withMessageFiles(copied, {}, forwarding())), "old");
});

test("a file taken off its message leaves the list, and all of them with a deleted message", () => {
  const before = list({ items: [entry("n3", file("one")), entry("n3", file("two")), entry("n2", file("old"))] });
  assert.equal(shown(withMessageFiles(before, {}, message("n3", [file("two")]))), "two old");
  const deleted = message("n3", [], { deletedAt: "2030-03-05T13:00:00Z" });
  assert.equal(shown(withMessageFiles(before, {}, deleted)), "old");
});

test("a change that does not touch the files leaves the list the same object", () => {
  const before = list({ items: [entry("n3", file("one"))] });
  assert.equal(withMessageFiles(before, {}, message("n3", [file("one")], { body: "Neu" })), before);
  assert.equal(withMessageFiles(before, {}, message("n9", [])), before);
  assert.equal(withMessageFiles(undefined, {}, message("n9", [file("one")])), undefined);
});

test("a file cleared late goes where its message stands, on whichever page that is", () => {
  const before = list(
    { items: [entry("n9", file("nine")), entry("n7", file("seven"))], more: true },
    { items: [entry("n5", file("five"))], more: true },
  );
  assert.equal(shown(withMessageFiles(before, {}, message("n8", [file("eight")]))), "nine eight seven | five");
  assert.equal(shown(withMessageFiles(before, {}, message("n6", [file("six")]))), "nine seven | six five");
  // Older than what is loaded: the next page brings it, where it is not listed twice.
  assert.equal(withMessageFiles(before, {}, message("n4", [file("four")])), before);
  // At the end of the list there is no further page to bring it.
  const complete = list({ items: [entry("n9", file("nine"))] });
  assert.equal(shown(withMessageFiles(complete, {}, message("n4", [file("four")]))), "nine four");
  assert.equal(shown(withMessageFiles(list({ items: [] }), {}, message("n4", [file("four")]))), "four");
});

test("a message that the loaded pages end in keeps the files listed so far; the next page brings the others", () => {
  const one = file("one");
  const two = file("two");
  const three = file("three");
  const before = list({ items: [entry("n9", file("nine")), entry("n5", one), entry("n5", two)], more: true });
  // A reaction, an edit or a reply changes nothing in its files.
  assert.equal(withMessageFiles(before, {}, message("n5", [one, two, three])), before);
  assert.equal(shown(withMessageFiles(before, {}, message("n5", [two, three]))), "nine two");
  assert.equal(shown(withMessageFiles(before, {}, message("n5", [one, three]))), "nine one");
  assert.equal(shown(withMessageFiles(before, {}, message("n5", [three]))), "nine");
  // A file cleared late, before one that is listed, is behind no page.
  assert.equal(shown(withMessageFiles(before, {}, message("n5", [one, file("late"), two]))), "nine one late two");
  assert.equal(shown(withMessageFiles(before, {}, message("n5", [], { deletedAt: "2030-03-05T13:00:00Z" }))), "nine");
});

test("the end of the loaded pages moves only when the file goes that the next page starts behind", () => {
  const items = [entry("n9", file("nine")), entry("n5", file("five"))];
  const before = list({ items, more: true });
  const without = (id) => withMessageFiles(before, {}, message(id, [], { deletedAt: "2030-03-05T13:00:00Z" }));
  assert.equal(endMoved(before, without("n5")), true);
  assert.equal(endMoved(before, without("n9")), false);
  assert.equal(endMoved(before, withMessageFiles(before, {}, message("n7", [file("seven")]))), false);
  // Without a further page, nothing can get lost.
  const complete = list({ items });
  assert.equal(endMoved(complete, withMessageFiles(complete, {}, message("n5", []))), false);
});

test("a list of images, of other files or of a name takes only what it shows", () => {
  const image = file("photo", { name: "Grüße.PNG", mediaType: "image/png" });
  const both = message("n3", [image, file("report")]);
  const empty = list({ items: [] });
  assert.equal(shown(withMessageFiles(empty, { kind: "image" }, both)), "photo");
  assert.equal(shown(withMessageFiles(empty, { kind: "other" }, both)), "report");
  assert.equal(shown(withMessageFiles(empty, { query: "grü" }, both)), "photo");
  // macOS writes the umlaut as a letter and its dots.
  assert.equal(shown(withMessageFiles(empty, { query: "GRU\u0308SSE".replace("SS", "ß") }, both)), "photo");
  assert.equal(withMessageFiles(empty, { kind: "image", query: "report" }, both), empty);
});
