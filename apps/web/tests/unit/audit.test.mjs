import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { parse } from "yaml";
import { AUDIT_ACTIONS, AUDIT_GROUPS } from "../../src/constants/audit.ts";
import {
  actionChoice,
  actionsOfChoice,
  auditAddress,
  auditFilterCount,
  auditLink,
  auditRequest,
  auditSentence,
} from "../../src/lib/audit.ts";
import { formatList } from "../../src/lib/format.ts";
import { textAt } from "../../src/lib/texts.ts";
import { messages as de } from "../../src/messages/generated/de.ts";
import { messages as en } from "../../src/messages/generated/en.ts";

const spec = parse(readFileSync(new URL("../../../server/openapi/openapi.yaml", import.meta.url), "utf8"));
const ACTIONS = spec.components.schemas.AuditAction.enum;
const CATALOGS = { de, en };

// What a sentence needs from a catalog, as the log puts it together.
function words(messages) {
  const texts = messages.audit;
  return {
    system: texts.system,
    operator: texts.operator,
    deletedAccount: messages.members.deletedAccount,
    directConversation: texts.directConversation,
    roles: messages.roles,
    fields: texts.fields,
    permissions: messages.permissions.texts,
    applicationWithHost: texts.applicationWithHost,
    list: (items) => formatList(messages === de ? "de" : "en", items),
    date: (iso) => iso.slice(0, 10),
    actions: texts.actions,
    unknown: texts.unknown,
  };
}

const ADA = { type: "member", id: "0190aaaa-0000-7000-8000-000000000001", name: "Ada" };
const BEN = { type: "member", id: "0190aaaa-0000-7000-8000-000000000002", name: "Ben" };

function event(action, overrides = {}) {
  return {
    id: "0190bbbb-0000-7000-8000-000000000001",
    action,
    actor: ADA,
    target: null,
    data: {},
    related: [],
    createdAt: "2026-12-10T12:00:00Z",
    ...overrides,
  };
}

test("every action of the API description has a sentence and a name in both catalogs", () => {
  for (const [language, messages] of Object.entries(CATALOGS)) {
    for (const texts of [messages.audit.actions, messages.audit.filters.actions]) {
      const known = Object.entries(texts).flatMap(([about, group]) =>
        Object.keys(group).map((key) => `${about}.${key}`),
      );
      assert.deepEqual(known.sort(), [...ACTIONS].sort(), language);
    }
    for (const action of ACTIONS) {
      assert.equal(typeof textAt(messages.audit.filters.actions, action), "string", `${language} ${action}`);
      const sentence = auditSentence(event(action, { target: BEN }), words(messages));
      assert.equal(typeof sentence, "string", `${language} ${action}`);
      assert.notEqual(sentence, "", `${language} ${action}`);
    }
  }
});

test("every action is in exactly one group of the filter", () => {
  assert.deepEqual([...AUDIT_ACTIONS].sort(), [...ACTIONS].sort());
  assert.equal(new Set(AUDIT_ACTIONS).size, AUDIT_ACTIONS.length);
  for (const messages of Object.values(CATALOGS)) {
    assert.deepEqual(Object.keys(messages.audit.filters.groups), Object.keys(AUDIT_GROUPS));
    assert.deepEqual(Object.keys(messages.audit.filters.wholeGroup), Object.keys(AUDIT_GROUPS));
  }
});

test("a role change names who, whom and both roles", () => {
  const change = event("member.role_changed", { target: BEN, data: { from: "member", to: "admin" } });
  assert.equal(auditSentence(change, words(en)), "Ada changed Ben’s role from Member to Admin");
  assert.equal(auditSentence(change, words(de)), "Ada hat die Rolle von Ben von „Mitglied“ auf „Admin“ geändert");
});

