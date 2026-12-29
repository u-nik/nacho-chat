import assert from "node:assert/strict";
import test from "node:test";
import { channelTabs } from "../../src/lib/channel-dialog.ts";
import { standing } from "./support/standing.mjs";

const CHANNEL = { kind: "public", membership: { lastReadSeq: 0 }, archivedAt: null, postingRestricted: false };
const EVERYBODY = ["info", "members", "settings"];

test("whoever is in a channel sees its workflows, and whoever manages bots its webhooks", () => {
  assert.deepEqual(channelTabs(standing("owner", {}), CHANNEL), [...EVERYBODY, "workflows", "webhooks"]);
  assert.deepEqual(channelTabs(standing("member", {}), CHANNEL), [...EVERYBODY, "workflows"]);
  assert.deepEqual(channelTabs(standing("guest", {}), CHANNEL), EVERYBODY);
});

test("whoever manages a channel without being in it sees no workflows there", () => {
  assert.deepEqual(channelTabs(standing("admin", {}), { ...CHANNEL, membership: null }), [...EVERYBODY, "webhooks"]);
});
