import type { components } from "@/lib/api/schema";
import { READABLE_TIMES } from "../../constants/self-deleting.ts";
import { shownPriority } from "../priority.ts";

type Schemas = components["schemas"];

// The WebSocket connection's events are in the same API description as the routes.
export type RealtimeEvent =
  | Schemas["HelloEvent"]
  | Schemas["ResyncEvent"]
  | Schemas["MessageEvent"]
  | Schemas["ConversationChangedEvent"]
  | Schemas["ConversationsChangedEvent"]
  | Schemas["ConversationLinksChangedEvent"]
  | Schemas["ReadStateEvent"]
  | Schemas["SeenEvent"]
  | Schemas["MessagesExpiredEvent"]
  | Schemas["ThreadsChangedEvent"]
  | Schemas["SpaceChangedEvent"]
  | Schemas["MemberUpdatedEvent"]
  | Schemas["InvitationsChangedEvent"]
  | Schemas["DomainsChangedEvent"]
  | Schemas["MembershipsChangedEvent"]
  | Schemas["TypingEvent"]
  | Schemas["PresenceEvent"]
  | Schemas["QuietChangedEvent"]
  | Schemas["NotificationEvent"]
  | Schemas["FileBlockedEvent"]
  | Schemas["ScheduledChangedEvent"]
  | Schemas["DraftsChangedEvent"]
  | Schemas["SavedChangedEvent"]
  | Schemas["OpeningsChangedEvent"]
  | Schemas["MessageOpenedEvent"]
  | Schemas["KeywordsChangedEvent"]
  | Schemas["ChannelGroupsChangedEvent"]
  | Schemas["WorkflowsChangedEvent"]
  | Schemas["CallChangedEvent"];

type Fields = Record<string, unknown>;

