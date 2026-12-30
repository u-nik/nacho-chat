import { AUDIT_ACTIONS, AUDIT_GROUPS, type AuditGroup } from "../constants/audit.ts";
import type { Messages } from "../messages/index.ts";
import type { components } from "./api/schema";
import { dayStart } from "./search.ts";
import { findText, textAt } from "./texts.ts";

type AuditAction = components["schemas"]["AuditAction"];
type AuditEvent = components["schemas"]["AuditEvent"];
type AuditObject = components["schemas"]["AuditObject"];

// The audit log as it appears in the address: which actions, whose, and when. `actor` is a member; `since` and `until`
// are days (YYYY-MM-DD) in the person's calendar, both inclusive, as in the search.
export interface AuditAddress {
  action?: string[] | undefined;
  actor?: string | undefined;
  since?: string | undefined;
  until?: string | undefined;
}

// What the server is asked for it (GET …/audit-events).
export interface AuditRequest {
  action?: AuditAction[];
  actor?: string;
  since?: string;
  until?: string;
}

export function isAuditAction(value: string): value is AuditAction {
  return (AUDIT_ACTIONS as readonly string[]).includes(value);
}

// The address without what says nothing: the actions the client knows, each once and in the order of the filter, and
// only days that exist.
export function auditAddress(address: AuditAddress): AuditAddress {
  const actions = AUDIT_ACTIONS.filter((action) => address.action?.includes(action) === true);
  return {
    ...(actions.length === 0 ? {} : { action: actions }),
    ...(address.actor === undefined || address.actor === "" ? {} : { actor: address.actor }),
    ...(address.since === undefined || dayStart(address.since) === null ? {} : { since: address.since }),
    ...(address.until === undefined || dayStart(address.until) === null ? {} : { until: address.until }),
  };
}

// The request for an address; without filters, the whole log.
export function auditRequest(address: AuditAddress): AuditRequest {
  const clean = auditAddress(address);
  const actions = (clean.action ?? []).filter(isAuditAction);
  const since = clean.since === undefined ? null : dayStart(clean.since);
  // "Until" includes the given day: the limit is the start of the next one.
  const until = clean.until === undefined ? null : dayStart(clean.until, 1);
  return {
    ...(actions.length === 0 ? {} : { action: actions }),
    ...(clean.actor === undefined ? {} : { actor: clean.actor }),
    ...(since === null ? {} : { since: since.toISOString() }),
    ...(until === null ? {} : { until: until.toISOString() }),
  };
}

// How many filters an address sets.
export function auditFilterCount(address: AuditAddress): number {
  return Object.keys(auditAddress(address)).length;
}

// What the select of actions shows for the actions of an address: all of them, a group, one action, or a selection only
// an address can hold.
export type ActionChoice = "" | `group:${AuditGroup}` | AuditAction | "custom";

const GROUP = "group:";

function isGroup(value: string): value is AuditGroup {
  return Object.hasOwn(AUDIT_GROUPS, value);
}

export function actionChoice(actions: readonly string[] | undefined): ActionChoice {
  if (actions === undefined || actions.length === 0) {
    return "";
  }
  for (const [group, members] of Object.entries(AUDIT_GROUPS)) {
    if (isGroup(group) && members.length === actions.length && members.every((action) => actions.includes(action))) {
      return `${GROUP}${group}`;
    }
  }
  const [only] = actions;
  return actions.length === 1 && only !== undefined && isAuditAction(only) ? only : "custom";
}

// The actions a choice of the select stands for; `current` is what the address holds, for the selection only it knows.
export function actionsOfChoice(choice: string, current: readonly string[] | undefined): string[] | undefined {
  if (choice === "custom") {
    return current === undefined ? undefined : [...current];
  }
  if (choice.startsWith(GROUP)) {
    const group = choice.slice(GROUP.length);
    return isGroup(group) ? [...AUDIT_GROUPS[group]] : undefined;
  }
  return isAuditAction(choice) ? [choice] : undefined;
}

