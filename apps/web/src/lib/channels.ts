import { LIMITS } from "../constants/limits.ts";
import type { ChannelCreateDraft, ChannelDraft, Conversation, MemberRef, Schema } from "../types/index.ts";
import { can, canAddToChannel, canDescribeChannel, canRenameChannel, type Standing } from "./permissions.ts";
import { lengthOf, storedText, trimSpace } from "./text.ts";

const LEADING_SPACE = /^\p{White_Space}+/u;
const SPACE = /\p{White_Space}+/gu;

// Typing aid for a channel's name: lowercase, whitespace becomes a hyphen. It rewrites nothing else; whatever is still
// wrong after that, the validation reports.
export function normalizeChannelName(input: string): string {
  return input.toLowerCase().replace(LEADING_SPACE, "").replace(SPACE, "-");
}

// What a channel name consists of (apps/server/internal/chat): lowercase letters, letters from scripts without upper
// and lower case, digits and the hyphen. Whatever this browser does not know yet (`\p{Cn}`) is up to the server.
const NAME_CHARACTERS = /^[-\p{Ll}\p{Lo}\p{Nd}\p{Cn}]+$/u;
const ONLY_HYPHENS = /^-+$/;

// Expects the name without whitespace at the edges; the order of the rules is the server's. Only the server knows
// whether the name is taken. A group's handle follows the same rules (3.21), with its own length.
export function channelNameProblem(
  name: string,
  maxLength: number = LIMITS.channelNameLength,
): "required" | "too_long" | "invalid" | null {
  if (name === "") {
    return "required";
  }
  if (lengthOf(name) > maxLength) {
    return "too_long";
  }
  return NAME_CHARACTERS.test(name) && !ONLY_HYPHENS.test(name) ? null : "invalid";
}

// Expects the topic without whitespace at the edges. The server checks whether it can be shown on one line.
export function topicProblem(topic: string): "too_long" | null {
  return lengthOf(topic) > LIMITS.channelTopicLength ? "too_long" : null;
}

export function descriptionProblem(description: string): "too_long" | null {
  return lengthOf(storedText(description)) > LIMITS.channelDescriptionLength ? "too_long" : null;
}

// What "Create channel" sends: topic and description only if they contain something.
export function channelCreate(draft: ChannelCreateDraft): Schema<"ChannelCreate"> {
  const topic = trimSpace(draft.topic);
  const description = storedText(draft.description);
  return {
    name: trimSpace(draft.name),
    private: draft.private,
    ...(topic === "" ? {} : { topic }),
    ...(description === "" ? {} : { description }),
  };
}

export function channelDraft(conversation: Conversation): ChannelDraft {
  return {
    name: conversation.name,
    topic: conversation.topic,
    description: conversation.description,
    private: conversation.kind === "private",
    default: conversation.isDefault,
    main: conversation.isMain,
    archived: conversation.archivedAt !== null,
    // A server of the previous release restricts nothing.
    postingRestricted: conversation.postingRestricted ?? false,
    repliesRestricted: conversation.repliesRestricted ?? false,
    addExistingMembers: false,
  };
}

// An input in the form. Whoever undoes the step to default channel also undoes what only accompanies it.
export function withChannelField<K extends keyof ChannelDraft>(
  draft: ChannelDraft,
  field: K,
  value: ChannelDraft[K],
): ChannelDraft {
  const next = { ...draft, [field]: value };
  return next.default && !next.main ? next : { ...next, addExistingMembers: false };
}