function isRecord(value: unknown): value is Fields {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isId(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

function isSeq(value: unknown, min: number): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= min;
}

function isTime(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

const MEMBER_STATUSES: readonly Schemas["MemberStatus"][] = ["active", "deactivated", "removed"];

const MEMBER_KINDS: readonly Schemas["MemberKind"][] = ["person", "bot", "external", "imported"];

// The status a member gave themselves (3.13); null without one, and from a pod of the previous release.
function parseCustomStatus(value: unknown): Schemas["CustomStatus"] | null {
  if (!isRecord(value) || !isId(value.emoji) || typeof value.text !== "string") {
    return null;
  }
  const customEmoji = parseCustomEmoji([value.customEmoji])[0];
  return {
    emoji: value.emoji,
    ...(customEmoji === undefined ? {} : { customEmoji }),
    text: value.text,
    expiresAt: typeof value.expiresAt === "string" ? value.expiresAt : null,
  };
}

function parseMember(value: unknown): Schemas["MemberRef"] | null {
  if (!isRecord(value) || !isId(value.id) || typeof value.name !== "string") {
    return null;
  }
  const status = MEMBER_STATUSES.find((candidate) => candidate === value.status);
  const avatarUrl = typeof value.avatarUrl === "string" ? value.avatarUrl : null;
  // A pod of the previous release names no kind: everybody was a person then. Nor does it mark guests: it has none.
  const kind = MEMBER_KINDS.find((candidate) => candidate === value.kind) ?? "person";
  if (status === undefined) {
    return null;
  }
  const customStatus = parseCustomStatus(value.customStatus);
  const member = {
    id: value.id,
    kind,
    name: value.name,
    avatarUrl,
    status,
    guest: value.guest === true,
    ...(customStatus === null ? {} : { customStatus }),
  };
  // Somebody of another Space (3.27) carries the name of their Space wherever they appear.
  return kind === "external"
    ? { ...member, externalSpace: typeof value.externalSpace === "string" ? value.externalSpace : null }
    : member;
}

function parseMembers(value: unknown): Schemas["MemberRef"][] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.map(parseMember).filter((member) => member !== null);
}

// The groups a message mentions, with their handle; one that cannot be read is dropped and its token stays text.
function parseGroups(value: unknown): Schemas["GroupRef"][] {
  if (!Array.isArray(value)) {
    return [];
  }
  const groups: Schemas["GroupRef"][] = [];
  for (const entry of value) {
    if (isRecord(entry) && isId(entry.id) && isId(entry.handle)) {
      groups.push({ id: entry.id, handle: entry.handle });
    }
  }
  return groups;
}

// The counts per emoji. Whether one has reacted oneself is not in an event: it goes to everyone.
function parseReactions(value: unknown): Schemas["Reaction"][] {
  if (!Array.isArray(value)) {
    return [];
  }
  const reactions: Schemas["Reaction"][] = [];
  for (const entry of value) {
    if (isRecord(entry) && isId(entry.emoji) && isSeq(entry.count, 1)) {
      reactions.push({ emoji: entry.emoji, count: entry.count });
    }
  }
  return reactions;
}

function parseThread(value: unknown): Schemas["ThreadSummary"] | null {
  if (
    !isRecord(value) ||
    !isSeq(value.replyCount, 1) ||
    !isSeq(value.lastReplySeq, 1) ||
    typeof value.lastReplyAt !== "string"
  ) {
    return null;
  }
  return {
    replyCount: value.replyCount,
    lastReplySeq: value.lastReplySeq,
    lastReplyAt: value.lastReplyAt,
    participants: parseMembers(value.participants),
  };
}

// A pod of an earlier release does not say with what a call began; it then counts as an ordinary one.
function parseCallStart(value: unknown): Schemas["CallStart"] {
  return value === "screen" ? "screen" : "voice";
}

// The call a message of the kind `call` stands for (3.29). Missing in events from an older server, which knows no
// calls; one that cannot be read shows the entry without it.
function parseCall(value: unknown): Schemas["Call"] | null {
  if (
    !isRecord(value) ||
    !isId(value.id) ||
    !isId(value.conversationId) ||
    !isId(value.messageId) ||
    typeof value.startedAt !== "string" ||
    !isTime(value.endedAt) ||
    !isSeq(value.people, 0)
  ) {
    return null;
  }
  return {
    id: value.id,
    conversationId: value.conversationId,
    messageId: value.messageId,
    startedWith: parseCallStart(value.startedWith),
    startedAt: value.startedAt,
    endedAt: value.endedAt,
    people: value.people,
    present: parseMembers(value.present),
  };
}

const MESSAGE_KINDS: readonly Schemas["MessageKind"][] = ["text", "action", "call"];

const FILE_STATUSES: readonly Schemas["FileStatus"][] = ["uploading", "scanning", "released", "blocked"];

function parseSize(value: unknown): Schemas["ImageSize"] | null {
  return isRecord(value) && isSeq(value.width, 1) && isSeq(value.height, 1)
    ? { width: value.width, height: value.height }
    : null;
}

// Audio or video that plays in place. A pod of the previous release does not send it: the file is a card then.
function parseMedia(value: unknown): Schemas["FileMedia"] | null {
  if (!isRecord(value) || (value.kind !== "audio" && value.kind !== "video")) {
    return null;
  }
  const size = parseSize(value);
  return {
    kind: value.kind,
    durationMs: isSeq(value.durationMs, 1) ? value.durationMs : null,
    width: size?.width ?? null,
    height: size?.height ?? null,
  };
}

// A message's files. One that cannot be read is dropped; the message stays.
function parseFiles(value: unknown): Schemas["File"][] {
  if (!Array.isArray(value)) {
    return [];
  }
  const files: Schemas["File"][] = [];
  for (const entry of value) {
    if (!isRecord(entry)) {
      continue;
    }
    const status = FILE_STATUSES.find((candidate) => candidate === entry.status);
    if (
      status === undefined ||
      !isId(entry.id) ||
      typeof entry.name !== "string" ||
      !isSeq(entry.size, 0) ||
      typeof entry.createdAt !== "string"
    ) {
      continue;
    }
    const thumbnail = isRecord(entry.thumbnail) ? entry.thumbnail : null;
    const thumbnailSize = parseSize(thumbnail);
    files.push({
      id: entry.id,
      name: entry.name,
      size: entry.size,
      mediaType: typeof entry.mediaType === "string" ? entry.mediaType : "application/octet-stream",
      status,
      unscanned: entry.unscanned === true,
      url: typeof entry.url === "string" ? entry.url : null,
      image: parseSize(entry.image),
      thumbnail:
        thumbnail !== null && thumbnailSize !== null && typeof thumbnail.url === "string"
          ? { url: thumbnail.url, ...thumbnailSize }
          : null,
      media: parseMedia(entry.media),
      createdAt: entry.createdAt,
    });
  }
  return files;
}

// Who pinned a message and when. Missing in events from an older server: the message then counts as not pinned.
function parsePin(value: unknown): Schemas["MessagePin"] | null {
  if (!isRecord(value) || typeof value.at !== "string") {
    return null;
  }
  const by = parseMember(value.by);
  return by === null ? null : { by, at: value.at };
}

// The label of a message posted through a webhook (3.23): a name, an emoji or both. Without either, it is none.
function parseLabel(value: unknown): Schemas["MessageLabel"] | null {
  if (!isRecord(value)) {
    return null;
  }
  const label: Schemas["MessageLabel"] = {};
  if (typeof value.name === "string" && value.name !== "") {
    label.name = value.name;
  }
  if (typeof value.emoji === "string" && value.emoji !== "") {
    label.emoji = value.emoji;
  }
  return label.name === undefined && label.emoji === undefined ? null : label;
}

const ACTION_STATES: readonly Schemas["MessageActionsState"][] = ["open", "decided", "expired", "closed"];

const BUTTON_STYLES: readonly Schemas["ButtonStyle"][] = ["plain", "primary", "danger"];

const ACTION_KINDS: readonly Schemas["MessageActionsKind"][] = ["buttons", "form"];

// The buttons of a message (3.7). Missing in events from an older server, and a state, a kind or a button this client
// cannot read leaves the message without them: it then shows the text, as a client of the previous release does. A
// server before forms sends no kind: its buttons decide by themselves.
function parseActions(value: unknown): Schemas["MessageActions"] | null {
  if (!isRecord(value) || !Array.isArray(value.buttons) || typeof value.expiresAt !== "string") {
    return null;
  }
  const state = ACTION_STATES.find((candidate) => candidate === value.state);
  const choosers = isRecord(value.choosers) ? value.choosers : null;
  if (state === undefined || choosers === null || typeof choosers.everyone !== "boolean") {
    return null;
  }
  const kind = value.kind === undefined ? undefined : ACTION_KINDS.find((candidate) => candidate === value.kind);
  if (value.kind !== undefined && kind === undefined) {
    return null;
  }
  const buttons: Schemas["MessageButton"][] = [];
  for (const entry of value.buttons) {
    if (!isRecord(entry) || !isId(entry.id) || typeof entry.label !== "string") {
      return null;
    }
    const style = BUTTON_STYLES.find((candidate) => candidate === entry.style) ?? "plain";
    buttons.push({ id: entry.id, label: entry.label, style });
  }
  if (buttons.length === 0) {
    return null;
  }
  let choice: Schemas["MessageChoice"] | null = null;
  if (isRecord(value.choice) && isId(value.choice.buttonId) && typeof value.choice.at === "string") {
    const member = parseMember(value.choice.member);
    choice = member === null ? null : { buttonId: value.choice.buttonId, member, at: value.choice.at };
  }
  // A decision is shown by its choice; without one that can be read, there is nothing to show.
  if (state === "decided" && choice === null) {
    return null;
  }
  return {
    ...(kind === undefined ? {} : { kind }),
    state,
    buttons,
    choosers: { everyone: choosers.everyone, members: parseMembers(choosers.members) },
    choice,
    expiresAt: value.expiresAt,
  };
}

function parsePinChange(value: unknown): Schemas["PinChange"] | undefined {
  if (!isRecord(value) || !isId(value.memberId) || typeof value.added !== "boolean" || !isSeq(value.pinCount, 0)) {
    return undefined;
  }
  return { memberId: value.memberId, added: value.added, pinCount: value.pinCount };
}

// A message's link previews (specification 3.20). One that cannot be read is dropped; the message stays.
function parsePreviews(value: unknown): Schemas["LinkPreview"][] {
  if (!Array.isArray(value)) {
    return [];
  }
  const previews: Schemas["LinkPreview"][] = [];
  for (const entry of value) {
    if (
      !isRecord(entry) ||
      !isSeq(entry.position, 0) ||
      typeof entry.url !== "string" ||
      typeof entry.host !== "string" ||
      typeof entry.title !== "string" ||
      typeof entry.description !== "string" ||
      typeof entry.siteName !== "string"
    ) {
      continue;
    }
    const image = isRecord(entry.image) ? entry.image : null;
    const imageSize = parseSize(image);
    previews.push({
      position: entry.position,
      url: entry.url,
      host: entry.host,
      title: entry.title,
      description: entry.description,
      siteName: entry.siteName,
      image:
        image !== null && imageSize !== null && typeof image.url === "string" ? { url: image.url, ...imageSize } : null,
    });
  }
  return previews;
}

// The emoji of the Space a message shows (3.28). Missing in events from an older server: its tokens then stay text.
function parseCustomEmoji(value: unknown): Schemas["CustomEmojiRef"][] {
  if (!Array.isArray(value)) {
    return [];
  }
  const emoji: Schemas["CustomEmojiRef"][] = [];
  for (const entry of value) {
    if (isRecord(entry) && isId(entry.id) && isId(entry.name) && isId(entry.imageUrl)) {
      // An event from an older server names no animation.
      const animationUrl = isId(entry.animationUrl) ? entry.animationUrl : null;
      emoji.push({ id: entry.id, name: entry.name, imageUrl: entry.imageUrl, animationUrl });
    }
  }
  return emoji;
}

// Whether one has acknowledged oneself is not in an event: it goes to everyone. A server of the previous release knows no
// acknowledgements.
function parseAcknowledgement(value: unknown): Schemas["MessageAcknowledgement"] | null {
  return isRecord(value) && isSeq(value.count, 0) ? { count: value.count } : null;
}

function parseAcknowledgementChange(value: unknown): Schemas["AcknowledgementChange"] | undefined {
  if (!isRecord(value) || !isId(value.memberId) || typeof value.added !== "boolean") {
    return undefined;
  }
  return {
    memberId: value.memberId,
    added: value.added,
    ...(typeof value.acknowledgedAt === "string" ? { acknowledgedAt: value.acknowledgedAt } : {}),
  };
}

function parseReactionChange(value: unknown): Schemas["ReactionChange"] | undefined {
  if (!isRecord(value) || !isId(value.emoji) || !isId(value.memberId) || typeof value.added !== "boolean") {
    return undefined;
  }
  return { emoji: value.emoji, memberId: value.memberId, added: value.added };
}

// A kind the client does not know shows as text.
function parseMessageKind(value: unknown): Schemas["MessageKind"] {
  return MESSAGE_KINDS.find((candidate) => candidate === value) ?? "text";
}

// The place a reply also has in its conversation, and the message it answers. Missing in events from a server of the
// previous release: the reply then keeps the place the client knows (newerMessage).
function parseConversationPlace(value: unknown): Schemas["ConversationPlace"] | null {
  if (!isRecord(value) || !isSeq(value.seq, 1) || !isSeq(value.threadSeq, 1) || !isRecord(value.root)) {
    return null;
  }
  const { root } = value;
  if (!isId(root.id) || typeof root.body !== "string" || !isTime(root.deletedAt)) {
    return null;
  }
  return {
    seq: value.seq,
    threadSeq: value.threadSeq,
    root: {
      id: root.id,
      kind: parseMessageKind(root.kind),
      body: root.body,
      mentions: parseMembers(root.mentions),
      groupMentions: parseGroups(root.groupMentions),
      customEmoji: parseCustomEmoji(root.customEmoji),
      attachmentCount: isSeq(root.attachmentCount, 0) ? root.attachmentCount : 0,
      ...(root.callStartedWith === undefined ? {} : { callStartedWith: parseCallStart(root.callStartedWith) }),
      deletedAt: root.deletedAt,
      revision: isSeq(root.revision, 1) ? root.revision : 1,
      lastReplySeq: isSeq(root.lastReplySeq, 0) ? root.lastReplySeq : 0,
    },
  };
}

const FORWARD_PLACES: readonly Schemas["ForwardPlace"][] = ["channel", "private", "other_space"];

const WITHHELD_REASONS: readonly Schemas["WithheldFileReason"][] = ["scanning", "blocked", "lost"];

// The files a copy only names. One with a reason this client does not know is as good as lost: it cannot be fetched.
function parseWithheld(value: unknown): Schemas["WithheldFile"][] {
  return (Array.isArray(value) ? value : []).flatMap((entry) =>
    isRecord(entry) && typeof entry.name === "string"
      ? [{ name: entry.name, reason: WITHHELD_REASONS.find((candidate) => candidate === entry.reason) ?? "lost" }]
      : [],
  );
}

// What a message forwards (3.32). An event goes to everybody in the conversation and never says where the original
// stands: `origin` stays open, unlike the null of a response, which means that the person cannot read it there.
function parseForwarded(value: unknown): Schemas["ForwardedMessage"] | null {
  if (!isRecord(value) || typeof value.body !== "string" || typeof value.createdAt !== "string") {
    return null;
  }
  return {
    author: parseMember(value.author),
    authorName: typeof value.authorName === "string" ? value.authorName : "",
    kind: parseMessageKind(value.kind),
    body: value.body,
    mentions: parseMembers(value.mentions),
    groupMentions: parseGroups(value.groupMentions),
    customEmoji: parseCustomEmoji(value.customEmoji),
    attachments: parseFiles(value.attachments),
    withheld: parseWithheld(value.withheld),
    createdAt: value.createdAt,
    label: parseLabel(value.label),
    via: typeof value.via === "string" ? value.via : null,
    place: FORWARD_PLACES.find((candidate) => candidate === value.place) ?? null,
    originalDeleted: value.originalDeleted === true,
  };
}

const READABLE_SECONDS: readonly Schemas["ReadableSeconds"][] = READABLE_TIMES;

// Whether the message deletes itself (3.7). A time this client does not know counts as the longest: whoever opens the
// message learns from the server how long it stays.
function parseSelfDeleting(value: unknown): Schemas["SelfDeleting"] | null {
  if (!isRecord(value) || typeof value.endsAt !== "string") {
    return null;
  }
  const readableSeconds = READABLE_SECONDS.find((candidate) => candidate === value.readableSeconds) ?? 86_400;
  return { readableSeconds, endsAt: value.endsAt };
}

// What came with M3, M4 and later (kind, mentions, reactions, thread, revision, files, pin, link previews), with
// groups (groupMentions), with webhooks (label), with buttons (actions), with the emoji of a Space (customEmoji), with
// calls (call), with forwarding (forwarded), with self-deleting messages (selfDeleting) and with priorities (priority,
// acknowledgement) is missing in events from an older server and then gets the value of a message without any of it.
function parseMessage(value: unknown): Schemas["Message"] | null {
  if (!isRecord(value)) {
    return null;
  }
  const author = parseMember(value.author);
  if (
    author === null ||
    !isId(value.id) ||
    !isId(value.conversationId) ||
    !isSeq(value.seq, 1) ||
    typeof value.clientId !== "string" ||
    typeof value.body !== "string" ||
    !isTime(value.editedAt) ||
    !isTime(value.deletedAt) ||
    typeof value.createdAt !== "string" ||
    typeof value.permalink !== "string"
  ) {
    return null;
  }
  return {
    id: value.id,
    conversationId: value.conversationId,
    seq: value.seq,
    clientId: value.clientId,
    author,
    kind: parseMessageKind(value.kind),
    body: value.body,
    mentions: parseMembers(value.mentions),
    mentionsAll: value.mentionsAll === true,
    groupMentions: parseGroups(value.groupMentions),
    reactions: parseReactions(value.reactions),
    threadRootId: isId(value.threadRootId) ? value.threadRootId : null,
    conversationPlace: parseConversationPlace(value.conversationPlace),
    thread: parseThread(value.thread),
    attachments: parseFiles(value.attachments),
    previews: parsePreviews(value.previews),
    customEmoji: parseCustomEmoji(value.customEmoji),
    revision: isSeq(value.revision, 1) ? value.revision : 1,
    editedAt: value.editedAt,
    deletedAt: value.deletedAt,
    createdAt: value.createdAt,
    permalink: value.permalink,
    label: parseLabel(value.label),
    via: typeof value.via === "string" ? value.via : null,
    pinned: parsePin(value.pinned),
    priority: shownPriority(value.priority),
    acknowledgement: parseAcknowledgement(value.acknowledgement),
    actions: parseActions(value.actions),
    call: parseCall(value.call),
    forwarded: parseForwarded(value.forwarded),
    selfDeleting: parseSelfDeleting(value.selfDeleting),
  };
}

const PRESENCE_STATUSES: readonly Schemas["PresenceStatus"][] = ["online", "away", "offline"];

const NOTIFICATION_KINDS: readonly Schemas["NotificationKind"][] = [
  "direct",
  "mention",
  "thread",
  "message",
  "reminder",
  "keyword",
];

// An entry with an unknown status is dropped: for the member, what the tab last knew still applies.
function parsePresence(value: unknown): Schemas["MemberPresence"][] | null {
  if (!Array.isArray(value)) {
    return null;
  }
  const members: Schemas["MemberPresence"][] = [];
  for (const entry of value) {
    const status = isRecord(entry) ? PRESENCE_STATUSES.find((candidate) => candidate === entry.status) : undefined;
    if (isRecord(entry) && isId(entry.memberId) && status !== undefined) {
      const paused = entry.notificationsPaused;
      members.push({
        memberId: entry.memberId,
        status,
        ...(typeof paused === "boolean" ? { notificationsPaused: paused } : {}),
      });
    }
  }
  return members;
}

function parseFields(record: Fields): RealtimeEvent | null {
  const { type, spaceId, conversationId } = record;
  switch (type) {
    case "hello":
      return typeof record.build === "string" ? { type, build: record.build } : null;
    case "resync":
    case "memberships.changed":
    case "quiet.changed":
      return { type };
    case "message.created":
    case "message.updated": {
      const message = parseMessage(record.message);
      // A message belongs to the conversation for which the event reports it.
      if (message === null || !isId(spaceId) || !isId(conversationId) || message.conversationId !== conversationId) {
        return null;
      }
      const reaction = parseReactionChange(record.reaction);
      const pin = parsePinChange(record.pin);
      const acknowledgement = parseAcknowledgementChange(record.acknowledgement);
      return {
        type,
        spaceId,
        conversationId,
        message,
        ...(reaction === undefined ? {} : { reaction }),
        ...(pin === undefined ? {} : { pin }),
        ...(acknowledgement === undefined ? {} : { acknowledgement }),
      };
    }
    case "call.changed":
      return isId(spaceId) && isId(conversationId) && isId(record.callId)
        ? { type, spaceId, conversationId, callId: record.callId }
        : null;
    case "threads.changed":
      if (conversationId === undefined && record.messageId === undefined) {
        return isId(spaceId) ? { type, spaceId } : null;
      }
      return isId(spaceId) && isId(conversationId) && isId(record.messageId)
        ? { type, spaceId, conversationId, messageId: record.messageId }
        : null;
    case "conversation.changed":
    case "conversation-links.changed":
    case "workflows.changed":
      return isId(spaceId) && isId(conversationId) ? { type, spaceId, conversationId } : null;
    case "read.updated": {
      if (!isId(spaceId) || !isId(conversationId) || !isSeq(record.lastReadSeq, 0)) {
        return null;
      }
      const read = { type, spaceId, conversationId, lastReadSeq: record.lastReadSeq } as const;
      return isSeq(record.mentionCount, 0) ? { ...read, mentionCount: record.mentionCount } : read;
    }
    case "seen.updated":
      return isId(spaceId) && isId(conversationId) && isId(record.memberId) && isSeq(record.lastSeenSeq, 1)
        ? { type, spaceId, conversationId, memberId: record.memberId, lastSeenSeq: record.lastSeenSeq }
        : null;
    case "drafts.changed":
      return isId(spaceId) && isId(conversationId)
        ? {
            type,
            spaceId,
            conversationId,
            threadRootId: isId(record.threadRootId) ? record.threadRootId : null,
            version: isId(record.version) ? record.version : null,
          }
        : null;
    case "messages.expired": {
      const { seq, saidUntil, pinCount } = record;
      return isId(spaceId) &&
        isId(conversationId) &&
        isSeq(seq, 0) &&
        isSeq(pinCount, 0) &&
        typeof saidUntil === "string" &&
        !Number.isNaN(Date.parse(saidUntil))
        ? { type, spaceId, conversationId, seq, saidUntil, pinCount }
        : null;
    }
    case "conversations.changed":
    case "space.changed":
    case "members.changed":
    case "groups.changed":
    case "commands.changed":
    case "emoji.changed":
    case "domains.changed":
    case "scheduled.changed":
    case "saved.changed":
    case "openings.changed":
    case "channel-groups.changed":
    case "keywords.changed":
      return isId(spaceId) ? { type, spaceId } : null;
    case "member.updated":
      return isId(spaceId) && isId(record.memberId) ? { type, spaceId, memberId: record.memberId } : null;
    case "invitations.changed":
      // Without a Space, what the person's own address lets them join has changed.
      if (spaceId === undefined) {
        return { type };
      }
      return isId(spaceId) ? { type, spaceId } : null;
    case "typing": {
      const { member } = record;
      if (
        !isId(spaceId) ||
        !isId(conversationId) ||
        !isRecord(member) ||
        !isId(member.id) ||
        typeof member.name !== "string"
      ) {
        return null;
      }
      return {
        type,
        spaceId,
        conversationId,
        threadRootId: isId(record.threadRootId) ? record.threadRootId : null,
        member: { id: member.id, name: member.name },
        stopped: record.stopped === true,
      };
    }
    case "message.opened": {
      const { messageId, opened, readers } = record;
      return isId(spaceId) && isId(conversationId) && isId(messageId) && isSeq(opened, 0) && isSeq(readers, 0)
        ? { type, spaceId, conversationId, messageId, opened, readers }
        : null;
    }
    case "presence": {
      const members = parsePresence(record.members);
      return isId(spaceId) && members !== null ? { type, spaceId, members } : null;
    }
    case "notification.created": {
      // A reason this tab does not know yet counts as the most general one: the notification is reported anyway.
      const kind = NOTIFICATION_KINDS.find((candidate) => candidate === record.kind) ?? "message";
      if (!isId(spaceId) || !isId(conversationId) || !isId(record.messageId)) {
        return null;
      }
      const event = { type, spaceId, conversationId, messageId: record.messageId, kind } as const;
      return typeof record.createdAt === "string" ? { ...event, createdAt: record.createdAt } : event;
    }
    case "file.blocked":
      return isId(spaceId) && isId(record.fileId)
        ? { type, spaceId, fileId: record.fileId, ...(isId(conversationId) ? { conversationId } : {}) }
        : null;
    default:
      return null;
  }
}

// Unknown types and events missing a required field yield null; extra fields are ignored: this way an old tab survives
// a newer server.
export function parseEvent(data: unknown): RealtimeEvent | null {
  if (typeof data !== "string") {
    return null;
  }
  let value: unknown;
  try {
    value = JSON.parse(data);
  } catch {
    return null;
  }
  return isRecord(value) ? parseFields(value) : null;
}