test("a role of the Space goes by the name it had at the time", () => {
  const ROLE = { type: "role", id: "0190eeee-0000-7000-8000-000000000001", name: "Host" };
  const given = event("member.role_changed", {
    target: BEN,
    data: { from: "member", to: "member", fromRole: "Helper", toRole: "Moderator" },
  });
  assert.equal(auditSentence(given, words(en)), "Ada changed Ben’s role from Helper to Moderator");
  const taken = event("member.role_changed", {
    target: BEN,
    data: { from: "member", to: "admin", fromRole: "Moderator" },
  });
  assert.equal(auditSentence(taken, words(de)), "Ada hat die Rolle von Ben von „Moderator“ auf „Admin“ geändert");
  const made = event("role.created", { target: ROLE, data: { name: "Moderator", permissions: [] } });
  assert.equal(auditSentence(made, words(en)), "Ada created the role Moderator");
  const changed = event("role.updated", { target: ROLE, data: { name: "Host", changed: ["name", "permissions"] } });
  assert.equal(auditSentence(changed, words(en)), "Ada changed the role Host: name and permissions");
  // Which permissions, by the names the editor gives them.
  const switched = event("role.updated", {
    target: ROLE,
    data: {
      name: "Host",
      changed: ["permissions"],
      added: ["channels.manage", "messages.moderate"],
      removed: ["members.invite"],
    },
  });
  assert.equal(
    auditSentence(switched, words(en)),
    "Ada changed the role Host: permissions (new: Manage channels and Delete messages of others; no longer: Invite members)",
  );
  const widened = event("role.updated", {
    target: ROLE,
    data: { name: "Host", changed: ["permissions"], added: ["channels.manage"], removed: [] },
  });
  assert.equal(
    auditSentence(widened, words(de)),
    `Ada hat die Rolle „Host“ geändert: Rechte (neu: ${de.permissions.texts.channels.manage.label})`,
  );
  const gone = (members) => event("role.deleted", { target: { ...ROLE, name: null }, data: { name: "Host", members } });
  assert.equal(auditSentence(gone(0), words(en)), "Ada deleted the role Host");
  assert.equal(auditSentence(gone(1), words(en)), "Ada deleted the role Host, which 1 member had");
  assert.equal(auditSentence(gone(1), words(de)), "Ada hat die Rolle „Host“ gelöscht, die für 1 Mitglied galt");
});

test("what a platform admin did is the operator's, without a name", () => {
  const byOperator = { actor: null, data: { byOperator: true } };
  assert.equal(
    auditSentence(event("space.suspended", byOperator), words(en)),
    "The operator of this installation suspended the space",
  );
  assert.equal(
    auditSentence(event("space.unsuspended", byOperator), words(de)),
    "Der Betreiber dieser Installation hat die Sperre des Space aufgehoben",
  );
  assert.equal(
    auditSentence(event("space.deleted", byOperator), words(en)),
    "The operator of this installation deleted the space",
  );
  // An owner still appears by name, and the system as itself.
  assert.equal(auditSentence(event("space.deleted"), words(en)), "Ada deleted the space");
  assert.equal(auditSentence(event("space.deleted", { actor: null }), words(en)), "The system deleted the space");
});