// Only what has changed goes to the server, and only in the combinations it accepts: `private` and `main` only know
// `true`, the main channel is a default channel by itself, and `addExistingMembers` goes only alongside `default:
// true`.
export function channelUpdate(changes: Partial<ChannelDraft>): Schema<"ConversationUpdate"> {
  const update: Schema<"ConversationUpdate"> = {};
  if (changes.name !== undefined) {
    update.name = trimSpace(changes.name);
  }
  if (changes.topic !== undefined) {
    update.topic = trimSpace(changes.topic);
  }
  if (changes.description !== undefined) {
    update.description = storedText(changes.description);
  }
  if (changes.private === true) {
    update.private = true;
  }
  if (changes.archived !== undefined) {
    update.archived = changes.archived;
  }
  if (changes.postingRestricted !== undefined) {
    update.postingRestricted = changes.postingRestricted;
  }
  if (changes.repliesRestricted !== undefined) {
    update.repliesRestricted = changes.repliesRestricted;
  }
  if (changes.main === true) {
    update.main = true;
  } else if (changes.default === false) {
    update.default = false;
  } else if (changes.addExistingMembers === true) {
    // The request also holds if the channel has become a default channel in the meantime; the server accepts it only
    // alongside `default: true`.
    update.default = true;
    update.addExistingMembers = true;
  } else if (changes.default === true) {
    update.default = true;
  }
  return update;
}

// Whether the answer carries who may post as the request asked: a pod of the previous release ignores what it does not
// know and saves the rest.
export function storedPosting(
  update: Pick<Schema<"ConversationUpdate">, "postingRestricted" | "repliesRestricted">,
  saved: Pick<Conversation, "postingRestricted" | "repliesRestricted">,
): boolean {
  return (["postingRestricted", "repliesRestricted"] as const).every(
    (field) => update[field] === undefined || update[field] === saved[field],
  );
}

export interface ChannelRights {
  // Name and "private".
  rename: boolean;
  // Topic and description.
  describe: boolean;
  // Default and main channel, archive, delete, remove members.
  manage: boolean;
  // Add others.
  add: boolean;
  // Add guests: also to a public channel one is not in.
  addGuests: boolean;
  // Share it with another Space, and with that choose who takes part in the copy of one (3.27).
  share: boolean;
  // Is a member of the channel: only someone who still sees it afterwards makes it private, and only from inside is
  // decided who may post in it.
  member: boolean;
  // Guests belong to the channel: the main channel has none, so it does not become one (`channel_has_guests`).
  guests: boolean;
  // The channel is shared with another Space (3.27): it is neither archived nor made a default or the main channel nor
  // restricted to certain people while the connection lasts (`channel_shared`).
  shared: boolean;
}

type ChannelFacts = Pick<Conversation, "kind" | "createdBy" | "membership"> &
  Partial<Pick<Conversation, "guestCount" | "shared">>;

export function channelRights(space: Standing, channel: ChannelFacts): ChannelRights {
  const inChannel = channel.membership !== null;
  return {
    rename: canRenameChannel(space, channel.createdBy),
    describe: canDescribeChannel(space, inChannel),
    manage: can(space, "channels.manage"),
    add: canAddToChannel(space, inChannel, channel.kind === "public"),
    addGuests: canAddToChannel(space, inChannel, channel.kind === "public", true),
    share: can(space, "channels.share"),
    member: inChannel,
    // A server of the previous release does not count guests: there are none. Nor does it share channels.
    guests: (channel.guestCount ?? 0) > 0,
    shared: channel.shared != null,
  };
}

// Why a field cannot be used: the right is missing, the person is not a member of the channel, or the channel is
// archived, private, a default or the main channel, has guests or is shared with another Space, and the server
// therefore rejected the change. `open`: everybody may post, so there is nothing to say about replies yet.
export type ChannelLock =
  | "right"
  | "member"
  | "archived"
  | "private"
  | "default"
  | "main"
  | "guests"
  | "shared"
  | "open";

export type ChannelField =
  | "name"
  | "topic"
  | "description"
  | "private"
  | "default"
  | "main"
  | "archived"
  | "postingRestricted"
  | "repliesRestricted";

export type ChannelLocks = Record<ChannelField, ChannelLock | null>;

// What a reason says, or what it says of a field and of every other.
type LockTexts = Record<ChannelLock, string | ({ other: string } & { [Field in ChannelField]?: string })>;

export function channelLockText(texts: LockTexts, field: ChannelField, lock: ChannelLock): string {
  const text = texts[lock];
  return typeof text === "string" ? text : (text[field] ?? text.other);
}

