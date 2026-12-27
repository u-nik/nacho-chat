import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import {
  curlCall,
  curlExample,
  EMPTY_WEBHOOK_DRAFT,
  NEW_BOT,
  webhookBody,
  webhookDraftChanged,
  webhookNameProblem,
  webhookPause,
  webhookRights,
  webhookState,
} from "../../src/lib/webhooks.ts";
import { allowed, standing } from "./support/standing.mjs";

const PUBLIC = { kind: "public", membership: { lastReadSeq: 0 }, archivedAt: null };
const ALLOWED = { membersMayManageBots: true };

test("whoever may manage bots sees the webhooks of a channel and creates one where they may add others", () => {
  assert.deepEqual(webhookRights(standing("owner", {}), PUBLIC), { manage: true, reissue: true, create: true });
  assert.deepEqual(webhookRights(standing("admin", {}), { ...PUBLIC, membership: null }), {
    manage: true,
    reissue: true,
    create: true,
  });
  assert.deepEqual(webhookRights(standing("member", {}), PUBLIC), { manage: false, reissue: false, create: false });
  // A pod of the previous release does not name the setting: then only owners and admins.
  assert.deepEqual(webhookRights(standing("member", { membersMayManageBots: false }), PUBLIC), {
    manage: false,
    reissue: false,
    create: false,
  });
  assert.deepEqual(webhookRights(standing("member", ALLOWED), PUBLIC), { manage: true, reissue: true, create: true });
  // A member who is not in a public channel cannot add anybody to it.
  assert.deepEqual(webhookRights(standing("member", ALLOWED), { ...PUBLIC, membership: null }), {
    manage: true,
    reissue: true,
    create: false,
  });
  // Managing the space does not open a private channel.
  const outsideSecret = { kind: "private", membership: null, archivedAt: null };
  assert.deepEqual(webhookRights(standing("admin", {}), outsideSecret), { manage: true, reissue: true, create: false });
});

test("an archived channel takes no new webhook, and a direct message has none", () => {
  assert.deepEqual(webhookRights(standing("owner", {}), { ...PUBLIC, archivedAt: "2030-01-01T00:00:00Z" }), {
    manage: true,
    reissue: true,
    create: false,
  });
  assert.deepEqual(webhookRights(standing("owner", {}), { kind: "dm", membership: {}, archivedAt: null }), {
    manage: false,
    reissue: false,
    create: false,
  });
});

test("where only certain people may post, only they create a webhook or give one a new address", () => {
  const reads = { ...PUBLIC, membership: { lastReadSeq: 0, canPost: false } };
  assert.deepEqual(webhookRights(standing("member", ALLOWED), reads), { manage: true, reissue: false, create: false });
  const posts = { ...PUBLIC, membership: { lastReadSeq: 0, canPost: true } };
  assert.deepEqual(webhookRights(standing("member", ALLOWED), posts), { manage: true, reissue: true, create: true });
  // From outside nobody is named: only managing channels helps.
  const outside = { ...PUBLIC, membership: null, postingRestricted: true };
  assert.deepEqual(webhookRights(standing("member", ALLOWED), outside), {
    manage: true,
    reissue: false,
    create: false,
  });
  assert.deepEqual(webhookRights(standing("admin", {}), outside), { manage: true, reissue: true, create: true });
  const both = allowed(["integrations.manage", "channels.manage"]);
  assert.deepEqual(webhookRights(both, outside), { manage: true, reissue: true, create: true });
  assert.deepEqual(webhookRights(allowed(["integrations.manage"]), outside), {
    manage: true,
    reissue: false,
    create: false,
  });
});