test("the system, a deleted account and what is gone appear as such", () => {
  const texts = words(en);
  const blocked = event("file.blocked", {
    actor: null,
    target: { type: "file", id: "0190cccc-0000-7000-8000-000000000001", name: "eicar.com" },
    data: { signature: "Eicar-Signature" },
  });
  assert.equal(auditSentence(blocked, texts), "The virus scan blocked the file eicar.com: Eicar-Signature");
  const left = event("member.left", {
    actor: { ...BEN, name: "" },
    target: { ...BEN, name: "" },
    data: { role: "member", reason: "account_deleted" },
  });
  assert.equal(auditSentence(left, texts), "Deleted user left the space because the account was deleted");
  // A private channel the owner does not belong to, or one that is gone: by its ID.
  const hidden = { type: "conversation", id: "0190dddd-0000-7000-8000-000000000001", name: null };
  assert.equal(
    auditSentence(event("channel.deleted", { target: hidden }), texts),
    `Ada deleted the channel ${hidden.id}`,
  );
  // The cleanup of private channels says why the channel went.
  assert.equal(
    auditSentence(event("channel.deleted", { target: hidden, data: { reason: "orphaned" } }), texts),
    `Ada deleted the private channel ${hidden.id}, which had no active person left`,
  );
  const removed = event("member.removed", { target: { ...BEN, name: null }, data: { role: "member" } });
  assert.equal(auditSentence(removed, texts), `Ada removed ${BEN.id} from the space`);
  // A role of the Space went with the membership: the entry names it as it was called then.
  const moderator = { target: BEN, data: { role: "member", roleName: "Moderator" } };
  assert.equal(
    auditSentence(event("member.removed", moderator), texts),
    "Ada removed Ben with the role Moderator from the space",
  );
  assert.equal(
    auditSentence(event("member.left", moderator), words(de)),
    "Ben mit der Rolle „Moderator“ hat den Space verlassen",
  );
});

test("a change of the retention names both periods, for what, and the day it applies from", () => {
  const space = event("space.retention_changed", {
    data: { of: "directMessages", days: 90, daysBefore: null, from: "2026-12-17T12:00:00Z" },
  });
  assert.equal(
    auditSentence(space, words(en)),
    "Ada changed the retention of direct messages from forever to 90 days, from 2026-12-17 on",
  );
  assert.equal(
    auditSentence(space, words(de)),
    "Ada hat die Aufbewahrung von Direktnachrichten von unbegrenzt auf 90 Tage geändert, gültig ab 2026-12-17",
  );
  const channel = { type: "conversation", id: "0190dddd-0000-7000-8000-000000000002", name: "general" };
  const own = event("channel.retention_changed", { target: channel, data: { own: true, days: null, daysBefore: 1 } });
  assert.equal(auditSentence(own, words(en)), "Ada changed the retention of #general from 1 day to forever");
  const back = event("channel.retention_changed", { target: channel, data: { own: false, daysBefore: 30 } });
  assert.equal(
    auditSentence(back, words(en)),
    "Ada changed the retention of #general from 30 days to that of the space",
  );
});

test("what the data names comes from the related objects", () => {
  const texts = words(en);
  const channel = { type: "conversation", id: "0190dddd-0000-7000-8000-000000000002", name: "general" };
  const deleted = event("message.deleted", {
    target: { type: "message", id: "0190eeee-0000-7000-8000-000000000001", name: "", conversationId: channel.id },
    data: { author: BEN.id, conversation: channel.id },
    related: [BEN, channel],
  });
  assert.equal(auditSentence(deleted, texts), "Ada deleted a message by Ben in #general");
  const direct = { ...channel, name: "" };
  assert.equal(
    auditSentence({ ...deleted, related: [BEN, direct] }, texts),
    "Ada deleted a message by Ben in a direct message",
  );
  const removed = event("message.file_removed", {
    target: { type: "message", id: "0190eeee-0000-7000-8000-000000000001", name: "", conversationId: channel.id },
    data: { author: BEN.id, conversation: channel.id, file: "0190ffff-0000-7000-8000-000000000001", name: "plan.pdf" },
    related: [BEN, channel],
  });
  assert.equal(auditSentence(removed, texts), "Ada removed the file plan.pdf from a message by Ben in #general");
  const added = event("channel.member_added", { target: channel, data: { member: BEN.id }, related: [BEN] });
  assert.equal(auditSentence(added, texts), "Ada added Ben to #general");
  const all = event("channel.member_added", { target: channel, data: { all: true, count: 3 } });
  assert.equal(auditSentence(all, texts), "Ada added 3 members of the space to #general");
  const named = { target: channel, data: { member: BEN.id }, related: [BEN] };
  assert.equal(
    auditSentence(event("channel.poster_added", named), texts),
    "Ada added Ben to those who may post in #general",
  );
  assert.equal(
    auditSentence(event("channel.poster_removed", named), words(de)),
    "Ada hat Ben von denen entfernt, die in #general schreiben dürfen",
  );
});