// Which fields of the form can be used: according to the person's rights and to what the draft currently requires. This
// way only what the server accepts can be put together.
export function channelLocks(rights: ChannelRights, base: ChannelDraft, draft: ChannelDraft): ChannelLocks {
  // Archived and not restored: the server then accepts nothing but "archived".
  const frozen = base.archived && draft.archived;
  const gate = (allowed: boolean, state: ChannelLock | null): ChannelLock | null => {
    if (!allowed) {
      return "right";
    }
    return frozen ? "archived" : state;
  };
  // Only a public channel that is not archived becomes a default or main channel.
  const rank = draft.private ? "private" : draft.archived ? "archived" : null;
  // What keeps a channel public and open: nobody takes away its rank as main channel, but its rank as default channel
  // can be taken away.
  const held = draft.main ? "main" : draft.default ? "default" : null;
  // A shared channel does not become what it is not yet: archived, a default or the main channel, or restricted.
  const shared = (already: boolean): ChannelLock | null => (rights.shared && !already ? "shared" : null);
  return {
    name: gate(rights.rename, null),
    topic: gate(rights.describe, null),
    description: gate(rights.describe, null),
    // A private channel never becomes public, a default channel never private; only a member makes it private.
    private: gate(rights.rename, base.private ? "private" : rights.member ? held : "member"),
    // The main channel is always a default channel.
    default: gate(rights.manage, draft.main ? "main" : (rank ?? shared(base.default))),
    // The main channel loses its rank only to another one, and gets it only without guests.
    main: gate(rights.manage, base.main ? "main" : (rank ?? shared(false) ?? (rights.guests ? "guests" : null))),
    // Restoring is always possible; no default channel can be archived.
    archived: rights.manage ? (held ?? shared(base.archived)) : "right",
    postingRestricted: gate(rights.rename, rights.member ? shared(base.postingRestricted) : "member"),
    repliesRestricted: gate(rights.rename, rights.member ? (draft.postingRestricted ? null : "open") : "member"),
  };
}

// In this order the person's own changes are applied to a state; if two exclude each other, the earlier one stays.
const CARRIED: ChannelField[] = [
  "archived",
  "default",
  "main",
  "private",
  "name",
  "topic",
  "description",
  "postingRestricted",
  "repliesRestricted",
];

function withChange<K extends ChannelField>(
  draft: ChannelDraft,
  changes: Partial<ChannelDraft>,
  field: K,
): ChannelDraft {
  const value: ChannelDraft[K] | undefined = changes[field];
  return value === undefined ? draft : { ...draft, [field]: value };
}

// The person's own changes on a state of the channel: whatever can be used there is taken over, the rest is dropped.
// This way the draft contains nothing that the server rejects in this combination, and two switches do not lock each
// other.
export function carriedDraft(rights: ChannelRights, base: ChannelDraft, changes: Partial<ChannelDraft>): ChannelDraft {
  let draft = base;
  const open = new Set(CARRIED.filter((field) => changes[field] !== undefined));
  for (;;) {
    // One change can make the next one possible in the first place: whoever restores a channel may rename it
    // afterwards.
    const locks = channelLocks(rights, base, draft);
    const field = CARRIED.find((candidate) => open.has(candidate) && locks[candidate] === null);
    if (field === undefined) {
      break;
    }
    draft = withChange(draft, changes, field);
    open.delete(field);
  }
  // "Add everyone" accompanies the default channel, including one that has become a default channel in the meantime
  // without the person doing anything.
  const everyone =
    changes.addExistingMembers === true &&
    draft.default &&
    !draft.main &&
    channelLocks(rights, base, draft).default === null;
  return { ...draft, addExistingMembers: everyone };
}

export function isEditable(locks: ChannelLocks): boolean {
  return Object.values(locks).some((lock) => lock === null);
}

// Whether the person names who may post in the channel: whoever may restrict it. Naming holds at once, also before the
// restriction is saved, so that nobody is shut out in between.
export function canNamePosters(rights: ChannelRights, channel: Pick<Conversation, "archivedAt">): boolean {
  return rights.rename && rights.member && channel.archivedAt === null && !rights.shared;
}