// What a sentence of the log is built from, each part as the reader names it.
export interface AuditParts {
  // Whoever acted; "the system" where no member did (`system`), or the operator of the installation.
  actor: string;
  system: boolean;
  // What the action was aimed at: a name, a channel with "#", an address. What is gone or not to be seen appears by its
  // ID (docs/specification.md 3.15).
  target: string;
  // The members and the conversation the data names.
  member: string;
  author: string;
  conversation: string;
  // The address of an invitation by email, as long as the invitation is open.
  invitee: string | null;
  // What kind of invitation (`email`, `link`), also the one somebody joined with, or channel (`public`, `private`).
  kind: string;
  // Roles, as the person's language names them, and those of the Space by the name they had at the time.
  from: string;
  to: string;
  role: string;
  // The name a role of the Space had when it was made, changed or deleted, or when whoever had it left; and how many had it
  // when it was deleted.
  spaceRole: string;
  holders: number;
  // What a changed role of the Space allows from then on and no longer allows, each as a list; empty if nothing.
  added: string;
  removed: string;
  // The fields that changed, as a list in the person's language; empty if the entry names none.
  changed: string;
  reason: string;
  // The active members of the Space were added to a channel at once, this many.
  all: boolean;
  count: number;
  // How much an import from Slack chose or brought: channels, and messages with their replies.
  channels: number;
  messages: number;
  // The channels it brought got “keep forever” as a retention of their own (3.34).
  keptForever: boolean;
  signature: string;
  // The name of a file that was removed from a message.
  fileName: string;
  // The bot whose token an entry is about.
  bot: string;
  // The name of a custom command, without its slash.
  command: string;
  // The workflow that was switched on or off in a channel.
  workflow: string;
  // The name of an emoji of the Space at the time, without its colons.
  emoji: string;
  // The hosts a workflow that was published calls, as a list; empty if it calls none.
  hosts: string;
  // Switching it on there gave it an address for calls (trigger `webhook`).
  address: boolean;
  // The other Space a channel is shared with (3.27), by its name; empty if the entry names none.
  space: string;
  // Which side ended the sharing of a channel: `here` or `there`.
  by: string;
  // Where a workflow came from when it was created: `file`, `copy` (of `workflow`) or `template`; empty for one created
  // empty.
  source: string;
  // The application a member connected, by the name they confirmed, with the host its identity comes from; one the
  // installation names itself has none.
  application: string;
  // The application may write as well as read.
  write: boolean;
  // The retention that was set (3.35): the days, now and before (0: forever), whether for the `channels` or the
  // `directMessages` of the Space or as a channel's own, and the day it applies from; empty if at once.
  period: number;
  periodBefore: number;
  of: string;
  own: boolean;
  appliesFrom: string;
  // The domain of the Space the entry is about, or through which a member joined (3.36); empty if it names none.
  domain: string;
}

// The texts a sentence of the log needs from the person's language.
export interface AuditTexts {
  system: string;
  // A platform admin, who does not appear by name (docs/specification.md 3.37).
  operator: string;
  deletedAccount: string;
  directConversation: string;
  roles: Readonly<Record<string, string>>;
  fields: Messages["audit"]["fields"];
  // What a role allows, by the name of the permission.
  permissions: Messages["permissions"]["texts"];
  applicationWithHost: Messages["audit"]["applicationWithHost"];
  list: (items: readonly string[]) => string;
  date: (iso: string) => string;
  actions: ActionTexts;
  unknown: Messages["audit"]["unknown"];
}

type ActionTexts = Messages["audit"]["actions"];

function text(data: AuditEvent["data"], key: string): string {
  const value = data[key];
  return typeof value === "string" ? value : "";
}

function numberOf(data: AuditEvent["data"], key: string): number {
  const value = data[key];
  return typeof value === "number" ? value : 0;
}