test("a user group goes by its handle; what is gone by its ID", () => {
  const texts = words(en);
  const design = { type: "group", id: "0190cccc-0000-7000-8000-000000000003", name: "design" };
  assert.equal(auditSentence(event("group.created", { target: design }), texts), "Ada created the group @design");
  const added = event("group.member_added", { target: design, data: { member: BEN.id }, related: [BEN] });
  assert.equal(auditSentence(added, texts), "Ada added Ben to the group @design");
  const updated = event("group.updated", { target: design, data: { changed: ["handle", "name"] } });
  assert.equal(auditSentence(updated, texts), "Ada changed the group @design: handle and name");
  const gone = { ...design, name: null };
  assert.equal(auditSentence(event("group.deleted", { target: gone }), texts), `Ada deleted the group ${design.id}`);
  assert.equal(auditLink(event("group.created", { target: design })), null);
});

test("a token goes by its name and names its bot; a bot's picture is a changed field", () => {
  const texts = words(en);
  const deploy = { type: "member", id: "0190aaaa-0000-7000-8000-000000000009", name: "Deploy" };
  const ci = { type: "token", id: "0190cccc-0000-7000-8000-000000000004", name: "ci" };
  const created = event("token.created", {
    target: ci,
    data: { bot: deploy.id, scopes: ["messages:write"] },
    related: [deploy],
  });
  assert.equal(auditSentence(created, texts), "Ada created the token “ci” for Deploy");
  assert.equal(auditSentence(created, words(de)), "Ada hat das Token „ci“ für Deploy erstellt");
  // A removed bot and an unknown token still appear, by their IDs.
  const revoked = event("token.revoked", { target: { ...ci, name: null }, data: { bot: deploy.id }, related: [] });
  assert.equal(auditSentence(revoked, texts), `Ada revoked the token “${ci.id}” of ${deploy.id}`);
  const updated = event("bot.updated", { target: deploy, data: { changed: ["name", "picture"] } });
  assert.equal(auditSentence(updated, texts), "Ada changed the bot Deploy: name and picture");
  assert.equal(auditLink(created), null);
});

test("a webhook goes by its channel and names its bot, never its address", () => {
  const texts = words(en);
  const ops = { type: "conversation", id: "0190cccc-0000-7000-8000-000000000005", name: "ops" };
  const alerts = { type: "member", id: "0190aaaa-0000-7000-8000-000000000010", name: "Alerts" };
  const data = { webhook: "0190cccc-0000-7000-8000-000000000006", bot: alerts.id };
  const created = event("webhook.created", {
    target: ops,
    data: { ...data, mentionChannel: false },
    related: [alerts],
  });
  assert.equal(auditSentence(created, texts), "Ada created a webhook in #ops that posts as Alerts");
  assert.equal(auditSentence(created, words(de)), "Ada hat in #ops einen Webhook angelegt, der als Alerts schreibt");
  const reissued = event("webhook.reissued", { target: ops, data, related: [alerts] });
  assert.equal(auditSentence(reissued, texts), "Ada replaced the address of the webhook of Alerts in #ops");
  // A deleted channel and a removed bot still appear, by their IDs.
  const revoked = event("webhook.revoked", { target: { ...ops, name: null }, data, related: [] });
  assert.equal(auditSentence(revoked, texts), `Ada revoked the webhook of ${alerts.id} in ${ops.id}`);
  assert.deepEqual(auditLink(created), { kind: "channel", conversationId: ops.id });
});