export interface ChannelMenu {
  // Something can be changed: the entry is called "Settings", otherwise "Details".
  editable: boolean;
  // "main": nobody leaves the main channel; the menu says so instead of offering the entry.
  leave: "offered" | "main" | "absent";
  // "default" and "main": a default channel cannot be deleted; the menu says so instead of offering the entry, and what
  // to do first.
  remove: "offered" | "default" | "main" | "absent";
}

type MenuFacts = Pick<Conversation, "kind" | "createdBy" | "membership" | "isMain" | "isDefault" | "archivedAt"> &
  Partial<Pick<Conversation, "shared">>;

// What a conversation's menu offers. null: there is none, for direct messages and for a channel that one neither is a
// member of nor manages nor puts guests into.
export function channelMenu(space: Standing, conversation: MenuFacts): ChannelMenu | null {
  if (conversation.kind !== "public" && conversation.kind !== "private") {
    return null;
  }
  const rights = channelRights(space, conversation);
  const member = conversation.membership !== null;
  if (!member && !rights.manage && !channelAdding(rights, conversation).people) {
    return null;
  }
  const archived = conversation.archivedAt !== null;
  return {
    editable: rights.manage || (!archived && (rights.rename || rights.describe)),
    leave: !member ? "absent" : conversation.isMain ? "main" : "offered",
    remove: !rights.manage ? "absent" : conversation.isMain ? "main" : conversation.isDefault ? "default" : "offered",
  };
}

// Whom "Add" in a channel's members offers: people, and groups whose members join once. Whoever only puts guests into the
// channel adds them one by one, and none into the main channel, which has no guests. In the copy of a shared channel
// (3.27), only whoever shares channels adds people there; no group and no guest.
export interface ChannelAdding {
  people: boolean;
  groups: boolean;
}

export function channelAdding(
  rights: Pick<ChannelRights, "add" | "addGuests" | "share">,
  channel: Pick<Conversation, "archivedAt" | "isMain"> & Partial<Pick<Conversation, "shared">>,
): ChannelAdding {
  const copy = channel.shared?.origin === false;
  const guests = rights.addGuests && !channel.isMain && !copy;
  if ((!rights.add && !guests) || channel.archivedAt !== null) {
    return { people: false, groups: false };
  }
  return copy ? { people: rights.share, groups: false } : { people: true, groups: rights.add };
}

// Whether a member can be removed from a channel by someone else: whoever manages it, not from the main channel (except a
// bot, which is there only because somebody added it), and never somebody of another Space, who comes and goes with that
// Space's copy (3.27).
export function canRemoveFromChannel(
  rights: Pick<ChannelRights, "manage">,
  channel: Pick<Conversation, "isMain">,
  member: Pick<MemberRef, "kind">,
): boolean {
  if (!rights.manage || member.kind === "external") {
    return false;
  }
  return !channel.isMain || member.kind === "bot";
}

export type LeaveWarning = "last" | "private" | "archived" | "public";

// What the confirmation prompt before leaving says: a private channel disappears with its last member, nobody gets back
// into a private one on their own, and into an archived one only once someone restores it.
export function leaveWarning(
  channel: Pick<Conversation, "kind" | "memberCount" | "archivedAt" | "shared">,
): LeaveWarning {
  if (channel.kind === "private") {
    // In a shared channel the people of the other Space count as members too, but they do not keep it: it goes with the
    // last of this Space's own (docs/specification.md 3.27). A pod of an earlier release does not say how many there are.
    const own = channel.shared?.ownMembers ?? channel.memberCount;
    return own <= 1 ? "last" : "private";
  }
  return channel.archivedAt !== null ? "archived" : "public";
}

// The search in "Browse channels" as it goes to the server. null: no channel can match (longer than any name), the call
// is skipped.
export function channelSearch(input: string): string | null {
  const query = trimSpace(input);
  return lengthOf(query) > LIMITS.channelNameLength || query.includes("\0") ? null : query;
}