test("a webhook is revoked for good, and inactive while it posts nothing", () => {
  const bot = { id: "b1", kind: "bot", name: "Alerts", avatarUrl: null, status: "active" };
  const open = { archivedAt: null };
  assert.equal(webhookState({ active: true, revokedAt: null, bot }, open), "active");
  assert.equal(webhookState({ active: false, revokedAt: null, bot }, open), "inactive");
  assert.equal(webhookState({ active: false, revokedAt: "2030-01-01T00:00:00Z", bot }, open), "revoked");
  // The channel, which the page keeps current, decides over a list loaded before it was archived.
  assert.equal(
    webhookState({ active: true, revokedAt: null, bot }, { archivedAt: "2030-01-01T00:00:00Z" }),
    "inactive",
  );
});

test("an inactive webhook names why: its bot removed, its channel archived, or its bot out of the channel", () => {
  const bot = { id: "b1", kind: "bot", name: "Alerts", avatarUrl: null, status: "active" };
  const open = { archivedAt: null };
  const archived = { archivedAt: "2030-01-01T00:00:00Z" };
  const inactive = { active: false, revokedAt: null, bot };
  assert.equal(webhookPause({ ...inactive, active: true }, open), null);
  assert.equal(webhookPause({ ...inactive, revokedAt: "2030-01-01T00:00:00Z" }, archived), null);
  assert.equal(webhookPause({ ...inactive, bot: { ...bot, status: "removed" } }, archived), "botRemoved");
  assert.equal(webhookPause({ ...inactive, active: true, bot: { ...bot, status: "removed" } }, open), "botRemoved");
  assert.equal(webhookPause(inactive, archived), "archived");
  assert.equal(webhookPause({ ...inactive, active: true }, archived), "archived");
  assert.equal(webhookPause(inactive, open), "botAway");
});

test("a new webhook takes a new bot by its name or an existing one by its ID", () => {
  assert.equal(webhookDraftChanged(EMPTY_WEBHOOK_DRAFT), false);
  assert.equal(webhookNameProblem(EMPTY_WEBHOOK_DRAFT), "required");
  const named = { ...EMPTY_WEBHOOK_DRAFT, name: "  Alerts  " };
  assert.equal(webhookDraftChanged(named), true);
  assert.equal(webhookNameProblem(named), null);
  assert.deepEqual(webhookBody(named), { bot: { name: "Alerts" }, mentionChannel: false });
  assert.equal(webhookNameProblem({ ...named, name: "x".repeat(81) }), "too_long");

  const existing = { botId: "0190aaaa-0000-7000-8000-000000000009", name: "", mentionChannel: true };
  assert.equal(existing.botId === NEW_BOT, false);
  assert.equal(webhookNameProblem(existing), null);
  assert.deepEqual(webhookBody(existing), { botId: existing.botId, mentionChannel: true });
});

test("the example call is one a shell runs as it reads", () => {
  const url = "https://chat.example/hooks/0190aaaa-0000-7000-8000-000000000001/nacho_secret";
  const example = curlExample(url, "It's done");
  assert.match(example, /^curl -X POST/);
  // A stand-in for curl prints the arguments the shell hands over, one per line.
  const args = execFileSync("sh", ["-c", `curl() { printf '%s\\n' "$@"; }\n${example}`], { encoding: "utf8" });
  assert.deepEqual(args.trimEnd().split("\n"), [
    "-X",
    "POST",
    "-H",
    "Content-Type: application/json",
    "-d",
    JSON.stringify({ text: "It's done" }),
    url,
  ]);
});

test("the call of a workflow's address sends its variables as one object, as the shell reads it", () => {
  const url = "https://chat.example/hooks/workflows/0190aaaa-0000-7000-8000-000000000001/nacho_secret";
  const body = { who: "o'brien@example.com", note: "It's done" };
  const example = curlCall(url, body);
  const args = execFileSync("sh", ["-c", `curl() { printf '%s\\n' "$@"; }\n${example}`], { encoding: "utf8" });
  assert.deepEqual(args.trimEnd().split("\n"), [
    "-X",
    "POST",
    "-H",
    "Content-Type: application/json",
    "-d",
    JSON.stringify(body),
    url,
  ]);
  assert.equal(curlExample(url, "Hallo"), curlCall(url, { text: "Hallo" }));
});