test("a custom command goes by its bot and its name, never its address", () => {
  const texts = words(en);
  const deployer = { type: "member", id: "0190aaaa-0000-7000-8000-000000000011", name: "Deployer" };
  const data = { command: "0190cccc-0000-7000-8000-000000000007", name: "deploy" };
  const created = event("command.created", { target: deployer, data });
  assert.equal(auditSentence(created, texts), "Ada created the command /deploy, which answers as Deployer");
  assert.equal(auditSentence(created, words(de)), "Ada hat den Command /deploy angelegt, der als Deployer antwortet");
  const updated = event("command.updated", { target: deployer, data: { ...data, changed: ["url", "mentions"] } });
  assert.equal(auditSentence(updated, texts), "Ada changed the command /deploy: address and mentions as IDs");
  const removed = event("command.removed", { target: { ...deployer, name: null }, data });
  assert.equal(auditSentence(removed, words(de)), "Ada hat den Command /deploy entfernt");
  assert.equal(auditLink(created), null);
});

test("a workflow goes by its name, and where it is switched on by the channel", () => {
  const texts = words(en);
  const standup = { type: "workflow", id: "0190dddd-0000-7000-8000-000000000001", name: "Standup" };
  const ops = { type: "conversation", id: "0190cccc-0000-7000-8000-000000000005", name: "ops" };
  const bot = { type: "member", id: "0190aaaa-0000-7000-8000-000000000010", name: "Greeter" };
  const created = event("workflow.created", { target: standup, data: { bot: bot.id }, related: [bot] });
  assert.equal(auditSentence(created, texts), "Ada created the workflow Standup, which acts as Greeter");
  assert.equal(auditSentence(created, words(de)), "Ada hat den Workflow Standup angelegt, der als Greeter handelt");
  // A workflow made from a file, a copy or a template says so; a copy names what it copies.
  const original = { type: "workflow", id: "0190dddd-0000-7000-8000-000000000002", name: "Daily" };
  const imported = event("workflow.created", {
    target: standup,
    data: { bot: bot.id, source: "file" },
    related: [bot],
  });
  assert.equal(auditSentence(imported, texts), "Ada created the workflow Standup from a file, which acts as Greeter");
  const copied = event("workflow.created", {
    target: standup,
    data: { bot: bot.id, source: "copy", workflow: original.id },
    related: [bot, original],
  });
  assert.equal(
    auditSentence(copied, texts),
    "Ada created the workflow Standup as a copy of Daily, which acts as Greeter",
  );
  assert.equal(
    auditSentence(copied, words(de)),
    "Ada hat den Workflow Standup als Kopie von Daily angelegt, der als Greeter handelt",
  );
  const templated = event("workflow.created", {
    target: standup,
    data: { bot: bot.id, source: "template", template: "weekly-check-in" },
    related: [bot],
  });
  assert.equal(
    auditSentence(templated, words(de)),
    "Ada hat den Workflow Standup aus einer Vorlage angelegt, der als Greeter handelt",
  );
  const updated = event("workflow.updated", {
    target: standup,
    data: { changed: ["timeZone", "steps", "mentionChannel"] },
  });
  assert.equal(
    auditSentence(updated, texts),
    "Ada changed the workflow Standup: time zone, steps, and @channel and @here",
  );
  assert.equal(
    auditSentence(updated, words(de)),
    "Ada hat den Workflow Standup geändert: Zeitzone, Schritte und @channel und @here",
  );
  // The system switches a failing workflow off: nobody acted.
  const disabled = event("workflow.disabled", { actor: null, target: standup, data: { reason: "failing" } });
  assert.equal(auditSentence(disabled, texts), "The workflow Standup was switched off because its runs kept failing");
  const data = { workflow: standup.id };
  const activated = event("workflow.activated", { target: ops, data, related: [standup] });
  assert.equal(auditSentence(activated, texts), "Ada switched the workflow Standup on in #ops");
  assert.equal(auditSentence(activated, words(de)), "Ada hat den Workflow Standup in #ops eingeschaltet");
  assert.deepEqual(auditLink(activated), { kind: "channel", conversationId: ops.id });
  // A workflow that is gone for good still appears, by its ID.
  const deactivated = event("workflow.deactivated", { target: ops, data, related: [] });
  assert.equal(auditSentence(deactivated, texts), `Ada switched the workflow ${standup.id} off in #ops`);
  assert.equal(auditLink(created), null);
  // A workflow that starts from a webhook gets an address there; the entry says so, never what the address is.
  const addressed = event("workflow.activated", { target: ops, data: { ...data, address: true }, related: [standup] });
  assert.equal(
    auditSentence(addressed, texts),
    "Ada switched the workflow Standup on in #ops, with an address for calls",
  );
  assert.equal(
    auditSentence(addressed, words(de)),
    "Ada hat den Workflow Standup in #ops eingeschaltet, mit einer Adresse für Aufrufe",
  );
  const reissued = event("workflow.address_reissued", { target: ops, data, related: [standup] });
  assert.equal(auditSentence(reissued, texts), "Ada gave the workflow Standup a new address in #ops");
  assert.equal(auditSentence(reissued, words(de)), "Ada hat dem Workflow Standup in #ops eine neue Adresse gegeben");
  assert.deepEqual(auditLink(reissued), { kind: "channel", conversationId: ops.id });
});

