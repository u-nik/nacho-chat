import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { parse } from "yaml";
import { DEFAULT_SCOPES, SCOPES, TOKEN_LIFETIMES } from "../../src/constants/bots.ts";
import {
  botBody,
  botDescriptionProblem,
  botDraft,
  botNameProblem,
  botUpdate,
  toggleScope,
  tokenBody,
  tokenDraftChanged,
  tokenExpired,
  tokenNameProblem,
} from "../../src/lib/bots.ts";

const spec = parse(readFileSync(new URL("../../../server/openapi/openapi.yaml", import.meta.url), "utf8"));

test("the form offers every scope of the contract, in its order", () => {
  assert.deepEqual([...SCOPES], spec.components.schemas.Scope.enum);
  for (const scope of DEFAULT_SCOPES) {
    assert.ok(SCOPES.includes(scope), scope);
  }
});

test("a bot's name is required and counted in characters, the description is optional", () => {
  assert.equal(botNameProblem(""), "required");
  assert.equal(botNameProblem("Deploy"), null);
  assert.equal(botNameProblem("🤖".repeat(80)), null);
  assert.equal(botNameProblem("a".repeat(81)), "too_long");
  assert.equal(botDescriptionProblem(""), null);
  assert.equal(botDescriptionProblem("a".repeat(250)), null);
  assert.equal(botDescriptionProblem("a".repeat(251)), "too_long");
  assert.equal(tokenNameProblem(""), "required");
  assert.equal(tokenNameProblem("a".repeat(81)), "too_long");
});

test("a bot's form starts from the bot and sends its fields without the space around them", () => {
  assert.deepEqual(botDraft({ etag: '"1"', name: "Deploy", description: "Ships" }), {
    name: "Deploy",
    description: "Ships",
  });
  assert.deepEqual(botBody({ name: "  Deploy ", description: " Ships what is merged  " }), {
    name: "Deploy",
    description: "Ships what is merged",
  });
});

test("a token goes out with its scopes in the order of the contract and an expiry from now", () => {
  const now = new Date("2030-01-01T00:00:00Z");
  assert.deepEqual(tokenBody({ name: " ci ", scopes: ["messages:write", "spaces:read"], lifetime: 30 }, now), {
    name: "ci",
    scopes: ["spaces:read", "messages:write"],
    expiresAt: "2030-01-31T00:00:00.000Z",
  });
  assert.equal(tokenBody({ name: "ci", scopes: ["messages:read"], lifetime: null }, now).expiresAt, null);
  assert.ok(TOKEN_LIFETIMES.includes(null));
});

test("the token form counts as changed with a name, other scopes or another lifetime", () => {
  const start = { name: "", scopes: ["messages:write"], lifetime: 90 };
  assert.equal(tokenDraftChanged({ ...start }, start), false);
  assert.equal(tokenDraftChanged({ ...start, name: "ci" }, start), true);
  assert.equal(tokenDraftChanged({ ...start, scopes: ["messages:write", "messages:read"] }, start), true);
  assert.equal(tokenDraftChanged({ ...start, scopes: ["messages:read"] }, start), true);
  assert.equal(tokenDraftChanged({ ...start, lifetime: null }, start), true);
});

test("a scope is toggled without touching the others", () => {
  assert.deepEqual(toggleScope(["messages:read"], "messages:write"), ["messages:read", "messages:write"]);
  assert.deepEqual(toggleScope(["messages:read", "messages:write"], "messages:read"), ["messages:write"]);
});

test("a token has expired once its expiry has passed; one without expiry never does", () => {
  const now = new Date("2030-01-01T12:00:00Z");
  assert.equal(tokenExpired({ expiresAt: null }, now), false);
  assert.equal(tokenExpired({ expiresAt: "2030-01-01T12:00:01Z" }, now), false);
  assert.equal(tokenExpired({ expiresAt: "2030-01-01T12:00:00Z" }, now), true);
});

test("a change of a bot sends only the fields the person changed", () => {
  assert.deepEqual(botUpdate({}), {});
  assert.deepEqual(botUpdate({ description: " Ships " }), { description: "Ships" });
  assert.deepEqual(botUpdate({ name: "Deployer ", description: "" }), { name: "Deployer", description: "" });
});
