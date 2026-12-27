import assert from "node:assert/strict";
import test from "node:test";
import { LIMITS } from "../../src/constants/limits.ts";
import {
  archiveProblem,
  chosenChannels,
  filterImportChannels,
  importedName,
  importNameProblems,
  isImportMoving,
  isImportOpen,
  leftOutOf,
  refusedNames,
  UNTOUCHED,
  withChosen,
  withName,
} from "../../src/lib/imports.ts";

const channels = [
  { id: "C1", sourceName: "general", name: "general-slack" },
  { id: "C2", sourceName: "ideas", name: "ideas" },
  { id: "C3", sourceName: "old-stuff", name: "old-stuff" },
];

const contents = {
  channels: 3,
  messages: 12,
  members: 1,
  standIns: 2,
  files: 0,
  leftOut: 4,
  unreadable: 0,
  workspaceEmoji: 1,
  privateConversations: 0,
};

test("an import that has not ended keeps the Space from beginning another one", () => {
  for (const status of ["uploading", "checking", "ready", "importing", "cancelling"]) {
    assert.equal(isImportOpen(status), true, status);
  }
  for (const status of ["done", "cancelled", "failed"]) {
    assert.equal(isImportOpen(status), false, status);
  }
});

test("the page asks again only while the server works on the import", () => {
  const moving = ["uploading", "checking", "ready", "importing", "cancelling", "done", "cancelled", "failed"].filter(
    isImportMoving,
  );
  assert.deepEqual(moving, ["checking", "importing", "cancelling"]);
});

test("a chosen file is refused for its name or size before it is uploaded", () => {
  assert.equal(archiveProblem("Team export.zip", 1), null);
  assert.equal(archiveProblem("EXPORT.ZIP", LIMITS.importSize), null);
  assert.equal(archiveProblem("export.json", 10), "not_zip");
  assert.equal(archiveProblem("export.zip", 0), "empty");
  assert.equal(archiveProblem("export.zip", LIMITS.importSize + 1), "too_large");
});

test("what stays behind is named only if there is any of it", () => {
  assert.deepEqual(leftOutOf(contents), [
    { kind: "workspaceEmoji", count: 1 },
    { kind: "leftOut", count: 4 },
  ]);
  assert.deepEqual(leftOutOf({ ...contents, workspaceEmoji: 0, leftOut: 0 }), []);
});

test("untouched, every channel comes along under the name the server proposes", () => {
  assert.deepEqual(chosenChannels(channels, UNTOUCHED), [
    { id: "C1", name: "general-slack" },
    { id: "C2", name: "ideas" },
    { id: "C3", name: "old-stuff" },
  ]);
});

test("channels can be left out, taken back and renamed", () => {
  let draft = withChosen(UNTOUCHED, ["C2", "C3"], false);
  draft = withChosen(draft, ["C3"], true);
  draft = withName(draft, channels[0], " from-slack ");
  assert.deepEqual(chosenChannels(channels, draft), [
    { id: "C1", name: "from-slack" },
    { id: "C3", name: "old-stuff" },
  ]);
  assert.equal(importedName(channels[0], draft), " from-slack ");
  // Back at the start, nothing is left to lose.
  draft = withName(withChosen(draft, ["C2"], true), channels[0], "general-slack");
  assert.equal(draft.skipped.size, 0);
  assert.equal(draft.names.size, 0);
  assert.equal(UNTOUCHED.skipped.size, 0);
});

test("a name follows the rules of a channel's name, and the second of two equal ones is taken", () => {
  const problems = importNameProblems([
    { id: "C1", name: "" },
    { id: "C2", name: "Loud Name" },
    { id: "C3", name: "a".repeat(LIMITS.channelNameLength + 1) },
    { id: "C4", name: "ideas" },
    { id: "C5", name: "ideas" },
    { id: "C6", name: "fine" },
  ]);
  assert.deepEqual(Object.fromEntries(problems), { C1: "required", C2: "invalid", C3: "too_long", C5: "taken" });
});

test("the names the server refuses are those of the choice it was sent", () => {
  const sent = [
    { id: "C2", name: "ideas" },
    { id: "C3", name: "old-stuff" },
  ];
  const problems = refusedNames(
    [
      { field: "channels.1.name", code: "taken" },
      { field: "channels.0.name", code: "something_new" },
      { field: "channels.7.name", code: "taken" },
      { field: "channels", code: "too_long" },
    ],
    sent,
  );
  assert.deepEqual(Object.fromEntries(problems), { C3: "taken", C2: "invalid" });
});

test("the filter finds a channel by its name in the workspace and by the one it gets", () => {
  const draft = withName(UNTOUCHED, channels[2], "archive");
  const found = (text) => filterImportChannels(channels, text, draft).map((channel) => channel.id);
  assert.deepEqual(found("  "), ["C1", "C2", "C3"]);
  assert.deepEqual(found("#General"), ["C1"]);
  assert.deepEqual(found("old"), ["C3"]);
  assert.deepEqual(found("arch"), ["C3"]);
  assert.deepEqual(found("nothing"), []);
});