test("changed fields appear as a list in the reader's language", () => {
  const updated = event("space.updated", { data: { changed: ["name", "settings.membersMayInvite"] } });
  assert.equal(auditSentence(updated, words(en)), "Ada changed the settings: name and members may invite");
  assert.equal(
    auditSentence(updated, words(de)),
    "Ada hat die Einstellungen geändert: Name und Mitglieder dürfen einladen",
  );
  const restricted = event("channel.updated", {
    target: { type: "conversation", id: "0190dddd-0000-7000-8000-000000000002", name: "general" },
    data: { changed: ["postingRestricted", "repliesRestricted"] },
  });
  assert.equal(auditSentence(restricted, words(en)), "Ada changed #general: who may post and who may reply in threads");
});

test("invitations: by address while it exists, a link as a link", () => {
  const texts = words(en);
  const email = { type: "invitation", id: "0190ffff-0000-7000-8000-000000000001", name: "ben@example.com" };
  assert.equal(
    auditSentence(event("invitation.created", { target: email, data: { kind: "email" } }), texts),
    "Ada invited ben@example.com by email",
  );
  assert.equal(
    auditSentence(event("invitation.created", { target: { ...email, name: null }, data: { kind: "email" } }), texts),
    "Ada invited somebody by email",
  );
  // Revoking does not record the kind; the invitation still tells it.
  assert.equal(
    auditSentence(event("invitation.revoked", { target: { ...email, name: "" } }), texts),
    "Ada revoked an invitation link",
  );
});

test("an action the client does not know appears by its code", () => {
  assert.equal(auditSentence(event("space.renamed_twice"), words(en)), "Ada: space.renamed_twice");
  assert.equal(
    auditSentence(event("space.renamed_twice", { actor: null }), words(de)),
    "Das System: space.renamed_twice",
  );
});

test("a link only where the target exists and may be seen", () => {
  const channel = { type: "conversation", id: "c1", name: "general" };
  assert.deepEqual(auditLink(event("channel.created", { target: channel })), {
    kind: "channel",
    conversationId: "c1",
  });
  assert.equal(auditLink(event("channel.created", { target: { ...channel, name: null } })), null);
  // A deleted message can no longer be opened; its conversation can.
  assert.deepEqual(
    auditLink(event("message.deleted", { target: { type: "message", id: "m1", name: "", conversationId: "c1" } })),
    { kind: "conversation", conversationId: "c1" },
  );
  assert.equal(auditLink(event("message.deleted", { target: { type: "message", id: "m1", name: null } })), null);
  // A message a file was removed from is still there.
  assert.deepEqual(
    auditLink(event("message.file_removed", { target: { type: "message", id: "m1", name: "", conversationId: "c1" } })),
    { kind: "message", conversationId: "c1", messageId: "m1" },
  );
  assert.deepEqual(
    auditLink(
      event("file.blocked", {
        target: { type: "file", id: "f1", name: "a.pdf", conversationId: "c1", messageId: "m1" },
      }),
    ),
    { kind: "message", conversationId: "c1", messageId: "m1" },
  );
  assert.equal(auditLink(event("file.blocked", { target: { type: "file", id: "f1", name: null } })), null);
  assert.equal(auditLink(event("member.removed", { target: BEN })), null);
  assert.equal(auditLink(event("space.exported", { target: { type: "space", id: "s1", name: "Acme" } })), null);
});

