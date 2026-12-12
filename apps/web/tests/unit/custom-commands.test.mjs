import assert from "node:assert/strict";
import test from "node:test";
import { LIMITS } from "../../src/constants/limits.ts";
import {
  commandBody,
  commandBotProblem,
  commandDescriptionProblem,
  commandDraft,
  commandNameProblem,
  commandPause,
  commandUpdate,
  commandUrlProblem,
  commandUsage,
  commandUsageProblem,
  NEW_BOT,
} from "../../src/lib/custom-commands.ts";

const COMMAND = {
  name: "deploy",
  usageHint: "[service]",
  description: "Deploys",
  url: "https://ci.example.com/x",
  mentions: true,
};

test("the name of a command takes lower-case letters, digits, - and _ and is checked in any case", () => {
  assert.equal(commandNameProblem(""), "required");
  assert.equal(commandNameProblem("deploy"), null);
  assert.equal(commandNameProblem("Deploy-Now_2"), null);
  assert.equal(commandNameProblem("9lives"), null);
  assert.equal(commandNameProblem("-deploy"), "invalid");
  assert.equal(commandNameProblem("_deploy"), "invalid");
  assert.equal(commandNameProblem("de ploy"), "invalid");
  assert.equal(commandNameProblem("déploy"), "invalid");
  assert.equal(commandNameProblem("a".repeat(LIMITS.customCommandNameLength)), null);
  assert.equal(commandNameProblem("a".repeat(LIMITS.customCommandNameLength + 1)), "too_long");
});

test("usage hint and description may be empty and have a maximum length", () => {
  assert.equal(commandUsageProblem(""), null);
  assert.equal(commandUsageProblem("x".repeat(LIMITS.customCommandUsageLength)), null);
  assert.equal(commandUsageProblem("x".repeat(LIMITS.customCommandUsageLength + 1)), "too_long");
  assert.equal(commandDescriptionProblem(""), null);
  assert.equal(commandDescriptionProblem("x".repeat(LIMITS.customCommandDescriptionLength + 1)), "too_long");
});

test("a command calls an absolute http or https address without credentials or fragment", () => {
  assert.equal(commandUrlProblem(""), "required");
  assert.equal(commandUrlProblem("https://ci.example.com/hooks/deploy?team=1"), null);
  assert.equal(commandUrlProblem("http://deploy.internal:8080/run"), null);
  assert.equal(commandUrlProblem("ci.example.com/deploy"), "invalid");
  assert.equal(commandUrlProblem("ftp://ci.example.com/deploy"), "invalid");
  assert.equal(commandUrlProblem("https://user:secret@ci.example.com/"), "invalid");
  assert.equal(commandUrlProblem("https://ci.example.com/#part"), "invalid");
  // An empty fragment is none: the server takes it as well.
  assert.equal(commandUrlProblem("https://ci.example.com/#"), null);
  // What the browser repairs but the server does not take.
  assert.equal(commandUrlProblem("https:ci.example.com/x"), "invalid");
  assert.equal(commandUrlProblem("https://ci.example.com\\x"), "invalid");
  assert.equal(commandUrlProblem("HTTPS://ci.example.com/x"), null);
  const long = `https://ci.example.com/${"a".repeat(LIMITS.customCommandUrlLength)}`;
  assert.equal(commandUrlProblem(long), "too_long");
});

test("a new command answers as an existing bot or creates one with a name", () => {
  assert.equal(commandBotProblem({ botId: NEW_BOT, botName: "  " }), "required");
  assert.equal(commandBotProblem({ botId: NEW_BOT, botName: "Deploy bot" }), null);
  assert.equal(commandBotProblem({ botId: "a6f5a8a4-3c31-4f6b-9d36-0d9a51b3a0e8", botName: "" }), null);

  const draft = { ...commandDraft(COMMAND), name: " /Deploy ", usageHint: " [service] ", botName: " Deploy bot " };
  assert.deepEqual(commandBody(draft), {
    bot: { name: "Deploy bot" },
    name: "Deploy",
    usageHint: "[service]",
    description: "Deploys",
    url: "https://ci.example.com/x",
    mentions: true,
  });
  const existing = commandBody({ ...draft, botId: "a6f5a8a4-3c31-4f6b-9d36-0d9a51b3a0e8" });
  assert.equal(existing.botId, "a6f5a8a4-3c31-4f6b-9d36-0d9a51b3a0e8");
  assert.equal("bot" in existing, false);
});

test("a change sends only the fields the person changed", () => {
  assert.deepEqual(commandUpdate({}), {});
  assert.deepEqual(commandUpdate({ name: "/release ", mentions: false }), { name: "release", mentions: false });
  assert.deepEqual(commandUpdate({ usageHint: " ", url: " https://ci.example.com/y " }), {
    usageHint: "",
    url: "https://ci.example.com/y",
  });
});

test("the composer shows a command with its slash and its usage hint", () => {
  assert.equal(commandUsage("Deploy", "[service]"), "/deploy [service]");
  assert.equal(commandUsage("/deploy", "  "), "/deploy");
});

test("a command that does not run says why, and an unknown reason still counts as not running", () => {
  assert.equal(commandPause({ disabledReason: null }), null);
  assert.equal(commandPause({}), null);
  assert.equal(commandPause({ disabledReason: "builtin_name" }), "builtin_name");
  assert.equal(commandPause({ disabledReason: "bot_removed" }), "bot_removed");
  assert.equal(commandPause({ disabledReason: "integrations_off" }), "integrations_off");
  assert.equal(commandPause({ disabledReason: "something_new" }), "unknown");
});