function texts(data: AuditEvent["data"], key: string): string[] {
  const value = data[key];
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function memberName(member: AuditObject | undefined, id: string, words: AuditTexts): string {
  if (member === undefined || member.name === null) {
    return id;
  }
  return member.name === "" ? words.deletedAccount : member.name;
}

function conversationName(conversation: AuditObject | undefined, id: string, words: AuditTexts): string {
  if (conversation === undefined || conversation.name === null) {
    return id;
  }
  return conversation.name === "" ? words.directConversation : `#${conversation.name}`;
}

// The name of an object as a sentence uses it, or its ID if it carries none.
function objectName(object: AuditObject, words: AuditTexts): string {
  switch (object.type) {
    case "member":
      return memberName(object, object.id, words);
    case "conversation":
      return conversationName(object, object.id, words);
    case "group":
      // A group goes by its handle, as a mention names it.
      return object.name === null || object.name === "" ? object.id : `@${object.name}`;
    default:
      return object.name === null || object.name === "" ? object.id : object.name;
  }
}

function roleName(role: string, words: AuditTexts): string {
  return Object.hasOwn(words.roles, role) ? (words.roles[role] ?? role) : role;
}

// The parts of an entry's sentence: names as they are now, from what the entry names.
export function auditParts(event: AuditEvent, words: AuditTexts): AuditParts {
  const { data, target } = event;
  const related = (key: string, type: AuditObject["type"]) => {
    const id = text(data, key);
    return { id, object: event.related.find((object) => object.type === type && object.id === id) };
  };
  const member = related("member", "member");
  const author = related("author", "member");
  const conversation = related("conversation", "conversation");
  const bot = related("bot", "member");
  const workflow = related("workflow", "workflow");
  let kind = text(data, "kind");
  // Revoking does not say which kind of invitation it was; the invitation does as long as it exists.
  if (kind === "" && target?.type === "invitation" && target.name !== null) {
    kind = target.name === "" ? "link" : "email";
  }
  const from = text(data, "from");
  const permissions = (key: string) =>
    words.list(texts(data, key).map((permission) => findText(words.permissions, `${permission}.label`) ?? permission));
  const application = text(data, "application");
  const host = text(data, "host");
  return {
    actor:
      event.actor !== null
        ? memberName(event.actor, event.actor.id, words)
        : data.byOperator === true
          ? words.operator
          : words.system,
    system: event.actor === null,
    target: target === null ? "" : objectName(target, words),
    member: member.id === "" ? "" : memberName(member.object, member.id, words),
    author: author.id === "" ? "" : memberName(author.object, author.id, words),
    conversation: conversation.id === "" ? "" : conversationName(conversation.object, conversation.id, words),
    invitee: target?.type === "invitation" && target.name !== null && target.name !== "" ? target.name : null,
    kind,
    from: text(data, "fromRole") || roleName(from, words),
    to: text(data, "toRole") || roleName(text(data, "to"), words),
    role: roleName(text(data, "role"), words),
    spaceRole: text(data, event.action.startsWith("role.") ? "name" : "roleName"),
    holders: numberOf(data, "members"),
    added: event.action === "role.updated" ? permissions("added") : "",
    removed: event.action === "role.updated" ? permissions("removed") : "",
    changed: words.list(texts(data, "changed").map((field) => findText(words.fields, field) ?? field)),
    reason: text(data, "reason"),
    all: data.all === true,
    count: numberOf(data, "count"),
    channels: numberOf(data, "channels"),
    messages: numberOf(data, "messages"),
    keptForever: data.keptForever === true,
    signature: text(data, "signature"),
    fileName: text(data, "name"),
    bot: bot.id === "" ? "" : memberName(bot.object, bot.id, words),
    command: event.action.startsWith("command.") ? text(data, "name") : "",
    workflow: workflow.object === undefined ? workflow.id : objectName(workflow.object, words),
    emoji: event.action.startsWith("emoji.") ? text(data, "name") : "",
    hosts: words.list(texts(data, "hosts")),
    address: data.address === true,
    space: text(data, "space"),
    by: text(data, "by"),
    source: text(data, "source"),
    application: host === "" ? application : words.applicationWithHost({ application, host }),
    write: data.write === true,
    period: numberOf(data, "days"),
    periodBefore: numberOf(data, "daysBefore"),
    of: text(data, "of"),
    own: data.own === true,
    appliesFrom: event.action.endsWith(".retention_changed") && from !== "" ? words.date(from) : "",
    domain: text(data, "domain"),
  };
}

type Sentence = (parts: AuditParts) => string;

// The sentence with what changed, where the entry names it.
function withFields(texts: { plain: Sentence; fields: Sentence }, parts: AuditParts): string {
  return parts.changed === "" ? texts.plain(parts) : texts.fields(parts);
}

// Whoever is gone, with the role of the Space they had; a role every Space has is not named.
function withRole(texts: { plain: Sentence; withRole: Sentence }, parts: AuditParts): string {
  return parts.spaceRole === "" ? texts.plain(parts) : texts.withRole(parts);
}

function ofInvitation(
  texts: { link: Sentence; email: (parts: AuditParts & { invitee: string }) => string; unnamed: Sentence },
  parts: AuditParts,
): string {
  const { invitee } = parts;
  if (parts.kind === "link") {
    return texts.link(parts);
  }
  return invitee === null ? texts.unnamed(parts) : texts.email({ ...parts, invitee });
}

// The other Space of a shared channel; an entry without its name names none.
function withSpace(texts: { named: Sentence; unnamed: Sentence }, parts: AuditParts): string {
  return parts.space === "" ? texts.unnamed(parts) : texts.named(parts);
}

function fromDay(texts: { now: Sentence; later: Sentence }, parts: AuditParts): string {
  return parts.appliesFrom === "" ? texts.now(parts) : texts.later(parts);
}

function ofRole(
  texts: { only: Sentence; added: Sentence; removed: Sentence; both: Sentence },
  parts: AuditParts,
): string {
  if (parts.added === "") {
    return parts.removed === "" ? texts.only(parts) : texts.removed(parts);
  }
  return parts.removed === "" ? texts.added(parts) : texts.both(parts);
}

function ofEnd(texts: ActionTexts["connection"]["ended"], parts: AuditParts): string {
  switch (parts.reason) {
    case "disconnected":
    case "revoked":
    case "reused":
    case "security":
    case "account_deleted":
    case "expired":
      return texts[parts.reason](parts);
    default:
      // A reason a later server added.
      return texts.plain(parts);
  }
}

function ofSource(texts: ActionTexts["workflow"]["created"], parts: AuditParts): string {
  switch (parts.source) {
    case "file":
    case "copy":
    case "template":
      return texts[parts.source](parts);
    default:
      return texts.plain(parts);
  }
}

// The sentence for an action. One that says something else from case to case has a message for each of them, chosen
// here; an action without a text is a type error.
function sentence(action: AuditAction, texts: ActionTexts, parts: AuditParts): string {
  switch (action) {
    case "space.updated":
    case "channel.updated":
    case "group.updated":
    case "bot.updated":
    case "command.updated":
    case "workflow.updated":
    case "subscription.updated":
      return withFields(textAt(texts, action), parts);
    case "space.retention_changed": {
      const { channels, directMessages } = texts.space.retention_changed;
      return fromDay(parts.of === "channels" ? channels : directMessages, parts);
    }
    case "channel.retention_changed": {
      const { own, asSpace } = texts.channel.retention_changed;
      return fromDay(parts.own ? own : asSpace, parts);
    }
    case "member.joined": {
      const { plain, link, email, domain } = texts.member.joined;
      if (parts.domain !== "") {
        return domain(parts);
      }
      return (parts.kind === "link" ? link : parts.kind === "email" ? email : plain)(parts);
    }
    case "member.removed":
      return withRole(texts.member.removed, parts);
    case "member.left": {
      const { byThemselves, accountDeleted } = texts.member.left;
      return withRole(parts.reason === "account_deleted" ? accountDeleted : byThemselves, parts);
    }
    case "role.updated": {
      const { plain, fields } = texts.role.updated;
      return ofRole(parts.changed === "" ? plain : fields, parts);
    }
    case "invitation.created":
    case "invitation.renewed":
    case "invitation.revoked":
      return ofInvitation(textAt(texts, action), parts);
    case "channel.created": {
      const { plain, private: privateChannel } = texts.channel.created;
      return (parts.kind === "private" ? privateChannel : plain)(parts);
    }
    case "channel.deleted": {
      const { plain, empty, orphaned } = texts.channel.deleted;
      return (parts.reason === "empty" ? empty : parts.reason === "orphaned" ? orphaned : plain)(parts);
    }
    case "channel.member_added": {
      const { one, all } = texts.channel.member_added;
      return (parts.all ? all : one)(parts);
    }
    case "channel.shared": {
      // In the Space that shared the channel, the system connects it once the other Space has accepted.
      const { bySystem, byMember } = texts.channel.shared;
      return withSpace(parts.system ? bySystem : byMember, parts);
    }
    case "channel.unshared": {
      const { there, here } = texts.channel.unshared;
      return withSpace(parts.by === "there" ? there : here, parts);
    }
    case "file.blocked": {
      const { plain, signature } = texts.file.blocked;
      return (parts.signature === "" ? plain : signature)(parts);
    }
    case "workflow.created":
      return ofSource(texts.workflow.created, parts);
    case "workflow.published": {
      const { plain, hosts } = texts.workflow.published;
      return (parts.hosts === "" ? plain : hosts)(parts);
    }
    case "workflow.activated": {
      const { plain, address } = texts.workflow.activated;
      return (parts.address ? address : plain)(parts);
    }
    case "connection.created": {
      const { read, write } = texts.connection.created;
      return (parts.write ? write : read)(parts);
    }
    case "connection.ended":
      return ofEnd(texts.connection.ended, parts);
    case "import.finished": {
      const { plain, keptForever } = texts.import.finished;
      return (parts.keptForever ? keptForever : plain)(parts);
    }
    case "import.failed": {
      const { plain, expired } = texts.import.failed;
      return parts.reason === "expired" ? expired : plain;
    }
    default:
      return textAt(texts, action)(parts);
  }
}

// The sentence for an entry in the person's language. An action the client does not know yet appears by its code.
export function auditSentence(event: AuditEvent, words: AuditTexts): string {
  const parts = auditParts(event, words);
  const action: string = event.action;
  return isAuditAction(action)
    ? sentence(action, words.actions, parts)
    : words.unknown({ actor: parts.actor, code: action });
}

// Where the target of an entry can be looked at, as far as it exists and the reader may see it: a channel; the
// conversation of a deleted message, which itself can no longer be opened; the message a file was sent with.
export type AuditLink =
  | { kind: "channel"; conversationId: string }
  | { kind: "conversation"; conversationId: string }
  | { kind: "message"; conversationId: string; messageId: string };

export function auditLink(event: AuditEvent): AuditLink | null {
  const { target } = event;
  if (target === null || target.name === null) {
    return null;
  }
  switch (target.type) {
    case "conversation":
      return { kind: "channel", conversationId: target.id };
    case "message":
      if (target.conversationId === undefined) {
        return null;
      }
      // A message a file was removed from is still there; a deleted one can no longer be opened.
      return event.action === "message.file_removed"
        ? { kind: "message", conversationId: target.conversationId, messageId: target.id }
        : { kind: "conversation", conversationId: target.conversationId };
    case "file":
      return target.conversationId === undefined || target.messageId === undefined
        ? null
        : { kind: "message", conversationId: target.conversationId, messageId: target.messageId };
    default:
      return null;
  }
}