test("the address keeps only what narrows the log", () => {
  assert.deepEqual(
    auditAddress({
      action: ["member.removed", "nonsense", "member.joined", "member.removed"],
      actor: "",
      since: "2026-02-31",
    }),
    { action: ["member.joined", "member.removed"] },
  );
  assert.equal(auditFilterCount({ actor: "a1", until: "2026-12-10" }), 2);
  assert.equal(auditFilterCount({}), 0);
});

test("the request asks for the whole days, until including the last", () => {
  const request = auditRequest({ action: ["member.removed"], actor: "a1", since: "2026-12-01", until: "2026-12-10" });
  assert.deepEqual(request.action, ["member.removed"]);
  assert.equal(request.actor, "a1");
  assert.equal(request.since, new Date(2026, 11, 1).toISOString());
  assert.equal(request.until, new Date(2026, 11, 11).toISOString());
  assert.deepEqual(auditRequest({}), {});
});

test("the action select shows all, a group, one action or a selection of the URL", () => {
  assert.equal(actionChoice(undefined), "");
  assert.equal(actionChoice([...AUDIT_GROUPS.invitations].reverse()), "group:invitations");
  assert.equal(actionChoice(["member.removed"]), "member.removed");
  assert.equal(actionChoice(["member.removed", "space.created"]), "custom");
  assert.deepEqual(actionsOfChoice("group:content", undefined), [
    "message.deleted",
    "message.file_removed",
    "file.blocked",
  ]);
  assert.deepEqual(actionsOfChoice("member.left", ["space.created"]), ["member.left"]);
  assert.deepEqual(actionsOfChoice("custom", ["a", "b"]), ["a", "b"]);
  assert.equal(actionsOfChoice("", ["space.created"]), undefined);
  assert.equal(actionsOfChoice("group:nonsense", undefined), undefined);
});

test("sharing a channel names the other space and which side ended it", () => {
  const general = { type: "conversation", id: "0190cccc-0000-7000-8000-000000000001", name: "general" };
  const shared = (overrides) => event("channel.shared", { target: general, data: { space: "Acme" }, ...overrides });
  assert.equal(auditSentence(shared(), words(en)), "Ada shared #general with the space Acme");
  assert.equal(auditSentence(shared(), words(de)), "Ada hat #general mit dem Space Acme geteilt");
  // In the space that shared it, the system connects the channel once the other space accepted.
  assert.equal(auditSentence(shared({ actor: null }), words(en)), "#general is now shared with the space Acme");
  assert.equal(auditSentence(shared({ actor: null }), words(de)), "#general ist jetzt mit dem Space Acme geteilt");
  const ended = (by) => event("channel.unshared", { target: general, data: { space: "Acme", by } });
  assert.equal(auditSentence(ended("here"), words(en)), "Ada ended sharing #general with the space Acme");
  assert.equal(auditSentence(ended("there"), words(en)), "The space Acme ended sharing #general");
  assert.equal(auditSentence(ended("there"), words(de)), "Der Space Acme hat das Teilen von #general beendet");
  // An entry without the name of the other space names none.
  assert.equal(
    auditSentence(event("channel.unshared", { target: general, data: { by: "there" } }), words(en)),
    "The other space ended sharing #general",
  );
  assert.equal(
    auditSentence(event("channel.share_invited", { target: general }), words(en)),
    "Ada invited another space into #general",
  );
});

test("a connected application appears with its host, its rights and why it ended", () => {
  const data = { member: BEN.id, application: "Assistant", host: "assistant.example", write: true };
  const connected = event("connection.created", { actor: BEN, data, related: [BEN] });
  assert.equal(
    auditSentence(connected, words(en)),
    "Ben connected the application Assistant (assistant.example), to read and write",
  );
  const readOnly = event("connection.created", { data: { ...data, host: "", write: false }, related: [BEN] });
  assert.equal(auditSentence(readOnly, words(en)), "Ben connected the application Assistant, to read only");
  const ended = (reason) =>
    auditSentence(event("connection.ended", { data: { ...data, reason }, related: [BEN] }), words(en));
  assert.equal(
    ended("reused"),
    "The application Assistant (assistant.example) is no longer connected as Ben: one of its codes or tokens was used twice",
  );
  // A reason of a later server.
  assert.equal(ended("something"), "The application Assistant (assistant.example) is no longer connected as Ben");
});

test("both catalogs give a reason for every end the server names", () => {
  const source = readFileSync(new URL("../../../server/internal/audit/audit.go", import.meta.url), "utf8");
  const reasons = [...source.matchAll(/^\tConnection\w+ = "(\w+)"$/gm)].map((match) => match[1]);
  assert.ok(reasons.length >= 4);
  for (const messages of Object.values(CATALOGS)) {
    // The database itself writes "expired" (migration 00055).
    for (const reason of [...reasons, "expired"]) {
      const sentence = auditSentence(
        event("connection.ended", { data: { member: BEN.id, reason }, related: [BEN] }),
        words(messages),
      );
      assert.match(sentence, /: /, reason);
    }
  }
});

test("an import from Slack says how much came, who cancelled it and why it failed", () => {
  const data = { import: "0190cccc-0000-7000-8000-000000000001", channels: 2, messages: 1204 };
  const said = (action, overrides) => auditSentence(event(action, overrides), words(en));
  assert.equal(said("import.started", { data }), "Ada started to import 2 channels from Slack");
  assert.equal(
    said("import.finished", { actor: null, data }),
    "The import from Slack is finished: 2 channels with 1,204 messages",
  );
  assert.equal(
    said("import.finished", { actor: null, data: { ...data, keptForever: true } }),
    "The import from Slack is finished: 2 channels with 1,204 messages, kept forever until an owner sets another period",
  );
  assert.equal(said("import.cancelled", { data }), "Ada cancelled the import from Slack");
  assert.equal(
    said("import.failed", { actor: null, data: { ...data, reason: "expired" } }),
    "The import from Slack failed: it was not finished in time",
  );
  assert.equal(
    said("import.failed", { actor: null, data: { ...data, reason: "error" } }),
    "The import from Slack failed",
  );
});

test("a domain appears by the name the entry keeps, also once it is removed; whoever joined through one is said so", () => {
  const removed = { type: "domain", id: "0190aaaa-0000-7000-8000-00000000000d", name: null };
  const about = (action, overrides = {}) =>
    auditSentence(event(action, { target: removed, data: { domain: "example.com" }, ...overrides }), words(en));
  assert.equal(about("domain.removed"), "Ada removed the domain example.com");
  assert.equal(
    about("domain.lapsed", { actor: null }),
    "The domain example.com lapsed because its record was missing from the DNS",
  );
  const joined = (data) => auditSentence(event("member.joined", { actor: BEN, target: BEN, data }), words(en));
  assert.equal(
    joined({ role: "member", domain: "example.com" }),
    "Ben joined the space through the domain example.com",
  );
  const invitation = "0190aaaa-0000-7000-8000-00000000000e";
  assert.equal(
    joined({ role: "member", invitation, kind: "email" }),
    "Ben joined the space through an invitation by email",
  );
  assert.equal(joined({ role: "member", invitation, kind: "link" }), "Ben joined the space through an invitation link");
  // An entry from before the kind was kept.
  assert.equal(joined({ role: "member", invitation }), "Ben joined the space");
});
